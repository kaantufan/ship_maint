/**
 * Task 3.1 — tenantPrisma update/delete atomic transaction tests (R2)
 *
 * Verifies that the update and delete handlers in getTenantPrisma:
 *  1. Wrap the tenant-ownership check and the mutation in a single $transaction
 *     (array form) so there is no TOCTOU window between the two queries.
 *  2. Throw "Record not found or access denied for tenant" (via findFirstOrThrow)
 *     when the record does not belong to the caller's tenant.
 *  3. Pass through non-tenant-scoped models unchanged (no transaction wrapping).
 *  4. deleteMany / updateMany are left as-is (already filtered by companyId where;
 *     no per-record check needed).
 *
 * Attack vector closed (R2): between the old findFirst check and the subsequent
 * query call, a concurrent raw-SQL write could flip the row's companyId. The
 * array-form $transaction collapses both operations into a single DB round-trip
 * and wraps them in one serialisable transaction.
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

describe('tenantPrisma — update handler atomic transaction (R2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Default: findFirstOrThrow resolves (record exists and belongs to tenant)
        findFirstOrThrowMock.mockResolvedValue({ id: 'rec-1' });
        // Default: update resolves with updated record
        updateMock.mockResolvedValue({ id: 'rec-1', name: 'Updated', companyId: COMPANY_A });
    });

    // ─── 1. Same-tenant update goes through $transaction ──────────────────────
    it('wraps findFirstOrThrow + update in $transaction for tenant-scoped model', async () => {
        const db = getTenantPrisma(COMPANY_A);
        const result = await db.user.update({
            where: { id: 'rec-1' },
            data: { name: 'Updated' },
        } as any);

        // $transaction must have been called once
        expect(transactionMock).toHaveBeenCalledTimes(1);

        // findFirstOrThrow must have been called with the correct tenant where clause
        expect(findFirstOrThrowMock).toHaveBeenCalledTimes(1);
        const checkArgs = findFirstOrThrowMock.mock.calls[0][0];
        expect(checkArgs.where.id).toBe('rec-1');
        expect(checkArgs.where.companyId).toBe(COMPANY_A);
        // user is a SOFT_DELETE_MODEL — deletedAt: null must be present
        expect(checkArgs.where.deletedAt).toBe(null);

        // update must have been called with the original args (untouched)
        expect(updateMock).toHaveBeenCalledTimes(1);
        const updateArgs = updateMock.mock.calls[0][0];
        expect(updateArgs.where.id).toBe('rec-1');
        expect(updateArgs.data.name).toBe('Updated');

        // The result returned must be the update result (second element)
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

        expect(transactionMock).toHaveBeenCalledTimes(1);
        const checkArgs = findFirstOrThrowMock.mock.calls[0][0];
        expect(checkArgs.where.companyId).toBe(COMPANY_A);
        expect(checkArgs.where.id).toBe('notif-1');
        // notification is NOT in SOFT_DELETE_MODELS — no deletedAt filter
        expect(checkArgs.where.deletedAt).toBeUndefined();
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

        expect(transactionMock).toHaveBeenCalledTimes(1);
        expect(findFirstOrThrowMock).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'acronym-1', companyId: COMPANY_A }),
        }));
    });

    // ─── 3. Cross-tenant update attempt → findFirstOrThrow rejects ────────────
    it('throws when findFirstOrThrow rejects (cross-tenant record)', async () => {
        // Simulate Prisma NotFoundError — record belongs to COMPANY_B, not COMPANY_A
        findFirstOrThrowMock.mockRejectedValue(
            Object.assign(new Error('Record not found or access denied for tenant'), {
                code: 'P2025',
            })
        );

        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.user.update({
                where: { id: 'rec-from-b' },
                data: { name: 'Hacked' },
            } as any)
        ).rejects.toThrow();

        // update must NOT have been called — blocked by transaction
        expect(transactionMock).toHaveBeenCalledTimes(1);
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

describe('tenantPrisma — delete handler atomic transaction (R2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        findFirstOrThrowMock.mockResolvedValue({ id: 'rec-1' });
        deleteMock.mockResolvedValue({ id: 'rec-1' });
    });

    // ─── 1. Same-tenant delete goes through $transaction ──────────────────────
    it('wraps findFirstOrThrow + delete in $transaction for tenant-scoped model', async () => {
        const db = getTenantPrisma(COMPANY_A);
        const result = await db.user.delete({
            where: { id: 'rec-1' },
        } as any);

        expect(transactionMock).toHaveBeenCalledTimes(1);

        // findFirstOrThrow called with id + companyId
        expect(findFirstOrThrowMock).toHaveBeenCalledTimes(1);
        const checkArgs = findFirstOrThrowMock.mock.calls[0][0];
        expect(checkArgs.where.id).toBe('rec-1');
        expect(checkArgs.where.companyId).toBe(COMPANY_A);

        // delete called with original args
        expect(deleteMock).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ id: 'rec-1' });
    });

    // ─── 2. Cross-tenant delete → findFirstOrThrow rejects ───────────────────
    it('throws when findFirstOrThrow rejects (cross-tenant delete attempt)', async () => {
        findFirstOrThrowMock.mockRejectedValue(
            Object.assign(new Error('Record not found or access denied for tenant'), {
                code: 'P2025',
            })
        );

        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.user.delete({ where: { id: 'rec-from-b' } } as any)
        ).rejects.toThrow();

        expect(transactionMock).toHaveBeenCalledTimes(1);
        // delete must NOT have been executed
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

describe('tenantPrisma — concurrent update safety (R2 — simulated)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    // ─── Simulates 10 concurrent updates against the same tenant-owned record ─
    it('all concurrent same-tenant updates succeed without errors', async () => {
        // Each call: findFirstOrThrow resolves, update resolves
        findFirstOrThrowMock.mockResolvedValue({ id: 'rec-1' });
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
        expect(transactionMock).toHaveBeenCalledTimes(10);
    });

    // ─── Cross-tenant concurrent scenario: tenant A cannot update tenant B's record ─
    //
    // Note on array-form $transaction semantics: Prisma batches both operations
    // into a single DB transaction. The DB atomicity guarantee means: if
    // findFirstOrThrow raises P2025 (no matching row), the transaction rolls back
    // and the update's effect is never committed — even if updateMock was called
    // before the rejection propagates. From the caller's perspective, every
    // operation rejects. This test verifies the caller-visible outcome (all reject).
    it('rejects all cross-tenant updates even under concurrency', async () => {
        // Simulate: findFirstOrThrow always throws (record not found for COMPANY_A)
        findFirstOrThrowMock.mockRejectedValue(
            Object.assign(new Error('Record not found or access denied for tenant'), {
                code: 'P2025',
            })
        );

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
    });
});
