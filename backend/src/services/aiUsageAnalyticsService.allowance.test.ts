import { describe, expect, it, vi } from 'vitest';

vi.mock('../config/database', () => ({ prisma: {} }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));

import { deleteAiQuota, getAiAssistAllowanceOverview, saveAiAssistAllowance } from './aiUsageAnalyticsService';

function fakeDb(overrides: Record<string, unknown> = {}) {
    return {
        company: { findUnique: vi.fn().mockResolvedValue({ id: 'company-1', plan: 'team', maxUsers: 6, maxFacilities: 2, features: {}, status: 'ACTIVE' }) },
        user: { count: vi.fn().mockResolvedValue(4) },
        aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn(async ({ data }: any) => ({ id: 'q-new', ...data })),
            update: vi.fn(async ({ data }: any) => ({ id: 'q-1', ...data })),
        },
        subscriptionEvent: { count: vi.fn().mockResolvedValue(7) },
        ...overrides,
    } as any;
}

describe('getAiAssistAllowanceOverview', () => {
    it('returns plan, active users, default, overrides, allowance and rolling-month usage', async () => {
        const db = fakeDb({ aiUsageQuota: { findFirst: vi.fn().mockResolvedValue({ aiAssistsPerUserOverride: null, aiAssistsCompanyCap: 200 }) } });
        const now = new Date('2026-11-18T12:00:00.000Z');
        await expect(getAiAssistAllowanceOverview('company-1', db, now)).resolves.toEqual({
            plan: 'team', activeUsers: 4, perUserDefault: 80, perUserOverride: null, companyCap: 200, allowance: 200, usedThisMonth: 7,
        });
        expect(db.subscriptionEvent.count).toHaveBeenCalledWith({
            where: {
                companyId: 'company-1', type: 'AI_ASSIST_CONSUMED',
                occurredAt: { gte: new Date('2026-10-19T12:00:00.000Z'), lte: now },
            },
        });
    });

    it('throws for an unknown company', async () => {
        const db = fakeDb({ company: { findUnique: vi.fn().mockResolvedValue(null) } });
        await expect(getAiAssistAllowanceOverview('missing', db)).rejects.toThrow('Company not found');
    });
});

describe('saveAiAssistAllowance', () => {
    it('creates the company-level row with only the allowance fields when none exists', async () => {
        const db = fakeDb();
        await saveAiAssistAllowance({ companyId: 'company-1', aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: null, createdByAdminId: 'admin-1' }, db);
        expect(db.aiUsageQuota.findFirst).toHaveBeenCalledWith({ where: { companyId: 'company-1', userId: null } });
        expect(db.aiUsageQuota.create).toHaveBeenCalledWith({
            data: { companyId: 'company-1', createdByAdminId: 'admin-1', aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: null },
        });
    });

    it('updates the existing row without touching token or USD ceilings', async () => {
        const db = fakeDb({ aiUsageQuota: { findFirst: vi.fn().mockResolvedValue({ id: 'q-1' }), update: vi.fn(async ({ data }: any) => ({ id: 'q-1', ...data })) } });
        await saveAiAssistAllowance({ companyId: 'company-1', aiAssistsPerUserOverride: null, aiAssistsCompanyCap: null }, db);
        expect(db.aiUsageQuota.update).toHaveBeenCalledWith({
            where: { id: 'q-1', companyId: 'company-1' },
            data: { aiAssistsPerUserOverride: null, aiAssistsCompanyCap: null },
        });
    });

    it.each([-1, 1.5, 1_000_001, Number.NaN])('rejects %s and unknown companies', async (bad) => {
        await expect(saveAiAssistAllowance({ companyId: 'company-1', aiAssistsPerUserOverride: bad, aiAssistsCompanyCap: null }, fakeDb())).rejects.toThrow('INVALID_AI_ALLOWANCE');
        await expect(saveAiAssistAllowance({ companyId: 'x', aiAssistsPerUserOverride: 1, aiAssistsCompanyCap: null }, fakeDb({ company: { findUnique: vi.fn().mockResolvedValue(null) } }))).rejects.toThrow('COMPANY_NOT_FOUND');
    });
});

describe('deleteAiQuota keeps per-seat allowance overrides', () => {
    it('clears only the token/USD ceiling when the company row also holds allowance overrides', async () => {
        const db = fakeDb({ aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue({ id: 'q-1', companyId: 'company-1', userId: null, aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: null }),
            update: vi.fn().mockResolvedValue({}), delete: vi.fn(),
        } });
        await deleteAiQuota('q-1', 'company-1', db);
        expect(db.aiUsageQuota.delete).not.toHaveBeenCalled();
        expect(db.aiUsageQuota.update).toHaveBeenCalledWith({
            where: { id: 'q-1', companyId: 'company-1' },
            data: { monthlyTokenLimit: null, monthlyCostLimitUsd: null },
        });
    });

    it('deletes the row when no allowance override is set', async () => {
        const db = fakeDb({ aiUsageQuota: {
            findFirst: vi.fn().mockResolvedValue({ id: 'q-2', companyId: 'company-1', userId: null, aiAssistsPerUserOverride: null, aiAssistsCompanyCap: null }),
            update: vi.fn(), delete: vi.fn().mockResolvedValue({}),
        } });
        await deleteAiQuota('q-2', 'company-1', db);
        expect(db.aiUsageQuota.delete).toHaveBeenCalledWith({ where: { id: 'q-2', companyId: 'company-1' } });
        expect(db.aiUsageQuota.update).not.toHaveBeenCalled();
    });
});
