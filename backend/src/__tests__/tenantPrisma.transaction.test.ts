/**
 * Tenant-scoped single-record mutation tests.
 *
 * Verifies that the update and delete handlers in getTenantPrisma:
 *  1. Add tenant ownership to the unique mutation's own WHERE clause so the
 *     permission check and write are one atomic SQL statement.
 *  2. Use Prisma's provided query callback, preserving an interactive caller
 *     transaction and its uncommitted writes.
 *  3. Pass through non-tenant-scoped models unchanged.
 *  4. Keep deleteMany / updateMany filtered by companyId; no per-record check
 *     is needed.
 *
 * This closes both the ownership-check TOCTOU window and the transaction escape
 * that made a work-order update unable to see a maintenance record created
 * earlier in the same interactive transaction.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Hoisted mocks ─────────────────────────────────────────────────────────────
const {
    findFirstOrThrowMock,
    updateMock,
    deleteMock,
    deleteManyMock,
    updateManyMock,
    transactionMock,
} = vi.hoisted(() => ({
    findFirstOrThrowMock: vi.fn(),
    updateMock: vi.fn(),
    deleteMock: vi.fn(),
    deleteManyMock: vi.fn(),
    updateManyMock: vi.fn(),
    /**
     * The array-form $transaction: receives an array of promises, resolves each,
     * and returns the array of results — mirroring Prisma's real implementation.
     */
    transactionMock: vi.fn(async (ops: Promise<any>[]) => Promise.all(ops)),
}));

vi.mock('../config/database', () => {
    // Build a model stub that includes findFirstOrThrow, update, delete, etc.
    const buildFakeModel = () => ({
        findFirstOrThrow: findFirstOrThrowMock,
        update: updateMock,
        delete: deleteMock,
        deleteMany: deleteManyMock,
        updateMany: updateManyMock,
    });

    const fakePrisma: any = {
        // Tenant-scoped model — has companyId, is in SOFT_DELETE_MODELS
        user: buildFakeModel(),
        // Tenant-scoped model — has companyId, also in SOFT_DELETE_MODELS
        workOrder: buildFakeModel(),
        // Tenant-scoped model — has companyId, NOT in SOFT_DELETE_MODELS
        notification: buildFakeModel(),
        pMThreshold: buildFakeModel(),
        sLAConfig: buildFakeModel(),
        workOrderSLA: buildFakeModel(),
        // Non-scoped model — adminUser has no companyId
        adminUser: buildFakeModel(),

        $transaction: transactionMock,

        $extends: (ext: any) => {
            const handlers = ext.query.$allModels;

            const wrap = (modelName: string) => ({
                async update(args: any) {
                    return handlers.update({
                        model: modelName.charAt(0).toUpperCase() + modelName.slice(1),
                        args,
                        query: async (a: any) => updateMock(a),
                    });
                },
                async updateMany(args: any) {
                    return handlers.updateMany({
                        model: modelName.charAt(0).toUpperCase() + modelName.slice(1),
                        args,
                        query: async (a: any) => updateManyMock(a),
                    });
                },
                async delete(args: any) {
                    return handlers.delete({
                        model: modelName.charAt(0).toUpperCase() + modelName.slice(1),
                        args,
                        query: async (a: any) => deleteMock(a),
                    });
                },
                async deleteMany(args: any) {
                    return handlers.deleteMany({
                        model: modelName.charAt(0).toUpperCase() + modelName.slice(1),
                        args,
                        query: async (a: any) => deleteManyMock(a),
                    });
                },
            });

            return {
                user: wrap('user'),
                workOrder: wrap('workOrder'),
                notification: wrap('notification'),
                pMThreshold: wrap('pMThreshold'),
                sLAConfig: wrap('sLAConfig'),
                workOrderSLA: wrap('workOrderSLA'),
                adminUser: wrap('adminUser'),
            };
        },
    };

    return { prisma: fakePrisma };
});

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { getTenantPrisma } from '../config/tenantPrisma';

const COMPANY_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const COMPANY_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

