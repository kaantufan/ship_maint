import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDb } = vi.hoisted(() => ({ mockDb: { aiUsageQuota: { findFirst: vi.fn() }, aiCostLog: { aggregate: vi.fn() } } }));
vi.mock('../../config/tenantPrisma', () => ({ getTenantPrisma: () => mockDb }));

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
        await expect(assertAiQuotaAvailable('company-1', 'user-1', 10)).resolves.toBeUndefined();
    });
});
