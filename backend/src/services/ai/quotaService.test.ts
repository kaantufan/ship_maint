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
        mockRedis.set.mockResolvedValue('OK');
        mockRedis.hgetall.mockResolvedValue({ tokens: '0', costUsd: '0' });
        mockRedis.eval.mockResolvedValue(1);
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

    it('ignores an allowance-only company row that has no token or USD ceiling', async () => {
        mockDb.aiUsageQuota.findFirst.mockResolvedValue({
            userId: null, hardStop: true, monthlyTokenLimit: null, monthlyCostLimitUsd: null,
            aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: null,
        });
        await expect(assertAiQuotaAvailable('company-1', 'user-1', 10)).resolves.toBeNull();
        expect(mockRedis.eval).not.toHaveBeenCalled();
    });

    it.each([NaN, Infinity, -1, Number.MAX_VALUE])(
        'rejects unsafe estimated token input %s before Redis mutation',
        async (estimatedTokens) => {
            await expect(assertAiQuotaAvailable(
                'company-1',
                'user-1',
                estimatedTokens,
            )).rejects.toThrow('AI_QUOTA_UNAVAILABLE');
            expect(mockRedis.eval).not.toHaveBeenCalled();
        },
    );

    it('preserves null-as-zero cost compatibility', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        await expect(assertAiQuotaAvailable(
            'company-1',
            'user-1',
            10,
            null,
        )).resolves.toBeTruthy();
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

    it('atomically resizes a preliminary reservation against current durable and reserved usage', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        const reservation = await assertAiQuotaAvailable('company-1', 'user-1', 10);
        mockRedis.hgetall.mockResolvedValue({ tokens: '10', costUsd: '0' });
        mockRedis.eval.mockClear();

        await reservation!.resize(75);

        const resizeCall = mockRedis.eval.mock.calls.find(([script]) => (
            String(script).includes('RESIZE_AI_QUOTA_RESERVATION_V1')
        ));
        expect(resizeCall).toEqual(expect.arrayContaining([
            expect.stringContaining('RESIZE_AI_QUOTA_RESERVATION_V1'),
            2,
            expect.stringContaining('company-1:company'),
            expect.stringContaining('company-1:company:'),
            expect.stringMatching(/^[0-9a-f-]+:1$/),
            10,
            0,
            75,
            0,
        ]));
        await reservation!.release();
        expect(mockRedis.eval).toHaveBeenLastCalledWith(
            expect.any(String),
            1,
            expect.stringContaining('company-1:company:'),
            75,
            0,
        );
    });

    it('rejects a resize that would exceed quota without mutating the reservation', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 80, costUsd: 0 } });
        const reservation = await assertAiQuotaAvailable('company-1', 'user-1', 10);
        mockRedis.hgetall.mockResolvedValue({ tokens: '10', costUsd: '0' });
        mockRedis.multi.mockClear();

        await expect(reservation!.resize(25)).rejects.toMatchObject({
            code: 'AI_QUOTA_EXCEEDED',
        });
        expect(mockRedis.multi).not.toHaveBeenCalled();
    });

    it('fails closed on corrupt Redis reservation accounting', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        mockRedis.hgetall.mockResolvedValue({ tokens: 'NaN', costUsd: '0' });

        await expect(assertAiQuotaAvailable(
            'company-1',
            'user-1',
            10,
        )).rejects.toThrow('AI_QUOTA_UNAVAILABLE');
        expect(mockRedis.multi).not.toHaveBeenCalled();
    });

    it('rejects a stale lock holder before it can mutate quota accounting', async () => {
        let finishAggregate!: (value: { _sum: { totalTokens: number; costUsd: number } }) => void;
        const aggregateStarted = new Promise<void>((resolve) => {
            mockDb.aiCostLog.aggregate.mockImplementationOnce(() => {
                resolve();
                return new Promise((finish) => { finishAggregate = finish; });
            });
        });
        // The first result is the fencing token. While the durable usage read
        // is stalled, the Redis lease expires; the fenced mutation must then
        // reject rather than applying a stale admission decision.
        mockRedis.eval
            .mockResolvedValueOnce(41)
            .mockResolvedValueOnce(-1)
            .mockResolvedValueOnce(0);

        const reservation = assertAiQuotaAvailable('company-1', 'user-1', 10);
        await aggregateStarted;
        finishAggregate({ _sum: { totalTokens: 0, costUsd: 0 } });

        await expect(reservation).rejects.toThrow('AI_QUOTA_UNAVAILABLE');
        expect(mockRedis.multi).not.toHaveBeenCalled();
    });

    it('rejects a stale resize fence without changing the owned reservation', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        const reservation = await assertAiQuotaAvailable('company-1', 'user-1', 10);
        let finishAggregate!: (value: { _sum: { totalTokens: number; costUsd: number } }) => void;
        const aggregateStarted = new Promise<void>((resolve) => {
            mockDb.aiCostLog.aggregate.mockImplementationOnce(() => {
                resolve();
                return new Promise((finish) => { finishAggregate = finish; });
            });
        });
        mockRedis.hgetall.mockResolvedValue({ tokens: '10', costUsd: '0' });
        mockRedis.eval.mockClear();
        mockRedis.eval
            .mockResolvedValueOnce(42)
            .mockResolvedValueOnce(-1)
            .mockResolvedValueOnce(0);

        const resize = reservation!.resize(75);
        await aggregateStarted;
        finishAggregate({ _sum: { totalTokens: 0, costUsd: 0 } });

        await expect(resize).rejects.toThrow('AI_QUOTA_UNAVAILABLE');
        await reservation!.release();
        const releaseCall = mockRedis.eval.mock.calls.find(([script]) => (
            String(script).includes('RELEASE_AI_QUOTA_RESERVATION_V1')
        ));
        expect(releaseCall).toEqual(expect.arrayContaining([
            expect.stringContaining('RELEASE_AI_QUOTA_RESERVATION_V1'),
            1,
            expect.stringContaining('company-1:company:'),
            10,
            0,
        ]));
    });

    it('honors the atomic Redis-side quota decision when reservations change after the read', async () => {
        mockDb.aiCostLog.aggregate.mockResolvedValue({ _sum: { totalTokens: 0, costUsd: 0 } });
        const reservation = await assertAiQuotaAvailable('company-1', 'user-1', 10);
        mockRedis.hgetall.mockResolvedValue({ tokens: '10', costUsd: '0' });
        mockRedis.eval.mockClear();
        mockRedis.eval
            .mockResolvedValueOnce(43)
            .mockResolvedValueOnce(-3)
            .mockResolvedValueOnce(0);

        await expect(reservation!.resize(75)).rejects.toMatchObject({
            code: 'AI_QUOTA_EXCEEDED',
        });
    });
});
