import { describe, expect, it, vi } from 'vitest';
import { computeAiAssistAllowance, resolveAiAssistAllowance } from './aiAssistAllowanceService';
import { PLAN_DEFINITIONS } from './planDefinitions';

function fakeDb(quota: { aiAssistsMonthlyPool: number | null; aiAssistsCompanyCap: number | null } | null) {
    return {
        user: { count: vi.fn().mockResolvedValue(40) },
        aiUsageQuota: { findFirst: vi.fn().mockResolvedValue(quota) },
    } as any;
}

describe('computeAiAssistAllowance', () => {
    it('returns the pool, capped by the company cap when one is set', () => {
        expect(computeAiAssistAllowance(400, null)).toBe(400);
        expect(computeAiAssistAllowance(400, 120)).toBe(120);
        expect(computeAiAssistAllowance(400, 1000)).toBe(400);
        expect(computeAiAssistAllowance(400, 0)).toBe(0);
    });
});

describe('plan pools per workspace', () => {
    it.each([
        ['free', 20], ['evaluation', 1500], ['basic', 400], ['team', 400], ['pro', 1500], ['enterprise', 5000],
    ])('%s has %i assists per month for the whole workspace', (plan, pool) => {
        expect(PLAN_DEFINITIONS[plan].aiAssistsPerMonth).toBe(pool);
    });
});

describe('resolveAiAssistAllowance', () => {
    it('reads only the company-level quota row and does not grow with users', async () => {
        const db = fakeDb(null);
        const result = await resolveAiAssistAllowance('company-1', 400, db);
        expect(db.aiUsageQuota.findFirst).toHaveBeenCalledWith({
            where: { companyId: 'company-1', userId: null },
            select: { aiAssistsMonthlyPool: true, aiAssistsCompanyCap: true },
        });
        expect(db.user.count).not.toHaveBeenCalled();
        expect(result).toEqual({ planPool: 400, poolOverride: null, companyCap: null, allowance: 400 });
    });

    it('lets the pool override replace the plan pool, including zero', async () => {
        const override = await resolveAiAssistAllowance('company-1', 400, fakeDb({ aiAssistsMonthlyPool: 900, aiAssistsCompanyCap: null }));
        expect(override).toEqual({ planPool: 400, poolOverride: 900, companyCap: null, allowance: 900 });
        const zero = await resolveAiAssistAllowance('company-1', 400, fakeDb({ aiAssistsMonthlyPool: 0, aiAssistsCompanyCap: null }));
        expect(zero.allowance).toBe(0);
    });

    it('applies the company cap as min(pool override ?? plan pool, cap)', async () => {
        const capped = await resolveAiAssistAllowance('company-1', 1500, fakeDb({ aiAssistsMonthlyPool: null, aiAssistsCompanyCap: 150 }));
        expect(capped).toMatchObject({ companyCap: 150, allowance: 150 });
        const cappedOverride = await resolveAiAssistAllowance('company-1', 400, fakeDb({ aiAssistsMonthlyPool: 900, aiAssistsCompanyCap: 600 }));
        expect(cappedOverride.allowance).toBe(600);
        const notReached = await resolveAiAssistAllowance('company-1', 400, fakeDb({ aiAssistsMonthlyPool: null, aiAssistsCompanyCap: 1000 }));
        expect(notReached.allowance).toBe(400);
    });
});
