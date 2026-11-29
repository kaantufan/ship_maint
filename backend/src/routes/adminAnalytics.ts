/**
 * Admin Analytics Routes - Ultra Premium Admin Dashboard
 * Platform-level analytics API endpoints
 */

import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { query, param, validationResult } from 'express-validator';
import { FeedbackStatus } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { authenticateAdmin } from '../middleware/auth';
import { requireAdminPermission } from '../middleware/adminAuthorization';
import { PeriodType } from '../types/analytics';
import {
    getOverviewStats,
    getUsersAnalytics,
    getUserDetails,
    getWorksAnalytics,
    getFeedbackAnalytics,
    getActivityLogs,
    getCompanyUsersAnalytics
} from '../services/analyticsService';

const router = Router();

// ============================================
// RATE LIMITING
// ============================================

// 60 requests per 15 minutes per IP
const analyticsRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    store: createRateLimitStore('admin-analytics'),
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many analytics requests, please slow down' } },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false});

router.use(analyticsRateLimiter);

// ============================================
// AUDIT LOG HELPER
// ============================================

async function logAdminAnalyticsAccess(
    req: Request,
    action: string,
    description: string,
    metadata?: Record<string, unknown>
): Promise<void> {
    try {
        await prisma.adminAuditLog.create({
            data: {
                adminUserId: req.adminUser!.id,
                action,
                description,
                metadata: metadata ? (metadata as any) : undefined,
                ipAddress: req.ip || 'unknown'
            }
        });
    } catch (error) {
        logger.error('Failed to log admin analytics access', { error, action });
    }
}

// ============================================
// VALIDATION HELPERS
// ============================================

function handleValidationErrors(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({
            error: {
                code: 'VALIDATION_ERROR',
                message: 'Validation failed',
                details: errors.array()
            }
        });
        return true;
    }
    return false;
}

/**
 * The support role is not an analytics investigator. It can use the
 * assignment-scoped support inbox and the explicitly redacted usage/activity
 * read models, but it must not open arbitrary tenant PII from legacy analytics.
 */
function requirePrivilegedAnalyticsAccess(req: Request, res: Response, next: () => void): void {
    if (req.adminUser?.role === 'PLATFORM_SUPPORT') {
        res.status(403).json({
            error: {
                code: 'ADMIN_PERMISSION_DENIED',
                message: 'This analytics view is restricted to platform administrators.',
            },
        });
        return;
    }
    next();
}

// ============================================
// 1. GET /api/admin/analytics/overview
// ============================================

router.get('/overview', requireAdminPermission('usage.read'),
    authenticateAdmin,
    async (req: Request, res: Response) => {
        try {
            const stats = await getOverviewStats();

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_OVERVIEW',
                'Accessed analytics overview dashboard',
                { stats }
            );

            res.json({
                data: stats
            });
        } catch (error) {
            logger.error('Analytics overview error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load analytics overview'
                }
            });
        }
    }
);

// ============================================
// 2. GET /api/admin/analytics/users
// ============================================

router.get('/users', requireAdminPermission('usage.read'),
    authenticateAdmin,
    query('period')
        .optional()
        .isIn(['7d', '30d', '90d'])
        .withMessage('period must be 7d, 30d, or 90d'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const period = (req.query.period as PeriodType) || '30d';
            const data = await getUsersAnalytics(period);

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_USERS',
                `Accessed user analytics with period: ${period}`,
                { period }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('User analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load user analytics'
                }
            });
        }
    }
);

// ============================================
// 3. GET /api/admin/analytics/users/:id/details
// ============================================

router.get('/users/:id/details',
    requireAdminPermission('usage.read'),
    authenticateAdmin,
    requirePrivilegedAnalyticsAccess,
    param('id')
        .isUUID()
        .withMessage('User ID must be a valid UUID'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const userId = req.params.id;
            const userDetails = await getUserDetails(userId);

            if (!userDetails) {
                res.status(404).json({
                    error: {
                        code: 'USER_NOT_FOUND',
                        message: 'User not found'
                    }
                });
                return;
            }

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_USER_DETAILS',
                `Accessed detailed analytics for user: ${userDetails.user.email}`,
                { userId, userEmail: userDetails.user.email }
            );

            res.json({
                data: userDetails
            });
        } catch (error) {
            logger.error('User details analytics error', { error, userId: req.params.id });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load user details'
                }
            });
        }
    }
);