describe('tenantPrisma — update handler atomic tenant scope', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Default: findFirstOrThrow resolves (record exists and belongs to tenant)
        findFirstOrThrowMock.mockResolvedValue({ id: 'rec-1' });
        // Default: update resolves with updated record
        updateMock.mockResolvedValue({ id: 'rec-1', name: 'Updated', companyId: COMPANY_A });
    });

    it('keeps a tenant-scoped update in the caller transaction query context', async () => {
        const db = getTenantPrisma(COMPANY_A);

        await db.workOrder.update({
            where: { id: 'work-order-1' },
            data: { maintenanceRecordId: 'uncommitted-maintenance-record' },
        } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: 'work-order-1',
                companyId: COMPANY_A,
                deletedAt: null,
            },
        }));
    });

    // ─── 1. Same-tenant update is scoped in the mutation itself ───────────────
    it('adds tenant and soft-delete filters to a tenant-scoped update', async () => {
        const db = getTenantPrisma(COMPANY_A);
        const result = await db.user.update({
            where: { id: 'rec-1' },
            data: { name: 'Updated' },
        } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        expect(findFirstOrThrowMock).not.toHaveBeenCalled();
        expect(updateMock).toHaveBeenCalledTimes(1);
        const updateArgs = updateMock.mock.calls[0][0];
        expect(updateArgs.where).toEqual({
            id: 'rec-1',
            companyId: COMPANY_A,
            deletedAt: null,
        });
        expect(updateArgs.data.name).toBe('Updated');
        expect(result).toEqual({ id: 'rec-1', name: 'Updated', companyId: COMPANY_A });
    });

    // ─── 2. Non-soft-delete model does not include deletedAt in whereClause ───
    // workOrder IS in SOFT_DELETE_MODELS; use notification (tenant-scoped, not soft-delete)
    it('omits deletedAt filter for non-soft-delete tenant models (notification)', async () => {
        updateMock.mockResolvedValue({ id: 'notif-1', companyId: COMPANY_A });
        const db = getTenantPrisma(COMPANY_A);
        await db.notification.update({
            where: { id: 'notif-1' },
            data: { isRead: true },
        } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        const updateArgs = updateMock.mock.calls[0][0];
        expect(updateArgs.where.companyId).toBe(COMPANY_A);
        expect(updateArgs.where.id).toBe('notif-1');
        // notification is NOT in SOFT_DELETE_MODELS — no deletedAt filter
        expect(updateArgs.where.deletedAt).toBeUndefined();
    });

    it.each([
        ['PMThreshold', 'pMThreshold'],
        ['SLAConfig', 'sLAConfig'],
        ['WorkOrderSLA', 'workOrderSLA'],
    ])('scopes acronym model %s through its Prisma delegate', async (_model, delegate) => {
        const db = getTenantPrisma(COMPANY_A) as any;
        await db[delegate].update({
            where: { id: 'acronym-1' },
            data: { updatedAt: new Date() },
        });

        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'acronym-1', companyId: COMPANY_A }),
        }));
    });

    // ─── 3. Cross-tenant update is rejected by the scoped mutation ────────────
    it('propagates not-found when the tenant-scoped mutation matches no row', async () => {
        updateMock.mockImplementation(async (args: any) => {
            expect(args.where).toEqual({
                id: 'rec-from-b',
                companyId: COMPANY_A,
                deletedAt: null,
            });
            throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        });

        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.user.update({
                where: { id: 'rec-from-b' },
                data: { name: 'Hacked' },
            } as any)
        ).rejects.toThrow();

        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateMock).toHaveBeenCalledTimes(1);
    });

    // ─── 4. Non-tenant-scoped model bypasses $transaction entirely ────────────
    it('passes through non-scoped model update without $transaction', async () => {
        updateMock.mockResolvedValue({ id: 'admin-1' });
        const db = getTenantPrisma(COMPANY_A);
        await db.adminUser.update({
            where: { id: 'admin-1' },
            data: { role: 'ADMIN' },
        } as any);

        // $transaction must NOT have been called for non-scoped models
        expect(transactionMock).not.toHaveBeenCalled();
        // update called directly via the query passthrough
        expect(updateMock).toHaveBeenCalledTimes(1);
    });

    // ─── 5. updateMany is NOT wrapped in transaction (bulk, already filtered) ─
    it('does not wrap updateMany in $transaction — it filters by companyId directly', async () => {
        updateManyMock.mockResolvedValue({ count: 3 });
        const db = getTenantPrisma(COMPANY_A);
        await db.user.updateMany({
            where: { rankId: 'rank-1' },
            data: { isActive: false },
        } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateManyMock).toHaveBeenCalledTimes(1);
        // companyId must have been injected into the where clause
        const bulkArgs = updateManyMock.mock.calls[0][0];
        expect(bulkArgs.where.companyId).toBe(COMPANY_A);
    });

    // ─── 6. Update with no id in where (compound key path) ───────────────────
    it('refuses a non-id update keyed by a global-unique field (R3 cross-tenant guard)', async () => {
        // `email` is globally unique; without companyId this update could hit
        // another tenant's row. R3 defense-in-depth refuses it outright.
        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.user.update({
                where: { email: 'user@example.com' } as any,
                data: { name: 'Updated' },
            } as any)
        ).rejects.toThrow(/Cross-tenant guard/);
        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateMock).not.toHaveBeenCalled();
    });

    it('allows a non-id update whose selector carries companyId (compound unique)', async () => {
        updateMock.mockResolvedValue({ id: 'rec-1' });
        const db = getTenantPrisma(COMPANY_A);
        await db.user.update({
            where: { email_companyId: { email: 'user@example.com', companyId: COMPANY_A } } as any,
            data: { name: 'Updated' },
        } as any);
        // The compound selector itself is tenant-scoped, so no separate lookup is needed.
        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateMock).toHaveBeenCalledTimes(1);
    });

    it('rejects a compound update selector carrying a different companyId', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await expect(db.user.update({
            where: { email_companyId: { email: 'user@example.com', companyId: COMPANY_B } } as any,
            data: { name: 'Hacked' },
        } as any)).rejects.toThrow(/Cross-tenant guard/);
        expect(updateMock).not.toHaveBeenCalled();
    });

    it('strips companyId from update and updateMany data', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await db.user.update({
            where: { id: 'rec-1' },
            data: { name: 'Updated', companyId: COMPANY_B },
        } as any);
        await db.user.updateMany({
            where: { rankId: 'rank-1' },
            data: { isActive: false, companyId: COMPANY_B },
        } as any);

        expect(updateMock.mock.calls[0][0].data.companyId).toBeUndefined();
        expect(updateManyMock.mock.calls[0][0].data.companyId).toBeUndefined();
    });
});

