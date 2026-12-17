import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';

type AllowanceDb = Prisma.TransactionClient | typeof prisma;

export const AI_ASSIST_ROLLING_MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/** Upper bound for admin-set pool and company-cap values. */
export const AI_ASSIST_SETTING_MAX = 1_000_000;

/** Workspace pool = the plan's fixed monthly pool or the admin's pool override, then optionally capped. */
export function computeAiAssistAllowance(pool: number, companyCap: number | null): number {
    return companyCap === null ? pool : Math.min(pool, companyCap);
}

/**
 * Resolve the company's monthly AI-assist allowance at check time. The pool is fixed per
 * plan: adding users (free or paid) does not grow it. Overrides live on the company-level
 * (userId null) AiUsageQuota row and apply regardless of its token/USD `enabled` flag,
 * which only governs those ceilings.
 */
export async function resolveAiAssistAllowance(companyId: string, planPool: number, db: AllowanceDb = prisma) {
    const quota = await db.aiUsageQuota.findFirst({
        where: { companyId, userId: null },
        select: { aiAssistsMonthlyPool: true, aiAssistsCompanyCap: true },
    });
    const poolOverride = quota?.aiAssistsMonthlyPool ?? null;
    const companyCap = quota?.aiAssistsCompanyCap ?? null;
    return {
        planPool,
        poolOverride,
        companyCap,
        allowance: computeAiAssistAllowance(poolOverride ?? planPool, companyCap),
    };
}