// ============================================
// 4. GET /api/admin/analytics/works
// ============================================

router.get('/works',
    requireAdminPermission('usage.read'),
    authenticateAdmin,
    query('period')
        .optional()
        .isIn(['7d', '30d', '90d'])
        .withMessage('period must be 7d, 30d, or 90d'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const period = (req.query.period as PeriodType) || '30d';
            const data = await getWorksAnalytics(period);

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_WORKS',
                `Accessed work order analytics with period: ${period}`,
                { period }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Works analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load works analytics'
                }
            });
        }
    }
);

// ============================================
// 5. GET /api/admin/analytics/feedback
// ============================================

router.get('/feedback',
    requireAdminPermission('support.read'),
    authenticateAdmin,
    requirePrivilegedAnalyticsAccess,
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('limit must be between 1 and 100')
        .toInt(),
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('page must be a positive integer')
        .toInt(),
    query('companyId').optional().isUUID(),
    query('status').optional().isIn(Object.values(FeedbackStatus)),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 50));
            const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));
            const companyId = (req.query.companyId as string) || undefined;
            const status = (req.query.status as FeedbackStatus) || undefined;

            const data = await getFeedbackAnalytics(page, limit, { companyId, status });

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_FEEDBACK',
                `Accessed feedback analytics (page ${page}, limit ${limit})`,
                { page, limit, companyId: companyId ?? null, status: status ?? null, totalCount: data.totalCount }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Feedback analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load feedback analytics'
                }
            });
        }
    }
);

// ============================================
// 6. GET /api/admin/analytics/activity-logs
// ============================================

router.get('/activity-logs', requireAdminPermission('activity.read'),
    authenticateAdmin,
    query('limit')
        .optional()
        .isInt({ min: 1, max: 1000 })
        .withMessage('limit must be between 1 and 1000')
        .toInt(),
    query('userId')
        .optional()
        .isUUID()
        .withMessage('userId must be a valid UUID'),
    query('action')
        .optional()
        .isString()
        .withMessage('action must be a string'),
    query('startDate')
        .optional()
        .isISO8601()
        .withMessage('startDate must be a valid ISO date'),
    query('endDate')
        .optional()
        .isISO8601()
        .withMessage('endDate must be a valid ISO date'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 100));
            const userId = req.query.userId as string | undefined;
            const action = req.query.action as string | undefined;
            const startDate = req.query.startDate
                ? new Date(req.query.startDate as string)
                : undefined;
            const endDate = req.query.endDate
                ? new Date(req.query.endDate as string)
                : undefined;

            const data = await getActivityLogs(limit, userId, action, startDate, endDate, {
                supportSafe: req.adminUser?.role === 'PLATFORM_SUPPORT',
            });

            // Keep the legacy response shape for existing clients while
            // directing new consumers to /api/admin/activity.
            res.setHeader('Deprecation', 'true');
            res.setHeader('Link', '</api/admin/activity>; rel="successor-version"');

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_ACTIVITY_LOGS',
                `Accessed activity logs (limit ${limit})`,
                { limit, userId, action, startDate, endDate }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Activity logs analytics error', { error });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load activity logs'
                }
            });
        }
    }
);

// ============================================
// 7. GET /api/admin/analytics/companies/:id/users
// ============================================

router.get('/companies/:id/users',
    requireAdminPermission('usage.read'),
    authenticateAdmin,
    requirePrivilegedAnalyticsAccess,
    param('id')
        .isUUID()
        .withMessage('Company ID must be a valid UUID'),
    async (req: Request, res: Response) => {
        if (handleValidationErrors(req, res)) return;

        try {
            const companyId = req.params.id;
            const data = await getCompanyUsersAnalytics(companyId);

            if (!data) {
                res.status(404).json({
                    error: {
                        code: 'COMPANY_NOT_FOUND',
                        message: 'Company not found'
                    }
                });
                return;
            }

            await logAdminAnalyticsAccess(
                req,
                'ANALYTICS_COMPANY_USERS',
                `Accessed user analytics for company: ${data.companyName}`,
                { companyId, companyName: data.companyName, userCount: data.totalUsers }
            );

            res.json({
                data
            });
        } catch (error) {
            logger.error('Company users analytics error', { error, companyId: req.params.id });
            res.status(500).json({
                error: {
                    code: 'ANALYTICS_ERROR',
                    message: 'Failed to load company users analytics'
                }
            });
        }
    }
);