describe('tenantPrisma — delete handler atomic tenant scope', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        findFirstOrThrowMock.mockResolvedValue({ id: 'rec-1' });
        deleteMock.mockResolvedValue({ id: 'rec-1' });
    });

    // ─── 1. Same-tenant delete is scoped in the mutation itself ───────────────
    it('adds tenant ownership to a tenant-scoped delete', async () => {
        const db = getTenantPrisma(COMPANY_A);
        const result = await db.user.delete({
            where: { id: 'rec-1' },
        } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        expect(findFirstOrThrowMock).not.toHaveBeenCalled();
        expect(deleteMock).toHaveBeenCalledTimes(1);
        expect(deleteMock.mock.calls[0][0].where).toEqual({
            id: 'rec-1',
            companyId: COMPANY_A,
        });
        expect(result).toEqual({ id: 'rec-1' });
    });

    // ─── 2. Cross-tenant delete is rejected by the scoped mutation ───────────
    it('propagates not-found when the tenant-scoped delete matches no row', async () => {
        deleteMock.mockImplementation(async (args: any) => {
            expect(args.where).toEqual({
                id: 'rec-from-b',
                companyId: COMPANY_A,
            });
            throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        });

        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.user.delete({ where: { id: 'rec-from-b' } } as any)
        ).rejects.toThrow();

        expect(transactionMock).not.toHaveBeenCalled();
        expect(deleteMock).toHaveBeenCalledTimes(1);
    });

    // ─── 3. Delete with no id in where passes through without check ───────────
    it('refuses a non-id delete keyed by a global-unique field (R3 cross-tenant guard)', async () => {
        // Without an id or companyId-scoped selector, a delete could remove
        // another tenant's row. R3 defense-in-depth refuses it.
        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.user.delete({ where: { email: 'user@example.com' } as any } as any)
        ).rejects.toThrow(/Cross-tenant guard/);
        expect(transactionMock).not.toHaveBeenCalled();
        expect(deleteMock).not.toHaveBeenCalled();
    });

    it('allows a non-id delete whose selector carries companyId (compound unique)', async () => {
        deleteMock.mockResolvedValue({ id: 'rec-x' });
        const db = getTenantPrisma(COMPANY_A);
        await db.user.delete({
            where: { email_companyId: { email: 'user@example.com', companyId: COMPANY_A } } as any,
        } as any);
        expect(deleteMock).toHaveBeenCalledTimes(1);
    });

    it('rejects a compound delete selector carrying a different companyId', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await expect(db.user.delete({
            where: { email_companyId: { email: 'user@example.com', companyId: COMPANY_B } } as any,
        } as any)).rejects.toThrow(/Cross-tenant guard/);
        expect(deleteMock).not.toHaveBeenCalled();
    });

    // ─── 4. Non-tenant-scoped model bypasses $transaction entirely ────────────
    it('passes through non-scoped model delete without $transaction', async () => {
        deleteMock.mockResolvedValue({ id: 'admin-1' });
        const db = getTenantPrisma(COMPANY_A);
        await db.adminUser.delete({ where: { id: 'admin-1' } } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        expect(deleteMock).toHaveBeenCalledTimes(1);
    });

    // ─── 5. deleteMany is NOT wrapped in transaction ──────────────────────────
    it('does not wrap deleteMany in $transaction — it filters by companyId directly', async () => {
        deleteManyMock.mockResolvedValue({ count: 2 });
        const db = getTenantPrisma(COMPANY_A);
        await db.user.deleteMany({ where: { rankId: 'rank-1' } } as any);

        expect(transactionMock).not.toHaveBeenCalled();
        expect(deleteManyMock).toHaveBeenCalledTimes(1);
        const bulkArgs = deleteManyMock.mock.calls[0][0];
        expect(bulkArgs.where.companyId).toBe(COMPANY_A);
    });
});

