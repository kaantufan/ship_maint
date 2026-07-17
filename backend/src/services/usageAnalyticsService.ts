import crypto from 'crypto';
import { Prisma, UsageAlertSeverity, UsageAlertStatus, UsageMetric, UsageThresholdScope, UsageWindow } from '@prisma/client';
import { prisma } from '../config/database';

export interface UsageFilters {
    companyId?: string;
    userId?: string;
    facilityId?: string;
    routeTemplate?: string;
    startDate?: Date;
    endDate?: Date;
    supportSafe?: boolean;
}

function asNumber(value: number | bigint | null | undefined): number {
    return typeof value === 'bigint' ? Number(value) : Number(value || 0);
}

function dateRange(filters: UsageFilters): { gte: Date; lte: Date } {
    const lte = filters.endDate || new Date();
    const gte = filters.startDate || new Date(lte.getTime() - 24 * 60 * 60 * 1000);
    return { gte, lte };
}

function bucketWhere(filters: UsageFilters): Prisma.UsageMeteringBucketWhereInput {
    const range = dateRange(filters);
    return {
        companyId: filters.companyId,
        userId: filters.userId,
        facilityId: filters.facilityId,
        routeTemplate: filters.routeTemplate,
        bucketStart: range,
    };
}

function p95(values: number[]): number {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function totals(rows: Array<{ requestCount: number; errorCount: number; blockedCount: number; requestBytes: bigint; responseBytes: bigint; latencyCount: number; latencySumMs: bigint; latencyReservoir: Prisma.JsonValue }>) {
    const latencyValues = rows.flatMap((row) => Array.isArray(row.latencyReservoir) ? row.latencyReservoir.map(Number).filter(Number.isFinite) : []);
    const requests = rows.reduce((sum, row) => sum + row.requestCount, 0);
    const errors = rows.reduce((sum, row) => sum + row.errorCount, 0);
    const blocked = rows.reduce((sum, row) => sum + row.blockedCount, 0);
    const latencyCount = rows.reduce((sum, row) => sum + row.latencyCount, 0);
    const latencySumMs = rows.reduce((sum, row) => sum + asNumber(row.latencySumMs), 0);
    return {
        requests,
        errors,
        blocked,
        errorRate: requests ? errors / requests : 0,
        requestBytes: rows.reduce((sum, row) => sum + asNumber(row.requestBytes), 0),
        responseBytes: rows.reduce((sum, row) => sum + asNumber(row.responseBytes), 0),
        avgLatencyMs: latencyCount ? latencySumMs / latencyCount : 0,
        p95LatencyMs: p95(latencyValues),
    };
}

export async function getUsageOverview(filters: UsageFilters = {}) {
    const where = bucketWhere(filters);
    const [rows, companyGroups, userGroups, routeGroups] = await Promise.all([
        prisma.usageMeteringBucket.findMany({ where, take: 50_000, orderBy: { bucketStart: 'desc' }, select: { requestCount: true, errorCount: true, blockedCount: true, requestBytes: true, responseBytes: true, latencyCount: true, latencySumMs: true, latencyReservoir: true } }),
        prisma.usageMeteringBucket.groupBy({ by: ['companyId'], where, _sum: { requestCount: true, errorCount: true, blockedCount: true, requestBytes: true, responseBytes: true, latencyCount: true, latencySumMs: true }, orderBy: { _sum: { requestCount: 'desc' } }, take: 100 }),
        prisma.usageMeteringBucket.groupBy({ by: ['companyId', 'userId'], where: { ...where, userId: { not: null } }, _sum: { requestCount: true, errorCount: true, blockedCount: true, requestBytes: true, responseBytes: true, latencyCount: true, latencySumMs: true }, orderBy: { _sum: { requestCount: 'desc' } }, take: 200 }),
        prisma.usageMeteringBucket.groupBy({ by: ['companyId', 'routeTemplate', 'method'], where, _sum: { requestCount: true, errorCount: true, blockedCount: true, requestBytes: true, responseBytes: true, latencyCount: true, latencySumMs: true }, orderBy: { _sum: { requestCount: 'desc' } }, take: 200 }),
    ]);
    const companyIds = companyGroups.map((group) => group.companyId);
    const userIds = userGroups.map((group) => group.userId).filter((id): id is string => Boolean(id));
    const [companies, users] = await Promise.all([
        companyIds.length ? prisma.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true } }) : [],
        userIds.length ? prisma.user.findMany({
            where: { id: { in: userIds } },
            select: filters.supportSafe ? { id: true, companyId: true } : { id: true, name: true, email: true, companyId: true },
        }) : [],
    ]);
    const companyMap = new Map(companies.map((company) => [company.id, company]));
    // The grouping key is companyId + userId. Keep the same composite key for
    // enrichment so a malformed/cross-tenant row can never borrow a user's
    // name or email from another company.
    const userMap = new Map(users.map((user) => [`${user.companyId}:${user.id}`, user]));
    const groupTotals = (group: any) => ({
        requests: group._sum.requestCount || 0,
        errors: group._sum.errorCount || 0,
        blocked: group._sum.blockedCount || 0,
        requestBytes: asNumber(group._sum.requestBytes),
        responseBytes: asNumber(group._sum.responseBytes),
        avgLatencyMs: group._sum.latencyCount ? asNumber(group._sum.latencySumMs) / group._sum.latencyCount : 0,
    });
    return {
        range: dateRange(filters),
        totals: totals(rows),
        companies: companyGroups.map((group) => ({ company: companyMap.get(group.companyId) || { id: group.companyId, name: 'Unknown company' }, ...groupTotals(group) })),
        users: userGroups.map((group) => ({
            user: group.userId
                ? filters.supportSafe
                    ? { id: group.userId, name: 'User', email: '', companyId: group.companyId }
                    : userMap.get(`${group.companyId}:${group.userId}`) || { id: group.userId, name: 'Unknown user', email: '', companyId: group.companyId }
                : null,
            company: companyMap.get(group.companyId) || { id: group.companyId, name: 'Unknown company' },
            ...groupTotals(group),
        })),
        routes: routeGroups.map((group) => ({ company: companyMap.get(group.companyId) || { id: group.companyId, name: 'Unknown company' }, routeTemplate: group.routeTemplate, method: group.method, ...groupTotals(group) })),
    };
}

