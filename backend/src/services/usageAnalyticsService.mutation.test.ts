import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageAlertSeverity, UsageMetric, UsageThresholdScope, UsageWindow } from '@prisma/client';

const mocks = vi.hoisted(() => ({
    globalDb: {
        company: { findUnique: vi.fn() },
        user: { findFirst: vi.fn() },
        facility: { findFirst: vi.fn() },
        usageThreshold: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
        usageAlert: { update: vi.fn() },
    },
}));

vi.mock('../config/database', () => ({ prisma: mocks.globalDb }));

import {
    acknowledgeUsageAlert,
    createUsageThreshold,
    deleteUsageThreshold,
    updateUsageThreshold,
} from './usageAnalyticsService';

function transactionDb() {
    return {
        company: { findUnique: vi.fn().mockResolvedValue({ id: 'company-1' }) },
        user: { findFirst: vi.fn().mockResolvedValue({ id: 'user-1' }) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
        usageThreshold: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'threshold-1',
                companyId: 'company-1',
                name: 'Requests',
                scope: UsageThresholdScope.COMPANY,
                metric: UsageMetric.REQUEST_COUNT,
                window: UsageWindow.HOUR,
                limit: 10,
                userId: null,
                facilityId: null,
                routeTemplate: null,
                severity: UsageAlertSeverity.WARNING,
                cooldownSeconds: 3600,
                enabled: true,
            }),
            create: vi.fn().mockResolvedValue({ id: 'threshold-1', companyId: 'company-1' }),
            update: vi.fn().mockResolvedValue({ id: 'threshold-1', companyId: 'company-1' }),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        usageAlert: { update: vi.fn().mockResolvedValue({ id: 'alert-1' }) },
    };
}

describe('usage analytics mutation transaction client', () => {
    beforeEach(() => vi.clearAllMocks());

    it('keeps create, update, delete, and acknowledge operations on the supplied client', async () => {
        const db = transactionDb();
        const createInput = {
            companyId: 'company-1',
            name: 'Requests',
            scope: UsageThresholdScope.COMPANY,
            metric: UsageMetric.REQUEST_COUNT,
            window: UsageWindow.HOUR,
            limit: 10,
        };

        await createUsageThreshold(createInput, db as any);
        await updateUsageThreshold('threshold-1', 'company-1', { enabled: false }, db as any);
        await deleteUsageThreshold('threshold-1', 'company-1', db as any);
        await acknowledgeUsageAlert('alert-1', 'admin-1', db as any);

        expect(db.usageThreshold.create).toHaveBeenCalledOnce();
        expect(db.usageThreshold.update).toHaveBeenCalledOnce();
        expect(db.usageThreshold.deleteMany).toHaveBeenCalledOnce();
        expect(db.usageAlert.update).toHaveBeenCalledOnce();
        expect(mocks.globalDb.company.findUnique).not.toHaveBeenCalled();
        expect(mocks.globalDb.usageThreshold.create).not.toHaveBeenCalled();
        expect(mocks.globalDb.usageThreshold.update).not.toHaveBeenCalled();
        expect(mocks.globalDb.usageThreshold.deleteMany).not.toHaveBeenCalled();
        expect(mocks.globalDb.usageAlert.update).not.toHaveBeenCalled();
    });
});
