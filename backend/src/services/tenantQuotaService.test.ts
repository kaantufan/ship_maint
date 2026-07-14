import { describe, expect, it, vi } from 'vitest';
import { lockAndCheckTenantQuota } from './tenantQuotaService';

function quotaHarness(input: {
    maxUsers?: number;
    maxFacilities?: number;
    users?: number;
    facilities?: number;
}) {
    let users = input.users ?? 0;
    let facilities = input.facilities ?? 0;
    let lockTail: Promise<void> = Promise.resolve();

    async function transaction<T>(callback: (tx: any) => Promise<T>): Promise<T> {
        const predecessor = lockTail;
        let release!: () => void;
        lockTail = new Promise<void>((resolve) => { release = resolve; });
        const tx = {
            $queryRaw: vi.fn(async () => predecessor),
            company: {
                findUnique: vi.fn().mockResolvedValue({
                    plan: 'basic',
                    maxUsers: input.maxUsers ?? 30,
                    maxFacilities: input.maxFacilities ?? 10,
                }),
            },
            user: { count: vi.fn(async () => users) },
            facility: { count: vi.fn(async () => facilities) },
        };
        try {
            return await callback(tx);
        } finally {
            release();
        }
    }

    return {
        transaction,
        incrementUser: () => { users += 1; },
        incrementFacility: () => { facilities += 1; },
        usage: () => ({ users, facilities }),
    };
}

describe('lockAndCheckTenantQuota', () => {
    it('serializes two facility creates competing for the last plan slot', async () => {
        const harness = quotaHarness({ facilities: 9, maxFacilities: 10 });
        const create = () => harness.transaction(async (tx) => {
            const quota = await lockAndCheckTenantQuota(tx, 'company-1', 'facility');
            if (quota.allowed) harness.incrementFacility();
            return quota.allowed;
        });

        const results = await Promise.all([create(), create()]);

        expect(results.sort()).toEqual([false, true]);
        expect(harness.usage().facilities).toBe(10);
    });

    it('serializes a fresh create and restore competing for the last user slot', async () => {
        const harness = quotaHarness({ users: 29, maxUsers: 30 });
        const activate = () => harness.transaction(async (tx) => {
            const quota = await lockAndCheckTenantQuota(tx, 'company-1', 'user');
            if (quota.allowed) harness.incrementUser();
            return quota.allowed;
        });

        const [freshCreate, restore] = await Promise.all([activate(), activate()]);

        expect([freshCreate, restore].filter(Boolean)).toHaveLength(1);
        expect(harness.usage().users).toBe(30);
    });

    it('counts only active non-deleted tenant rows inside the locked transaction', async () => {
        const harness = quotaHarness({ users: 0, facilities: 0 });

        await harness.transaction(async (tx) => {
            await lockAndCheckTenantQuota(tx, 'company-1', 'user');
            expect(tx.user.count).toHaveBeenCalledWith({
                where: {
                    companyId: 'company-1',
                    isActive: true,
                    deletedAt: null,
                },
            });
        });
    });
});
