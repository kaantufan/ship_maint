import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invalidate, disconnect } = vi.hoisted(() => ({
    invalidate: vi.fn(),
    disconnect: vi.fn(),
}));

vi.mock('../middleware/auth', () => ({ invalidateUserCacheAcrossInstances: invalidate }));
vi.mock('../socket/socketServer', () => ({ disconnectPersonnelSocketsAcrossInstances: disconnect }));

import {
    bumpTenantUserAuthorizationRevisions,
    propagateTenantAuthorizationChange,
} from './adminTenantLifecycleService';

const companyId = '00000000-0000-4000-8000-000000000201';

describe('admin tenant lifecycle authorization effects', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        invalidate.mockResolvedValue(undefined);
        disconnect.mockResolvedValue(0);
    });

    it('bumps every revision monotonically with CAS chunks and fails on a short write', async () => {
        const updateMany = vi.fn()
            .mockResolvedValueOnce({ count: 2 })
            .mockResolvedValueOnce({ count: 0 });
        const tx = { user: { updateMany } };
        const users = Array.from({ length: 501 }, (_, index) => ({
            id: `user-${index}`,
            updatedAt: new Date(1_000 + index),
        }));
        await expect(bumpTenantUserAuthorizationRevisions(tx, companyId, users))
            .rejects.toMatchObject({ statusCode: 409, code: 'TENANT_USER_REVISION_CONFLICT' });
        expect(updateMany).toHaveBeenCalledTimes(1);

        updateMany.mockReset().mockResolvedValueOnce({ count: 500 }).mockResolvedValueOnce({ count: 1 });
        await bumpTenantUserAuthorizationRevisions(tx, companyId, users);
        expect(updateMany).toHaveBeenCalledTimes(2);
        for (const [{ data }] of updateMany.mock.calls) {
            expect(data.updatedAt.getTime()).toBeGreaterThan(users.at(-1)!.updatedAt.getTime());
        }
    });

    it('deduplicates/sorts fanout, caps concurrency at 16 and attempts every user', async () => {
        let active = 0;
        let maximum = 0;
        invalidate.mockImplementation(async () => {
            active += 1;
            maximum = Math.max(maximum, active);
            await new Promise((resolve) => setTimeout(resolve, 1));
            active -= 1;
        });
        const ids = [...Array.from({ length: 40 }, (_, index) => `user-${String(index).padStart(2, '0')}`), 'user-03'];
        await propagateTenantAuthorizationChange(companyId, ids.reverse(), 'tenant-suspended');
        expect(invalidate).toHaveBeenCalledTimes(40);
        expect(disconnect).toHaveBeenCalledTimes(40);
        expect(maximum).toBeLessThanOrEqual(16);
        expect(invalidate.mock.calls.map(([id]) => id)).toEqual([...new Set(ids)].sort());
    });

    it('attempts all fanout targets and returns canonical 503 when any effect rejects', async () => {
        invalidate.mockImplementation(async (userId: string) => {
            if (userId === 'user-02') throw new Error('redis unavailable');
        });
        disconnect.mockImplementation(async (_companyId: string, [userId]: string[]) => {
            if (userId === 'user-03') throw new Error('zero subscribers');
            return 0;
        });
        await expect(propagateTenantAuthorizationChange(
            companyId,
            ['user-03', 'user-01', 'user-02'],
            'tenant-activated',
        )).rejects.toMatchObject({ statusCode: 503, code: 'TENANT_AUTHORIZATION_PROPAGATION_FAILED' });
        expect(invalidate).toHaveBeenCalledTimes(3);
        expect(disconnect).toHaveBeenCalledTimes(3);
    });
});