// ============================================
// AI USAGE ANALYTICS — token + cost breakdown
// ============================================
router.get('/ai-usage', requireAdminPermission('aiUsage.read'),
    authenticateAdmin,
    async (req: Request, res: Response) => {
    try {
        const period = (req.query.period as string) || '30d';
        const days = period === '7d' ? 7 : period === '90d' ? 90 : 30;
        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

        const [byModel, byChatbot, dailyTrend, totals] = await Promise.all([
            // @neryth/raw-sql-scope -- platform-admin scope: cross-tenant aggregate by design (authenticateAdmin required at caller)
            prisma.$queryRawUnsafe<Array<{ model: string; provider: string; calls: number; total_tokens: number; cost_usd: number }>>(`
                SELECT model, provider,
                       COUNT(*)::int AS calls,
                       COALESCE(SUM("totalTokens"), 0)::int AS total_tokens,
                       COALESCE(SUM("costUsd"), 0)::float AS cost_usd
                FROM ai_cost_logs
                WHERE "createdAt" >= $1
                GROUP BY model, provider
                ORDER BY cost_usd DESC
                LIMIT 20
            `, since),
            // @neryth/raw-sql-scope -- platform-admin scope: cross-tenant aggregate by design
            prisma.$queryRawUnsafe<Array<{ chatbot_type: string | null; calls: number; cost_usd: number }>>(`
                SELECT "chatbotType" AS chatbot_type,
                       COUNT(*)::int AS calls,
                       COALESCE(SUM("costUsd"), 0)::float AS cost_usd
                FROM ai_cost_logs
                WHERE "createdAt" >= $1
                GROUP BY "chatbotType"
                ORDER BY calls DESC
            `, since),
            // @neryth/raw-sql-scope -- platform-admin scope: cross-tenant aggregate by design
            prisma.$queryRawUnsafe<Array<{ day: Date; tokens: number; cost: number }>>(`
                SELECT DATE_TRUNC('day', "createdAt") AS day,
                       COALESCE(SUM("totalTokens"), 0)::int AS tokens,
                       COALESCE(SUM("costUsd"), 0)::float AS cost
                FROM ai_cost_logs
                WHERE "createdAt" >= $1
                GROUP BY day
                ORDER BY day ASC
            `, since),
            // @neryth/raw-sql-scope -- platform-admin scope: cross-tenant aggregate by design
            prisma.$queryRawUnsafe<Array<{ calls: number; tokens: number; cost: number; success_rate: number; avg_ms: number | null }>>(`
                SELECT COUNT(*)::int AS calls,
                       COALESCE(SUM("totalTokens"), 0)::int AS tokens,
                       COALESCE(SUM("costUsd"), 0)::float AS cost,
                       COALESCE(AVG(CASE WHEN success THEN 1 ELSE 0 END) * 100, 0)::float AS success_rate,
                       AVG("durationMs")::float AS avg_ms
                FROM ai_cost_logs
                WHERE "createdAt" >= $1
            `, since),
        ]);

        // Densify daily trend so the chart has every date in range
        const trendMap = new Map<string, { tokens: number; cost: number }>();
        dailyTrend.forEach((row) => {
            trendMap.set(new Date(row.day).toISOString().slice(0, 10), { tokens: Number(row.tokens), cost: Number(row.cost) });
        });
        const denseTrend: Array<{ date: string; tokens: number; cost: number }> = [];
        for (let i = days - 1; i >= 0; i--) {
            const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
            const row = trendMap.get(d);
            denseTrend.push({ date: d, tokens: row?.tokens ?? 0, cost: row?.cost ?? 0 });
        }

        const t = totals[0] || { calls: 0, tokens: 0, cost: 0, success_rate: 0, avg_ms: null };
        res.json({
            success: true,
            data: {
                period,
                totals: {
                    calls: Number(t.calls),
                    tokens: Number(t.tokens),
                    cost: Number(t.cost),
                    successRate: Number(t.success_rate),
                    avgDurationMs: t.avg_ms ? Number(t.avg_ms) : null},
                byModel: byModel.map((m) => ({
                    model: m.model,
                    provider: m.provider,
                    calls: Number(m.calls),
                    totalTokens: Number(m.total_tokens),
                    costUsd: Number(m.cost_usd)})),
                byChatbot: byChatbot.map((c) => ({
                    chatbot: c.chatbot_type || 'unknown',
                    calls: Number(c.calls),
                    costUsd: Number(c.cost_usd)})),
                dailyTrend: denseTrend}});
    } catch (error) {
        logger.error('Failed to load AI usage analytics', { error });
        res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to load AI usage' } });
    }
});

