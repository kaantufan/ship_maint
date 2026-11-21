import { describe, expect, it, vi } from 'vitest';
import { computeAiAssistAllowance, resolveAiAssistAllowance } from './aiAssistAllowanceService';
import { PLAN_DEFINITIONS } from './planDefinitions';

function fakeDb(activeUsers: number, quota: { aiAssistsPerUserOverride: number | null; aiAssistsCompanyCap: number | null } | null) {
    return {
        user: { count: vi.fn().mockResolvedValue(activeUsers) },
        aiUsageQuota: { findFirst: vi.fn().mockResolvedValue(quota) },
    } as any;
}

describe('computeAiAssistAllowance', () => {
    it('multiplies the per-user allowance by active users, with a minimum of one user', () => {
        expect(computeAiAssistAllowance(10, 3, null)).toBe(30);
        expect(computeAiAssistAllowance(10, 0, null)).toBe(10);
    });

    it('applies the company cap after the per-seat multiplication', () => {
        expect(computeAiAssistAllowance(50, 4, 120)).toBe(120);
        expect(computeAiAssistAllowance(50, 2, 120)).toBe(100);
        expect(computeAiAssistAllowance(50, 2, 0)).toBe(0);
    });
});

describe('plan defaults per active user', () => {
    it.each([
        ['free', 10], ['evaluation', 10], ['basic', 50], ['team', 80], ['pro', 130], ['enterprise', 200],
    ])('%s is %i per user per month', (plan, perUser) => {
        expect(PLAN_DEFINITIONS[plan].maxAiAssistsPerUser).toBe(perUser);
    });
});

describe('resolveAiAssistAllowance', () => {
    it('counts only approved, active, non-deleted users of the company', async () => {
        const db = fakeDb(3, null);
        const result = await resolveAiAssistAllowance('company-1', 10, db);
        expect(db.user.count).toHaveBeenCalledWith({
            where: { companyId: 'company-1', status: 'APPROVED', isActive: true, deletedAt: null },
        });
        expect(db.aiUsageQuota.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { companyId: 'company-1', userId: null },
        }));
        expect(result).toEqual({ activeUsers: 3, perUserDefault: 10, perUserOverride: null, companyCap: null, allowance: 30 });
    });

    it('uses a minimum of one user when nobody is active', async () => {
        await expect(resolveAiAssistAllowance('company-1', 200, fakeDb(0, null))).resolves.toMatchObject({ activeUsers: 0, allowance: 200 });
    });

    it('lets the per-user override replace the plan default, including zero', async () => {
        const override = await resolveAiAssistAllowance('company-1', 10, fakeDb(4, { aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: null }));
        expect(override).toMatchObject({ perUserOverride: 25, allowance: 100 });
        const zero = await resolveAiAssistAllowance('company-1', 10, fakeDb(4, { aiAssistsPerUserOverride: 0, aiAssistsCompanyCap: null }));
        expect(zero.allowance).toBe(0);
    });

    it('applies the company cap as min(perUser x users, cap)', async () => {
        const capped = await resolveAiAssistAllowance('company-1', 80, fakeDb(5, { aiAssistsPerUserOverride: null, aiAssistsCompanyCap: 150 }));
        expect(capped).toMatchObject({ companyCap: 150, allowance: 150 });
        const notReached = await resolveAiAssistAllowance('company-1', 80, fakeDb(1, { aiAssistsPerUserOverride: null, aiAssistsCompanyCap: 150 }));
        expect(notReached.allowance).toBe(80);
    });

    it('computes enterprise as 200 per active user', async () => {
        const result = await resolveAiAssistAllowance('company-1', PLAN_DEFINITIONS.enterprise.maxAiAssistsPerUser, fakeDb(12, null));
        expect(result.allowance).toBe(2400);
    });
});