describe('tenantPrisma — concurrent update safety (simulated)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    // ─── Simulates 10 concurrent updates against the same tenant-owned record ─
    it('all concurrent same-tenant updates succeed without errors', async () => {
        updateMock.mockResolvedValue({ id: 'rec-1', companyId: COMPANY_A });

        const db = getTenantPrisma(COMPANY_A);

        const ops = Array.from({ length: 10 }, (_, i) =>
            db.user.update({
                where: { id: 'rec-1' },
                data: { name: `Update-${i}` },
            } as any)
        );

        const results = await Promise.all(ops);
        expect(results).toHaveLength(10);
        expect(transactionMock).not.toHaveBeenCalled();
        expect(updateMock).toHaveBeenCalledTimes(10);
        for (const [args] of updateMock.mock.calls) {
            expect(args.where).toEqual({
                id: 'rec-1',
                companyId: COMPANY_A,
                deletedAt: null,
            });
        }
    });

    // ─── Cross-tenant concurrent scenario: scoped mutations match no row ─────
    it('rejects all cross-tenant updates even under concurrency', async () => {
        updateMock.mockImplementation(async (args: any) => {
            expect(args.where).toEqual({
                id: 'rec-belongs-to-b',
                companyId: COMPANY_A,
                deletedAt: null,
            });
            throw Object.assign(new Error('Record not found or access denied for tenant'), {
                code: 'P2025',
            });
        });

        const dbA = getTenantPrisma(COMPANY_A);
        const ops = Array.from({ length: 5 }, () =>
            dbA.user.update({
                where: { id: 'rec-belongs-to-b' },
                data: { name: 'Hacked' },
            } as any)
        );

        const settled = await Promise.allSettled(ops);
        // Every single operation must be rejected from the caller's perspective
        const rejectedCount = settled.filter(r => r.status === 'rejected').length;
        expect(rejectedCount).toBe(5);
        // Verify the error message propagates correctly
        const firstRejection = settled[0] as PromiseRejectedResult;
        expect(firstRejection.reason.message).toContain('access denied');
        expect(transactionMock).not.toHaveBeenCalled();
    });
});