// ============================================
// SYSTEM HEALTH — uptime, db latency, table sizes, container status
// ============================================
router.get('/system-health',
    requireAdminPermission('security.read'),
    authenticateAdmin,
    async (req: Request, res: Response) => {
    try {
        // DB roundtrip latency
        const tStart = Date.now();
        // @neryth/raw-sql-scope -- platform-admin scope: health probe, no tenant data
        await prisma.$queryRawUnsafe<Array<{ ok: number }>>(`SELECT 1 AS ok`);
        const dbLatencyMs = Date.now() - tStart;

        // Process metrics
        const memUsage = process.memoryUsage();
        const uptimeSec = process.uptime();

        // Row counts (sampling — fast on small tables, fine for god dash)
        // @neryth/raw-sql-scope -- platform-admin scope: cross-tenant aggregate by design
        const [counts] = await prisma.$queryRawUnsafe<Array<{ companies: number; users: number; work_orders: number; embeddings: number; ai_logs_24h: number }>>(`
            SELECT
                (SELECT COUNT(*)::int FROM companies) AS companies,
                (SELECT COUNT(*)::int FROM users WHERE "deletedAt" IS NULL) AS users,
                (SELECT COUNT(*)::int FROM work_orders) AS work_orders,
                (SELECT COUNT(*)::int FROM document_embeddings) AS embeddings,
                (SELECT COUNT(*)::int FROM ai_cost_logs WHERE "createdAt" >= NOW() - INTERVAL '24 hours') AS ai_logs_24h
        `);

        // Recent failed login attempts (security health)
        // @neryth/raw-sql-scope -- platform-admin scope: cross-tenant security aggregate by design
        const [security] = await prisma.$queryRawUnsafe<Array<{ failed_24h: number; locked_now: number }>>(`
            SELECT
                (SELECT COUNT(*)::int FROM login_attempts WHERE success = false AND "createdAt" >= NOW() - INTERVAL '24 hours') AS failed_24h,
                (SELECT COUNT(*)::int
                   FROM (
                       SELECT email
                       FROM login_attempts
                       WHERE success = false
                         AND "createdAt" >= NOW() - INTERVAL '15 minutes'
                       GROUP BY email
                       HAVING COUNT(*) >= 5
                   ) AS locked_accounts) AS locked_now
        `).catch(() => [{ failed_24h: 0, locked_now: 0 }] as any);

        const status = dbLatencyMs < 100 ? 'healthy' : dbLatencyMs < 500 ? 'degraded' : 'unhealthy';

        res.json({
            success: true,
            data: {
                status,
                checks: {
                    database: {
                        status: dbLatencyMs < 500 ? 'ok' : 'slow',
                        latencyMs: dbLatencyMs},
                    process: {
                        uptimeSec: Math.round(uptimeSec),
                        memoryUsedMb: Math.round(memUsage.rss / 1024 / 1024),
                        memoryHeapMb: Math.round(memUsage.heapUsed / 1024 / 1024)},
                    security: {
                        failedLogins24h: Number(security?.failed_24h ?? 0),
                        accountsLockedNow: Number(security?.locked_now ?? 0)}},
                rowCounts: {
                    companies: Number(counts.companies),
                    users: Number(counts.users),
                    workOrders: Number(counts.work_orders),
                    embeddings: Number(counts.embeddings),
                    aiLogs24h: Number(counts.ai_logs_24h)},
                generatedAt: new Date().toISOString()}});
    } catch (error) {
        logger.error('Failed to load system health', { error });
        res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to load system health' } });
    }
});


export default router;
