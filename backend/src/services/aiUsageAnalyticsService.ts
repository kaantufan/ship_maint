import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';

type AiUsageAnalyticsDb = Prisma.TransactionClient | typeof prisma;

export interface AiUsageFilters { companyId?: string; userId?: string; startDate?: Date; endDate?: Date; supportSafe?: boolean; }

function range(filters: AiUsageFilters) {
    const end = filters.endDate || new Date();
    return { gte: filters.startDate || new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000), lte: end };
}

function sum(group: any) {
    return { calls: group._count._all, tokens: group._sum.totalTokens || 0, costUsd: Number(group._sum.costUsd || 0) };
}

export async function getAiUsageOverview(filters: AiUsageFilters = {}) {
    const where: Prisma.AiCostLogWhereInput = { companyId: filters.companyId, userId: filters.userId, createdAt: range(filters) };
    const [rows, companyGroups, userGroups, modelGroups] = await Promise.all([
        prisma.aiCostLog.findMany({ where, select: { totalTokens: true, costUsd: true, success: true, durationMs: true }, take: 100_000 }),
        prisma.aiCostLog.groupBy({ by: ['companyId'], where, _count: { _all: true }, _sum: { totalTokens: true, costUsd: true }, orderBy: { _sum: { totalTokens: 'desc' } }, take: 100 }),
        prisma.aiCostLog.groupBy({ by: ['companyId', 'userId'], where: { ...where, userId: { not: null } }, _count: { _all: true }, _sum: { totalTokens: true, costUsd: true }, orderBy: { _sum: { totalTokens: 'desc' } }, take: 200 }),
        prisma.aiCostLog.groupBy({ by: ['provider', 'model', 'operation'], where, _count: { _all: true }, _sum: { totalTokens: true, costUsd: true }, orderBy: { _sum: { totalTokens: 'desc' } }, take: 100 }),
    ]);
    const companies = companyGroups.map((group) => group.companyId);
    const users = userGroups.map((group) => group.userId).filter((id): id is string => Boolean(id));
    const [companyRows, userRows] = await Promise.all([
        companies.length ? prisma.company.findMany({ where: { id: { in: companies } }, select: { id: true, name: true } }) : [],
        users.length ? prisma.user.findMany({
            where: { id: { in: users } },
            select: filters.supportSafe ? { id: true, companyId: true } : { id: true, name: true, email: true, companyId: true },
        }) : [],
    ]);
    const companyMap = new Map(companyRows.map((row) => [row.id, row]));
    // Preserve the company boundary during enrichment. User IDs are globally
    // unique today, but the composite key prevents a future join or malformed
    // ledger row from attaching another tenant's identity to this aggregate.
    const userMap = new Map(userRows.map((row) => [`${row.companyId}:${row.id}`, row]));
    const totalTokens = rows.reduce((sumValue, row) => sumValue + row.totalTokens, 0);
    const totalCost = rows.reduce((sumValue, row) => sumValue + Number(row.costUsd), 0);
    const successful = rows.filter((row) => row.success).length;
    return {
        range: range(filters),
        totals: { calls: rows.length, tokens: totalTokens, costUsd: Number(totalCost.toFixed(6)), successRate: rows.length ? successful / rows.length : 0, avgDurationMs: rows.filter((row) => row.durationMs !== null).reduce((sumValue, row) => sumValue + (row.durationMs || 0), 0) / (rows.filter((row) => row.durationMs !== null).length || 1) },
        companies: companyGroups.map((group) => ({ company: companyMap.get(group.companyId) || { id: group.companyId, name: 'Unknown company' }, ...sum(group) })),
        users: userGroups.map((group) => ({
            user: group.userId
                ? filters.supportSafe
                    ? { id: group.userId, name: 'User', email: '', companyId: group.companyId }
                    : userMap.get(`${group.companyId}:${group.userId}`) || { id: group.userId, name: 'Unknown user', email: '', companyId: group.companyId }
                : null,
            company: companyMap.get(group.companyId) || { id: group.companyId, name: 'Unknown company' },
            ...sum(group),
        })),
        models: modelGroups.map((group) => ({ provider: group.provider, model: group.model, operation: group.operation, ...sum(group) })),
    };
}

export async function listAiQuotas(companyId?: string) {
    return prisma.aiUsageQuota.findMany({ where: companyId ? { companyId } : undefined, orderBy: { createdAt: 'desc' } });
}

export interface AiQuotaInput { companyId: string; userId?: string; monthlyTokenLimit?: number; monthlyCostLimitUsd?: number; hardStop?: boolean; enabled?: boolean; createdByAdminId?: string; }

export async function saveAiQuota(input: AiQuotaInput, db: AiUsageAnalyticsDb = prisma) {
    if (!input.monthlyTokenLimit && !input.monthlyCostLimitUsd) throw new Error('QUOTA_LIMIT_REQUIRED');
    if (input.monthlyTokenLimit !== undefined && (!Number.isInteger(input.monthlyTokenLimit) || input.monthlyTokenLimit <= 0)) throw new Error('INVALID_TOKEN_LIMIT');
    if (input.monthlyCostLimitUsd !== undefined && (!Number.isFinite(input.monthlyCostLimitUsd) || input.monthlyCostLimitUsd <= 0)) throw new Error('INVALID_COST_LIMIT');
    const company = await db.company.findUnique({ where: { id: input.companyId }, select: { id: true } });
    if (!company) throw new Error('COMPANY_NOT_FOUND');
    if (input.userId) {
        const user = await db.user.findFirst({ where: { id: input.userId, companyId: input.companyId }, select: { id: true } });
        if (!user) throw new Error('USER_SCOPE_MISMATCH');
    }
    const existing = await db.aiUsageQuota.findFirst({ where: { companyId: input.companyId, userId: input.userId || null } });
    const data = { monthlyTokenLimit: input.monthlyTokenLimit, monthlyCostLimitUsd: input.monthlyCostLimitUsd, hardStop: input.hardStop ?? true, enabled: input.enabled ?? true, createdByAdminId: input.createdByAdminId };
    return existing
        ? db.aiUsageQuota.update({ where: { id: existing.id, companyId: input.companyId }, data })
        : db.aiUsageQuota.create({ data: { companyId: input.companyId, userId: input.userId, ...data } });
}

export async function deleteAiQuota(id: string, companyId: string, db: AiUsageAnalyticsDb = prisma): Promise<void> {
    await db.aiUsageQuota.delete({ where: { id, companyId } });
}
