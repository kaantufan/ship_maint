import { getTenantPrisma } from '../../config/tenantPrisma';
import { ForbiddenError } from '../../utils/errors';

function monthStart(now = new Date()): Date {
    return new Date(now.getFullYear(), now.getMonth(), 1);
}

export async function assertAiQuotaAvailable(companyId: string, userId: string, estimatedTokens: number): Promise<void> {
    const db = getTenantPrisma(companyId);
    // Older isolated unit-test clients and rolling deployments may not expose
    // the additive quota delegate yet. Quota enforcement is fail-open only for
    // that schema capability mismatch; a real configured quota still fails
    // closed when the delegate exists.
    const quotaDelegate = (db as any).aiUsageQuota;
    if (!quotaDelegate?.findFirst) return;
    const quota = await quotaDelegate.findFirst({ where: { enabled: true, OR: [{ userId }, { userId: null }] }, orderBy: { userId: 'desc' } });
    if (!quota || !quota.hardStop) return;
    const usage = await db.aiCostLog.aggregate({ where: { userId: quota.userId ? userId : undefined, createdAt: { gte: monthStart() }, success: true }, _sum: { totalTokens: true, costUsd: true } });
    const tokens = (usage._sum.totalTokens || 0) + Math.max(0, Math.ceil(estimatedTokens));
    const cost = Number(usage._sum.costUsd || 0);
    if ((quota.monthlyTokenLimit && tokens > quota.monthlyTokenLimit) || (quota.monthlyCostLimitUsd && cost >= quota.monthlyCostLimitUsd)) {
        throw new ForbiddenError('AI usage quota exceeded for this account.', 'AI_QUOTA_EXCEEDED');
    }
}
