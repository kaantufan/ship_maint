/**
 * Task 2.1 — tenantPrisma upsert handler tests (R1)
 *
 * Verifies that the new upsert handler in getTenantPrisma:
 *  1. Injects companyId into create block for tenant-scoped models
 *  2. Injects companyId into where block for flat {id} style lookups
 *  3. Validates inner companyId for compound unique keys and throws on mismatch
 *  4. Strips companyId from update block (cannot change owning tenant)
 *  5. Passes through non-scoped models unchanged
 *
 * Attack vector closed (R1 + CO-1): a caller could previously call
 *   tenantPrisma.model.upsert({ where: { compound: { companyId: attackerTenantId } }, ... })
 * The handler now throws immediately on cross-tenant compound key mismatch and
 * always forces create.companyId to the authenticated tenant's value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Hoisted mocks (must be vi.hoisted so the variable exists when vi.mock runs) ──
const { upsertMock, findFirstMock } = vi.hoisted(() => {
    return {
        upsertMock: vi.fn(),
        findFirstMock: vi.fn(),
    };
});

vi.mock('../config/database', () => {
    const buildFakeModel = () => ({
        upsert: upsertMock,
        findFirst: findFirstMock,
    });

    const fakePrisma: any = {
        notificationPreference: buildFakeModel(),
        facility: buildFakeModel(),
        adminUser: buildFakeModel(),
        $extends: (ext: any) => {
            const handlers = ext.query.$allModels;

            const wrap = (modelName: string) => ({
                async upsert(args: any) {
                    return handlers.upsert({
                        model: modelName.charAt(0).toUpperCase() + modelName.slice(1),
                        args,
                        query: async (a: any) => upsertMock(a),
                    });
                },
                async findFirst(args: any) {
                    return handlers.findFirst({
                        model: modelName.charAt(0).toUpperCase() + modelName.slice(1),
                        args,
                        query: async (a: any) => findFirstMock(a),
                    });
                },
            });

            return {
                notificationPreference: wrap('notificationPreference'),
                facility: wrap('facility'),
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

describe('tenantPrisma — upsert handler (R1)', () => {
    beforeEach(() => {
        upsertMock.mockReset();
        findFirstMock.mockReset();
        upsertMock.mockResolvedValue({ id: 'pref-1', companyId: COMPANY_A });
    });

    // ─── 1. Same-tenant upsert with flat {id} where ────────────────────────
    it('injects companyId into create block and where for flat {id} lookup', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await db.notificationPreference.upsert({
            where: { id: 'pref-1' } as any,
            update: { enabled: true },
            create: { userId: 'user-1', channel: 'EMAIL', type: 'WO_ASSIGNED', enabled: true } as any,
        });

        expect(upsertMock).toHaveBeenCalledTimes(1);
        const passedArgs = upsertMock.mock.calls[0][0];
        // create must have companyId injected
        expect(passedArgs.create.companyId).toBe(COMPANY_A);
        // where must have companyId injected (flat style)
        expect(passedArgs.where.companyId).toBe(COMPANY_A);
        // update must NOT have companyId (it was not set, and the strip logic leaves it clean)
        expect(passedArgs.update.companyId).toBeUndefined();
    });

    // ─── 2. Same-tenant upsert with compound unique where ─────────────────
    it('allows compound unique where when inner companyId matches caller tenant', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await db.notificationPreference.upsert({
            where: {
                userId_channel_type_companyId: {
                    userId: 'user-1',
                    channel: 'EMAIL',
                    type: 'WO_ASSIGNED',
                    companyId: COMPANY_A,
                },
            } as any,
            update: { enabled: false },
            create: {
                userId: 'user-1',
                channel: 'EMAIL',
                type: 'WO_ASSIGNED',
                enabled: false,
                companyId: COMPANY_A,
            } as any,
        });

        expect(upsertMock).toHaveBeenCalledTimes(1);
        const passedArgs = upsertMock.mock.calls[0][0];
        expect(passedArgs.create.companyId).toBe(COMPANY_A);
        // Inner compound key companyId must be unchanged (still COMPANY_A)
        expect(passedArgs.where.userId_channel_type_companyId.companyId).toBe(COMPANY_A);
    });

    // ─── 3. Cross-tenant attack via compound unique key → THROW (CO-1 regression) ──
    it('throws when compound unique where contains a different tenant companyId', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await expect(
            db.notificationPreference.upsert({
                where: {
                    userId_channel_type_companyId: {
                        userId: 'user-attacker',
                        channel: 'EMAIL',
                        type: 'WO_ASSIGNED',
                        // Attacker supplies COMPANY_B to try to upsert into another tenant's records
                        companyId: COMPANY_B,
                    },
                } as any,
                update: { enabled: true },
                create: {
                    userId: 'user-attacker',
                    channel: 'EMAIL',
                    type: 'WO_ASSIGNED',
                    enabled: true,
                } as any,
            })
        ).rejects.toThrow('Cross-tenant upsert blocked');

        // The underlying upsert must NOT have been called — blocked before reaching DB
        expect(upsertMock).not.toHaveBeenCalled();
    });

    // ─── 4. companyId in update block is silently stripped ─────────────────
    it('strips companyId from update block so tenant ownership cannot be changed', async () => {
        const db = getTenantPrisma(COMPANY_A);
        await db.facility.upsert({
            where: { id: 'fac-1' } as any,
            update: { name: 'New Name', companyId: COMPANY_B } as any,
            create: { name: 'New Name' } as any,
        });

        expect(upsertMock).toHaveBeenCalledTimes(1);
        const passedArgs = upsertMock.mock.calls[0][0];
        // companyId must be stripped from update
        expect(passedArgs.update.companyId).toBeUndefined();
        // Non-companyId field must survive untouched
        expect(passedArgs.update.name).toBe('New Name');
    });

    // ─── 5. Non-scoped model passes through completely unchanged ──────────
    it('passes through non-scoped model upsert without injecting companyId', async () => {
        const db = getTenantPrisma(COMPANY_A);
        const inputCreate = { email: 'admin@example.com', role: 'SUPER_ADMIN' };
        const inputUpdate = { role: 'ADMIN' };

        await db.adminUser.upsert({
            where: { id: 'admin-1' } as any,
            update: inputUpdate as any,
            create: inputCreate as any,
        });

        expect(upsertMock).toHaveBeenCalledTimes(1);
        const passedArgs = upsertMock.mock.calls[0][0];
        // create must NOT have companyId injected for non-scoped models
        expect(passedArgs.create.companyId).toBeUndefined();
        // update must be untouched
        expect(passedArgs.update).toEqual(inputUpdate);
        // where must not have companyId injected
        expect(passedArgs.where.companyId).toBeUndefined();
    });
});