export async function getCompanyUsage(companyId: string, filters: Omit<UsageFilters, 'companyId'> = {}) {
    return getUsageOverview({ ...filters, companyId });
}

export interface UsageThresholdInput {
    companyId: string;
    name: string;
    scope: UsageThresholdScope;
    metric: UsageMetric;
    window: UsageWindow;
    limit: number;
    userId?: string;
    facilityId?: string;
    routeTemplate?: string;
    severity?: UsageAlertSeverity;
    cooldownSeconds?: number;
    enabled?: boolean;
    createdByAdminId?: string;
}

type UsageMutationDb = Pick<
    Prisma.TransactionClient,
    'company' | 'user' | 'facility' | 'usageThreshold' | 'usageAlert'
>;

function validateThreshold(input: UsageThresholdInput): void {
    if (!input.name.trim() || !Number.isFinite(input.limit) || input.limit <= 0) throw new Error('INVALID_THRESHOLD');
    if (input.scope === UsageThresholdScope.USER && !input.userId) throw new Error('THRESHOLD_USER_REQUIRED');
    if (input.scope === UsageThresholdScope.FACILITY && !input.facilityId) throw new Error('THRESHOLD_FACILITY_REQUIRED');
    if (input.scope === UsageThresholdScope.ROUTE && !input.routeTemplate) throw new Error('THRESHOLD_ROUTE_REQUIRED');
    if (!Number.isInteger(input.cooldownSeconds ?? 3600) || (input.cooldownSeconds ?? 3600) < 60 || (input.cooldownSeconds ?? 3600) > 30 * 24 * 60 * 60) throw new Error('INVALID_COOLDOWN');
}

export async function listUsageThresholds(companyId?: string) {
    return prisma.usageThreshold.findMany({ where: companyId ? { companyId } : undefined, orderBy: { createdAt: 'desc' } });
}

export async function createUsageThreshold(input: UsageThresholdInput, db: UsageMutationDb = prisma) {
    validateThreshold(input);
    const company = await db.company.findUnique({ where: { id: input.companyId }, select: { id: true } });
    if (!company) throw new Error('COMPANY_NOT_FOUND');
    if (input.userId) {
        const user = await db.user.findFirst({ where: { id: input.userId, companyId: input.companyId }, select: { id: true } });
        if (!user) throw new Error('THRESHOLD_USER_SCOPE_MISMATCH');
    }
    if (input.facilityId) {
        const facility = await db.facility.findFirst({ where: { id: input.facilityId, companyId: input.companyId }, select: { id: true } });
        if (!facility) throw new Error('THRESHOLD_FACILITY_SCOPE_MISMATCH');
    }
    return db.usageThreshold.create({ data: { ...input, name: input.name.trim(), limit: input.limit, severity: input.severity || UsageAlertSeverity.WARNING, cooldownSeconds: input.cooldownSeconds ?? 3600, enabled: input.enabled ?? true } });
}

