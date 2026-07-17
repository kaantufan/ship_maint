import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    globalDb: {
        company: { findUnique: vi.fn() },
        user: { findFirst: vi.fn() },
        aiUsageQuota: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    },
}));

vi.mock('../config/database', () => ({ prisma: mocks.globalDb }));

import { deleteAiQuota, saveAiQuota } from './aiUsageAnalyticsService';

describe('AI usage mutation transaction client', () => {
    beforeEach(() => vi.clearAllMocks());

    it('uses only the supplied client for quota validation and creation', async () => {
        const db = {
            company: { findUnique: vi.fn().mockResolvedValue({ id: 'company-1' }) },
            user: { findFirst: vi.fn().mockResolvedValue({ id: 'user-1' }) },
            aiUsageQuota: {
                findFirst: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({ id: 'quota-1', companyId: 'company-1', userId: 'user-1' }),
                update: vi.fn(),
                delete: vi.fn(),
            },
        };

        await saveAiQuota({ companyId: 'company-1', userId: 'user-1', monthlyTokenLimit: 1000 }, db as any);

        expect(db.aiUsageQuota.create).toHaveBeenCalledOnce();
        expect(mocks.globalDb.company.findUnique).not.toHaveBeenCalled();
        expect(mocks.globalDb.user.findFirst).not.toHaveBeenCalled();
        expect(mocks.globalDb.aiUsageQuota.findFirst).not.toHaveBeenCalled();
    });

    it('uses only the supplied client for quota deletion', async () => {
        const db = {
            company: { findUnique: vi.fn() },
            user: { findFirst: vi.fn() },
            aiUsageQuota: {
                findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn().mockResolvedValue({ id: 'quota-1' }),
            },
        };

        await deleteAiQuota('quota-1', db as any);

        expect(db.aiUsageQuota.delete).toHaveBeenCalledWith({ where: { id: 'quota-1' } });
        expect(mocks.globalDb.aiUsageQuota.delete).not.toHaveBeenCalled();
    });
});
