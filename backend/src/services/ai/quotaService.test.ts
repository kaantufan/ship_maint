import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDb, mockRedis } = vi.hoisted(() => {
    const mockRedis = {
        set: vi.fn().mockResolvedValue('OK'),
        hgetall: vi.fn().mockResolvedValue({ tokens: '0', costUsd: '0' }),
        multi: vi.fn(() => ({
            hincrby: vi.fn().mockReturnThis(),
            hincrbyfloat: vi.fn().mockReturnThis(),
            expireat: vi.fn().mockReturnThis(),
            exec: vi.fn().mockResolvedValue([]),
        })),
        eval: vi.fn().mockResolvedValue(1),
    };
    return {
        mockRedis,
        mockDb: { aiUsageQuota: { findFirst: vi.fn() }, aiCostLog: { aggregate: vi.fn() } },
    };
});
vi.mock('../../config/tenantPrisma', () => ({ getTenantPrisma: () => mockDb }));
vi.mock('../../queues', () => ({ getRedisConnection: () => mockRedis, isRedisAvailable: () => true }));

import { assertAiQuotaAvailable } from './quotaService';

describe('assertAiQuotaAvailable', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockDb.aiUsageQuota.findFirst.mockResolvedValue({ userId: null, hardStop: true, monthlyTokenLimit: 100, monthlyCostLimitUsd: null });
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 80, costUsd: 0 } });
    });

    it('blocks a request that would exceed the configured token quota', async () => {
        await expect(assertAiQuotaAvailable('company-1', 'user-1', 25)).rejects.toMatchObject({ code: 'AI_QUOTA_EXCEEDED', statusCode: 403 });
    });

    it('allows requests when no quota is configured', async () => {
        mockDb.aiUsageQuota.findFirst.mockResolvedValue(null);
        await expect(assertAiQuotaAvailable('company-1', 'user-1', 10)).resolves.toBeNull();
    });

    it('fails closed when the quota delegate is unavailable', async () => {
        const findFirst = mockDb.aiUsageQuota.findFirst;
        (mockDb.aiUsageQuota as { findFirst?: typeof findFirst }).findFirst = undefined;
        try {
            await expect(assertAiQuotaAvailable('company-1', 'user-1', 10)).rejects.toThrow('AI_QUOTA_UNAVAILABLE');
        } finally {
            mockDb.aiUsageQuota.findFirst = findFirst;
        }
    });

    it('releases an active reservation at most once', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        const reservation = await assertAiQuotaAvailable('company-1', 'user-1', 10);
        mockRedis.eval.mockClear();

        await reservation!.release();
        await reservation!.release();

        expect(mockRedis.eval).toHaveBeenCalledOnce();
    });

    it('retains an ambiguous reservation until expiry instead of releasing it', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        const reservation = await assertAiQuotaAvailable('company-1', 'user-1', 10);
        mockRedis.eval.mockClear();

        reservation!.retainUntilExpiry();
        await reservation!.release();

        expect(mockRedis.eval).not.toHaveBeenCalled();
    });
});