export async function updateUsageThreshold(id: string, companyId: string, input: Partial<Omit<UsageThresholdInput, 'companyId' | 'createdByAdminId'>>, db: UsageMutationDb = prisma) {
    const current = await db.usageThreshold.findFirst({ where: { id, companyId } });
    if (!current) throw new Error('THRESHOLD_NOT_FOUND');
    const next = { ...current, ...input, companyId } as UsageThresholdInput;
    validateThreshold(next);
    if (next.userId) {
        const user = await db.user.findFirst({ where: { id: next.userId, companyId }, select: { id: true } });
        if (!user) throw new Error('THRESHOLD_USER_SCOPE_MISMATCH');
    }
    if (next.facilityId) {
        const facility = await db.facility.findFirst({ where: { id: next.facilityId, companyId }, select: { id: true } });
        if (!facility) throw new Error('THRESHOLD_FACILITY_SCOPE_MISMATCH');
    }
    return db.usageThreshold.update({ where: { id }, data: input as Prisma.UsageThresholdUpdateInput });
}

export async function deleteUsageThreshold(id: string, companyId: string, db: UsageMutationDb = prisma): Promise<void> {
    const result = await db.usageThreshold.deleteMany({ where: { id, companyId } });
    if (result.count !== 1) throw new Error('THRESHOLD_NOT_FOUND');
}

export async function listUsageAlerts(filters: { companyId?: string; status?: UsageAlertStatus; take?: number } = {}) {
    return prisma.usageAlert.findMany({ where: { companyId: filters.companyId, status: filters.status }, orderBy: { createdAt: 'desc' }, take: Math.min(filters.take || 100, 200), include: { threshold: { select: { name: true, metric: true, window: true } }, company: { select: { id: true, name: true } } } });
}

export async function acknowledgeUsageAlert(id: string, adminUserId: string, db: UsageMutationDb = prisma): Promise<void> {
    await db.usageAlert.update({ where: { id }, data: { status: UsageAlertStatus.ACKNOWLEDGED, acknowledgedAt: new Date(), acknowledgedBy: adminUserId } });
}

function windowStart(window: UsageWindow, now: Date): Date {
    const duration = window === UsageWindow.MINUTE ? 60_000 : window === UsageWindow.HOUR ? 3_600_000 : 86_400_000;
    return new Date(Math.floor(now.getTime() / duration) * duration);
}

function metricValue(metric: UsageMetric, aggregate: ReturnType<typeof totals>): number {
    if (metric === UsageMetric.REQUEST_COUNT) return aggregate.requests;
    if (metric === UsageMetric.ERROR_RATE) return aggregate.errorRate;
    if (metric === UsageMetric.P95_LATENCY_MS) return aggregate.p95LatencyMs;
    if (metric === UsageMetric.REQUEST_BYTES) return aggregate.requestBytes;
    if (metric === UsageMetric.RESPONSE_BYTES) return aggregate.responseBytes;
    return aggregate.blocked;
}

export async function evaluateUsageThresholds(now = new Date()): Promise<number> {
    const thresholds = await prisma.usageThreshold.findMany({ where: { enabled: true } });
    let created = 0;
    for (const threshold of thresholds) {
        const start = windowStart(threshold.window, now);
        const rows = await prisma.usageMeteringBucket.findMany({ where: { companyId: threshold.companyId, bucketStart: { gte: start, lte: now }, userId: threshold.userId || undefined, facilityId: threshold.facilityId || undefined, routeTemplate: threshold.routeTemplate || undefined }, select: { requestCount: true, errorCount: true, blockedCount: true, requestBytes: true, responseBytes: true, latencyCount: true, latencySumMs: true, latencyReservoir: true } });
        const value = metricValue(threshold.metric, totals(rows));
        const cooldownActive = threshold.lastTriggeredAt && now.getTime() - threshold.lastTriggeredAt.getTime() < threshold.cooldownSeconds * 1000;
        if (value < threshold.limit || cooldownActive) continue;
        const dedupeKey = crypto.createHash('sha256').update(`${threshold.id}:${start.toISOString()}`).digest('hex');
        try {
            await prisma.usageAlert.create({ data: { thresholdId: threshold.id, companyId: threshold.companyId, userId: threshold.userId, facilityId: threshold.facilityId, metric: threshold.metric, value, limit: threshold.limit, windowStart: start, windowEnd: now, severity: threshold.severity, dedupeKey, message: `${threshold.name} exceeded its configured limit.`, } });
            await prisma.usageThreshold.update({ where: { id: threshold.id }, data: { lastTriggeredAt: now } });
            created++;
        } catch (error: any) {
            if (error?.code !== 'P2002') throw error;
        }
    }
    return created;
}
