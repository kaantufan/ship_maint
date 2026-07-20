import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageMetric, UsageThresholdScope, UsageWindow } from '@prisma/client';

const globalPrisma = vi.hoisted(() => new Proxy({}, {
    get() {
        throw new Error('global Prisma must not be used when a transaction client is supplied');
    },
}));

vi.mock('../config/database', () => ({ prisma: globalPrisma }));

import {
    acknowledgeUsageAlert,
    createUsageThreshold,
    deleteUsageThreshold,
    updateUsageThreshold,
} from './usageAnalyticsService';
import { deleteAiQuota, saveAiQuota } from './aiUsageAnalyticsService';

function usageTx() {
    return {
        company: { findUnique: vi.fn().mockResolvedValue({ id: 'company-1' }) },
        user: { findFirst: vi.fn().mockResolvedValue({ id: 'user-1' }) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
        usageThreshold: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'threshold-1', companyId: 'company-1', name: 'Limit', scope: UsageThresholdScope.COMPANY,
                metric: UsageMetric.REQUEST_COUNT, window: UsageWindow.HOUR, limit: 10, userId: null,
                facilityId: null, routeTemplate: null, severity: 'WARNING', cooldownSeconds: 60, enabled: true,
                createdByAdminId: 'admin-1', lastTriggeredAt: null, createdAt: new Date(), updatedAt: new Date(),
            }),
            create: vi.fn().mockResolvedValue({ id: 'threshold-1', companyId: 'company-1' }),
            update: vi.fn().mockResolvedValue({ id: 'threshold-1', companyId: 'company-1' }),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        usageAlert: { update: vi.fn().mockResolvedValue({ id: 'alert-1' }) },
    };
}

function aiTx() {
    return {
        company: { findUnique: vi.fn().mockResolvedValue({ id: 'company-1' }) },
        user: { findFirst: vi.fn().mockResolvedValue({ id: 'user-1' }) },
        aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'quota-1', companyId: 'company-1' }),
            update: vi.fn().mockResolvedValue({ id: 'quota-1', companyId: 'company-1' }),
            delete: vi.fn().mockResolvedValue({ id: 'quota-1' }),
        },
    };
}

describe('platform admin services accept an atomic transaction client', () => {
    beforeEach(() => vi.clearAllMocks());

    it('keeps every usage control-plane lookup and mutation on the supplied client with company scope', async () => {
        const tx = usageTx();
        const input = {
            companyId: 'company-1', name: 'Limit', scope: UsageThresholdScope.COMPANY,
            metric: UsageMetric.REQUEST_COUNT, window: UsageWindow.HOUR, limit: 10,
        };

        await createUsageThreshold(input, tx as any);
        await updateUsageThreshold('threshold-1', 'company-1', { limit: 20 }, tx as any);
        await deleteUsageThreshold('threshold-1', 'company-1', tx as any);
        await acknowledgeUsageAlert('alert-1', 'company-1', 'admin-1', tx as any);

        expect(tx.company.findUnique).toHaveBeenCalledWith({ where: { id: 'company-1' }, select: { id: true } });
        expect(tx.usageThreshold.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'threshold-1', companyId: 'company-1' },
        }));
        expect(tx.usageThreshold.deleteMany).toHaveBeenCalledWith({ where: { id: 'threshold-1', companyId: 'company-1' } });
        expect(tx.usageAlert.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'alert-1', companyId: 'company-1' },
        }));
    });

    it('keeps quota create/update/delete on the supplied client and never drops company scope', async () => {
        const tx = aiTx();
        const input = { companyId: 'company-1', userId: 'user-1', monthlyTokenLimit: 1000 };

        await saveAiQuota(input, tx as any);
        expect(tx.aiUsageQuota.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
        }));

        tx.aiUsageQuota.findFirst.mockResolvedValueOnce({ id: 'quota-1', companyId: 'company-1' });
        await saveAiQuota(input, tx as any);
        expect(tx.aiUsageQuota.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'quota-1', companyId: 'company-1' },
        }));

        await deleteAiQuota('quota-1', 'company-1', tx as any);
        expect(tx.aiUsageQuota.delete).toHaveBeenCalledWith({ where: { id: 'quota-1', companyId: 'company-1' } });
    });
});
