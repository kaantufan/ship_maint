import { Prisma, UserStatus } from '@prisma/client';
import { prisma } from '../config/database';

type AllowanceDb = Prisma.TransactionClient | typeof prisma;

export const AI_ASSIST_ROLLING_MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/** Upper bound for admin-set per-user and company-cap values. */
export const AI_ASSIST_SETTING_MAX = 1_000_000;

/** Company pool = per-user allowance x active users (minimum 1), then optionally capped. */
export function computeAiAssistAllowance(perUser: number, activeUsers: number, companyCap: number | null): number {
    const total = perUser * Math.max(1, activeUsers);
    return companyCap === null ? total : Math.min(total, companyCap);
}

/**
 * Resolve the company's monthly AI-assist allowance at check time. Overrides live on
 * the company-level (userId null) AiUsageQuota row and apply regardless of its
 * token/USD `enabled` flag, which only governs those ceilings.
 */
export async function resolveAiAssistAllowance(companyId: string, perUserDefault: number, db: AllowanceDb = prisma) {
    const [activeUsers, quota] = await Promise.all([
        db.user.count({ where: { companyId, status: UserStatus.APPROVED, isActive: true, deletedAt: null } }),
        db.aiUsageQuota.findFirst({
            where: { companyId, userId: null },
            select: { aiAssistsPerUserOverride: true, aiAssistsCompanyCap: true },
        }),
    ]);
    const perUserOverride = quota?.aiAssistsPerUserOverride ?? null;
    const companyCap = quota?.aiAssistsCompanyCap ?? null;
    return {
        activeUsers,
        perUserDefault,
        perUserOverride,
        companyCap,
        allowance: computeAiAssistAllowance(perUserOverride ?? perUserDefault, activeUsers, companyCap),
    };
}
