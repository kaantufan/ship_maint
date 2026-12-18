import { Router, Request, Response, NextFunction } from 'express';
import { query, param, body, validationResult } from 'express-validator';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { prisma } from '../config/database';
import { ACTOR_ACTIVITY_WHERE } from '../config/activityEventRegistry';
import logger from '../config/logger';
import { requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import os from 'os';

const router = Router();

// Note: authenticateAdmin is applied at the mount point in routes/index.ts

// Strict rate limiting for god endpoints — 30 requests per 15 minutes per IP
const godRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === 'production' ? 30 : 300,
    store: createRateLimitStore('god-dashboard'),
    message: { success: false, error: 'Too many god dashboard requests, slow down' },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false});
router.use(godRateLimiter);

// PLATFORM_ADMIN role enforcement — only PLATFORM_ADMIN can access god endpoints
const requirePlatformAdmin = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.adminUser || req.adminUser.role !== 'PLATFORM_ADMIN') {
        res.status(403).json({
            error: {
                code: 'FORBIDDEN',
                message: 'God mode requires PLATFORM_ADMIN role',
            },
        });
        return;
    }
    next();
};
router.use(requirePlatformAdmin);

// Same invariant as adminTenantUserService: a tenant keeps one active approved ADMIN.
// shortcut: counted outside a row lock, so two concurrent demotions can race; move to adminTenantUserService if god edits grow.
async function wouldRemoveLastActiveAdmin(user: { companyId: string; role: string; status: string; isActive: boolean }, change: { role?: string; isActive?: boolean }): Promise<boolean> {
    // Only an approved active ADMIN is part of the counted set.
    if (user.role !== 'ADMIN' || user.status !== 'APPROVED' || !user.isActive) return false;
    if (change.isActive !== false && (change.role === undefined || change.role === 'ADMIN')) return false;
    const activeAdmins = await prisma.user.count({
        where: { companyId: user.companyId, role: 'ADMIN', status: 'APPROVED', isActive: true, deletedAt: null },
    });
    return activeAdmins <= 1;
}

const lastAdminBody = { success: false, error: { code: 'LAST_ACTIVE_ADMIN_REQUIRED', message: 'A tenant must keep at least one active administrator.' } };

// ============================================
// GOD AUDIT TRAIL
// ============================================
//
// Read-only god views: the audit row is written (awaited) BEFORE the response
// is sent. A failed write is logged at error level with the action and admin
// id so the gap is visible in monitoring, and the read still succeeds — read
// semantics are unchanged and an audit-store outage does not lock platform
// operators out of incident tooling.
//
// Mutations (UPDATE_USER, DEACTIVATE_USER) do not use this helper: their
// audit row is written in the SAME database transaction as the change, so a
// privileged change can never commit without its audit record (the request
// fails with 500 and nothing is changed).
type GodAuditEntry = {
    action: string;
    description: string;
    targetCompanyId?: string | null;
};

function godAuditData(req: Request, entry: GodAuditEntry) {
    return {
        adminUserId: req.adminUser!.id,
        action: entry.action,
        description: entry.description,
        ...(entry.targetCompanyId ? { targetCompanyId: entry.targetCompanyId } : {}),
        ipAddress: req.ip || 'unknown',
    };
}

async function recordGodViewAudit(req: Request, entry: GodAuditEntry): Promise<boolean> {
    try {
        await prisma.godAuditLog.create({ data: godAuditData(req, entry) });
        return true;
    } catch (error) {
        logger.error('God audit log write failed', {
            action: entry.action,
            adminUserId: req.adminUser?.id,
            targetCompanyId: entry.targetCompanyId ?? undefined,
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    }
}

// ============================================
// GOD DASHBOARD — Platform-level monitoring
// ============================================

// GET /api/admin/god/dashboard — Aggregated stats across all tenants
router.get('/dashboard', async (req: Request, res: Response) => {
    try {
        const now = new Date();
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const last7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

        const [
            totalErrors24h,
            criticalErrors24h,
            errorsByType,
            errorsByCompany,
            activeSessionCount,
            recentGodActivity
        ] = await Promise.all([
            prisma.errorTrackingLog.count({
                where: { createdAt: { gte: last24h } }
            }),
            prisma.errorTrackingLog.count({
                where: { createdAt: { gte: last24h }, severity: { in: ['error', 'critical'] } }
            }),
            prisma.errorTrackingLog.groupBy({
                by: ['type'],
                _count: true,
                where: { createdAt: { gte: last7d } },
                orderBy: { _count: { type: 'desc' } },
                take: 10
            }),
            prisma.errorTrackingLog.groupBy({
                by: ['companyId'],
                _count: true,
                where: { createdAt: { gte: last7d }, companyId: { not: null } },
                orderBy: { _count: { companyId: 'desc' } },
                take: 10
            }),
            prisma.refreshToken.count({
                where: { revokedAt: null, expiresAt: { gt: now } }
            }),
            prisma.godAuditLog.findMany({
                take: 20,
                orderBy: { createdAt: 'desc' },
                select: {
                    id: true,
                    action: true,
                    description: true,
                    targetCompanyId: true,
                    createdAt: true
                }
            })
        ]);

        // Enrich company names for errorsByCompany
        const companyIds = errorsByCompany
            .map(e => e.companyId)
            .filter((id): id is string => id !== null);
        const companies = companyIds.length > 0
            ? await prisma.company.findMany({
                where: { id: { in: companyIds } },
                select: { id: true, name: true, subdomain: true }
            })
            : [];
        const companyMap = new Map(companies.map(c => [c.id, c]));

        // Audit: god dashboard access (awaited before responding)
        await recordGodViewAudit(req, {
            action: 'VIEW_DASHBOARD',
            description: `Accessed god dashboard`,
        });

        res.json({
            success: true,
            data: {
                totalErrors24h,
                criticalErrors24h,
                errorsByType: errorsByType.map(e => ({ type: e.type, count: e._count })),
                errorsByCompany: errorsByCompany.map(e => ({
                    companyId: e.companyId,
                    companyName: companyMap.get(e.companyId!)?.name || 'Unknown',
                    subdomain: companyMap.get(e.companyId!)?.subdomain || 'unknown',
                    count: e._count
                })),
                activeSessionCount,
                recentGodActivity
            }
        });
    } catch (error) {
        logger.error('God dashboard error', { error });
        res.status(500).json({ success: false, error: 'Failed to load god dashboard' });
    }
});

// GET /api/admin/god/errors — ErrorTrackingLog with filters + pagination
router.get('/errors',
    query('page').optional().isInt({ min: 1 }),
    query('pageSize').optional().isInt({ min: 1, max: 100 }),
    query('companyId').optional().isUUID(),
    query('type').optional().isString(),
    query('severity').optional().isIn(['info', 'warning', 'error', 'critical']),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));
            const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize as string) || 50));
            const where: any = {};

            if (req.query.companyId) where.companyId = req.query.companyId;
            if (req.query.type) where.type = req.query.type;
            if (req.query.severity) where.severity = req.query.severity;
            if (req.query.from) where.createdAt = { ...where.createdAt, gte: new Date(req.query.from as string) };
            if (req.query.to) where.createdAt = { ...where.createdAt, lte: new Date(req.query.to as string) };

            const [data, total] = await Promise.all([
                prisma.errorTrackingLog.findMany({
                    where,
                    select: {
                        id: true,
                        type: true,
                        severity: true,
                        message: true,
                        stackTrace: true,
                        endpoint: true,
                        method: true,
                        statusCode: true,
                        companyId: true,
                        userId: true,
                        ipAddress: true,
                        metadata: true,
                        createdAt: true},
                    orderBy: { createdAt: 'desc' },
                    skip: (page - 1) * pageSize,
                    take: pageSize
                }),
                prisma.errorTrackingLog.count({ where })
            ]);

            // Audit: error log access (awaited before responding)
            await recordGodViewAudit(req, {
                action: 'VIEW_ERRORS',
                description: `Queried error logs (page ${page}, filters: ${JSON.stringify({ companyId: req.query.companyId, type: req.query.type, severity: req.query.severity })})`,
            });

            res.json({
                success: true,
                data,
                total,
                page,
                pageSize,
                totalPages: Math.ceil(total / pageSize)
            });
        } catch (error) {
            logger.error('God errors list error', { error });
            res.status(500).json({ success: false, error: 'Failed to fetch errors' });
        }
    }
);

// GET /api/admin/god/company/:id/activity — Company activity overview
router.get('/company/:id/activity', async (req: Request, res: Response) => {
    try {
        const companyId = req.params.id;

        const company = await prisma.company.findUnique({
            where: { id: companyId },
            select: { id: true, name: true, subdomain: true, status: true }
        });

        if (!company) {
            res.status(404).json({ success: false, error: 'Company not found' });
            return;
        }

        const [recentActivity, recentErrors, loginAttempts] = await Promise.all([
            prisma.activityLog.findMany({
                // Failed sign-ins are listed beside this, from loginAttempt, and in the outcome-aware activity feed.
                where: { companyId, AND: [ACTOR_ACTIVITY_WHERE] },
                orderBy: { createdAt: 'desc' },
                take: 50,
                select: {
                    id: true,
                    action: true,
                    entityType: true,
                    description: true,
                    createdAt: true,
                    user: { select: { id: true, name: true, email: true } }
                }
            }),
            prisma.errorTrackingLog.findMany({
                where: { companyId },
                orderBy: { createdAt: 'desc' },
                take: 20
            }),
            prisma.loginAttempt.findMany({
                where: { companyId },
                orderBy: { createdAt: 'desc' },
                take: 20
            })
        ]);

        // Log god's viewing activity
        await prisma.godAuditLog.create({
            data: {
                adminUserId: req.adminUser!.id,
                action: 'VIEW_COMPANY',
                targetCompanyId: companyId,
                description: `Viewed activity for ${company.name}`,
                ipAddress: req.ip || 'unknown'
            }
        });

        res.json({
            success: true,
            data: {
                company,
                recentActivity,
                recentErrors,
                loginAttempts
            }
        });
    } catch (error) {
        logger.error('God company activity error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch company activity' });
    }
});

// GET /api/admin/god/company/:id/users — Company users with stats
router.get('/company/:id/users', async (req: Request, res: Response) => {
    try {
        const companyId = req.params.id;

        const users = await prisma.user.findMany({
            where: { companyId, deletedAt: null },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                isActive: true,
                createdAt: true,
                rank: { select: { id: true, name: true, level: true } },
                _count: {
                    select: {
                        refreshTokens: { where: { revokedAt: null, expiresAt: { gt: new Date() } } },
                        activityLogs: true
                    }
                }
            },
            orderBy: { createdAt: 'asc' }
        });

        // Audit: user list access (awaited before responding)
        await recordGodViewAudit(req, {
            action: 'VIEW_COMPANY_USERS',
            targetCompanyId: companyId,
            description: `Viewed user list for company ${companyId}`,
        });

        res.json({
            success: true,
            data: users.map(u => ({
                ...u,
                activeSessions: u._count.refreshTokens,
                totalActivity: u._count.activityLogs,
                _count: undefined
            }))
        });
    } catch (error) {
        logger.error('God company users error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch company users' });
    }
});

// GET /api/admin/god/sessions — Active sessions across all tenants
router.get('/sessions', async (req: Request, res: Response) => {
    try {
        const activeSessions = await prisma.refreshToken.findMany({
            where: {
                revokedAt: null,
                expiresAt: { gt: new Date() }
            },
            select: {
                id: true,
                userId: true,
                companyId: true,
                createdAt: true,
                expiresAt: true,
                userAgent: true,
                ipAddress: true,
                user: { select: { id: true, name: true, email: true, role: true } },
                company: { select: { id: true, name: true, subdomain: true } }
            },
            orderBy: { createdAt: 'desc' },
            take: 200
        });

        // Audit: session list access (awaited before responding)
        await recordGodViewAudit(req, {
            action: 'VIEW_SESSIONS',
            description: `Viewed all active sessions (${activeSessions.length} returned)`,
        });

        res.json({ success: true, data: activeSessions });
    } catch (error) {
        logger.error('God sessions error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch sessions' });
    }
});

// POST /api/admin/god/users/:id/approve — Approve a PENDING user (god-level)
router.post('/users/:id/approve',
    param('id').isUUID(),
    requireAuditedAdminStepUp('GOD_USER_APPROVE'),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid user ID' });
                return;
            }

            const user = await prisma.user.findUnique({
                where: { id: req.params.id },
                select: { id: true, name: true, email: true, status: true, companyId: true }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            if (user.status === 'APPROVED') {
                res.json({ success: true, data: user, message: 'User already approved' });
                return;
            }

            const updated = await prisma.user.update({
                where: { id: req.params.id },
                data: { status: 'APPROVED' },
                select: { id: true, name: true, email: true, status: true, companyId: true }
            });

            // Audit log
            prisma.godAuditLog.create({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'APPROVE_USER',
                    description: `Approved user ${updated.name} (${updated.email})`,
                    targetCompanyId: updated.companyId,
                    ipAddress: req.ip || 'unknown'
                }
            }).catch((err) => logger.error('God audit log write failed', { error: err?.message }));

            logger.info('God approved user', { userId: updated.id, adminId: req.adminUser!.id });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('God approve user error', { error });
            res.status(500).json({ success: false, error: 'Failed to approve user' });
        }
    }
);

// =============================================
// GET /api/admin/god/system-health — System health metrics
// =============================================
router.get('/system-health', async (req: Request, res: Response) => {
    try {
        const now = new Date();
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);

        // Memory usage
        const memUsage = process.memoryUsage();
        const memory = {
            heapUsed: memUsage.heapUsed,
            heapTotal: memUsage.heapTotal,
            rss: memUsage.rss,
            external: memUsage.external};

        // CPU info
        const cpus = os.cpus();
        const cpuUsage = cpus.reduce((acc, cpu) => {
            const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
            const idle = cpu.times.idle;
            return acc + ((total - idle) / total) * 100;
        }, 0) / cpus.length;

        const cpu = {
            model: cpus[0]?.model ?? 'Unknown',
            count: cpus.length,
            usage: Math.round(cpuUsage * 10) / 10};

        // DB latency check
        const dbStart = Date.now();
        await prisma.$queryRaw`SELECT 1`;
        const dbLatency = Date.now() - dbStart;

        // API stats (from error tracking)
        const [totalErrors24h] = await Promise.all([
            prisma.errorTrackingLog.count({
                where: { createdAt: { gte: last24h } }
            }),
        ]);

        // Estimate total requests from activity logs
        const totalActions24h = await prisma.activityLog.count({
            where: { createdAt: { gte: last24h }, AND: [ACTOR_ACTIVITY_WHERE] }
        });
        const totalRequests24h = totalActions24h + totalErrors24h;

        const apiStats = {
            totalRequests24h,
            totalErrors24h,
            errorRate: totalRequests24h > 0
                ? Math.round((totalErrors24h / totalRequests24h) * 10000) / 100
                : 0};

        res.json({
            success: true,
            data: {
                memory,
                cpu,
                uptime: process.uptime(),
                dbLatency,
                apiStats}
        });
    } catch (error) {
        logger.error('God system-health error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch system health' });
    }
});

// GET /api/admin/god/personnel — All users across all tenants with pagination + filters
router.get('/personnel',
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('search').optional().isString(),
    query('companyId').optional().isUUID(),
    query('status').optional().isIn(['PENDING', 'APPROVED', 'REJECTED']),
    query('role').optional().isIn(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 15));
            const where: any = { deletedAt: null };

            if (req.query.companyId) where.companyId = req.query.companyId;
            if (req.query.status) where.status = req.query.status;
            if (req.query.role) where.role = req.query.role;
            if (req.query.search) {
                const search = req.query.search as string;
                where.OR = [
                    { name: { contains: search, mode: 'insensitive' } },
                    { email: { contains: search, mode: 'insensitive' } }
                ];
            }

            const [users, total] = await Promise.all([
                prisma.user.findMany({
                    where,
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        role: true,
                        status: true,
                        isActive: true,
                        companyId: true,
                        createdAt: true,
                        rank: { select: { id: true, name: true, level: true } },
                        company: { select: { id: true, name: true } },
                        _count: { select: { activityLogs: true } }
                    },
                    orderBy: { createdAt: 'desc' },
                    skip: (page - 1) * limit,
                    take: limit
                }),
                prisma.user.count({ where })
            ]);

            const data = users.map(u => ({
                id: u.id,
                name: u.name,
                email: u.email,
                role: u.role,
                status: u.status,
                isActive: u.isActive,
                companyId: u.companyId,
                companyName: u.company?.name || 'Unknown',
                rankName: u.rank?.name || null,
                lastLoginAt: null,
                actionCount: u._count.activityLogs,
                createdAt: u.createdAt
            }));

            // Audit: personnel list access (awaited before responding)
            await recordGodViewAudit(req, {
                action: 'VIEW_PERSONNEL',
                description: `Viewed personnel list (page ${page})`,
            });

            res.json({
                success: true,
                data,
                pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
            });
        } catch (error) {
            logger.error('God personnel list error', { error });
            res.status(500).json({ success: false, error: 'Failed to fetch personnel' });
        }
    }
);

// GET /api/admin/god/users/activity-hours — Activity heatmap across all tenants
router.get('/users/activity-hours',
    query('companyId').optional().isUUID(),
    query('period').optional().isIn(['7d', '30d', '90d']),
    async (req: Request, res: Response) => {
        try {
            const periodDays = { '7d': 7, '30d': 30, '90d': 90 }[req.query.period as string] || 30;
            const since = new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000);

            const where: any = { createdAt: { gte: since } };
            where.AND = [ACTOR_ACTIVITY_WHERE];
            if (req.query.companyId) where.companyId = req.query.companyId;

            const activities = await prisma.activityLog.findMany({
                where,
                select: { createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 10000
            });

            // Build heatmap (day 0=Sun to 6=Sat, hour 0-23)
            const heatmap: { day: number; hour: number; count: number }[] = [];
            const grid: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
            const dailyCounts: Record<string, number> = {};

            for (const a of activities) {
                const d = new Date(a.createdAt);
                grid[d.getDay()][d.getHours()]++;
                const dateKey = d.toISOString().slice(0, 10);
                dailyCounts[dateKey] = (dailyCounts[dateKey] || 0) + 1;
            }

            for (let day = 0; day < 7; day++) {
                for (let hour = 0; hour < 24; hour++) {
                    if (grid[day][hour] > 0) {
                        heatmap.push({ day, hour, count: grid[day][hour] });
                    }
                }
            }

            // Find peak hours (top 3-hour window)
            const hourTotals = Array(24).fill(0);
            for (let d = 0; d < 7; d++) {
                for (let h = 0; h < 24; h++) {
                    hourTotals[h] += grid[d][h];
                }
            }
            let maxSum = 0, peakStart = 9;
            for (let h = 0; h < 22; h++) {
                const sum = hourTotals[h] + hourTotals[h + 1] + hourTotals[h + 2];
                if (sum > maxSum) { maxSum = sum; peakStart = h; }
            }

            const uniqueDays = Object.keys(dailyCounts).length || 1;

            res.json({
                success: true,
                data: {
                    heatmap,
                    peakHours: { start: peakStart, end: peakStart + 3 },
                    averageDailyActive: Math.round(activities.length / uniqueDays),
                    totalActions: activities.length
                }
            });
        } catch (error) {
            logger.error('God activity hours error', { error });
            res.status(500).json({ success: false, error: 'Failed to fetch activity hours' });
        }
    }
);

// =============================================
// GET /api/admin/god/facilities — All facilities across all tenants
// =============================================
router.get('/facilities',
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('search').optional().isString(),
    query('companyId').optional().isUUID(),
    query('status').optional().isIn(['active', 'inactive']),
    async (req: Request, res: Response) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
            return;
        }

        try {
            const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 15));
            const search = (req.query.search as string) || '';
            const companyId = req.query.companyId as string | undefined;
            const status = req.query.status as string | undefined;

            const where: any = {};

            if (search) {
                where.OR = [
                    { name: { contains: search, mode: 'insensitive' } },
                    { identifier: { contains: search, mode: 'insensitive' } },
                ];
            }

            if (companyId) {
                where.companyId = companyId;
            }

            if (status === 'active') {
                where.isActive = true;
                where.deletedAt = null;
            } else if (status === 'inactive') {
                where.OR = [
                    { isActive: false },
                    { deletedAt: { not: null } },
                ];
            }

            const [facilities, total] = await Promise.all([
                prisma.facility.findMany({
                    where,
                    select: {
                        id: true,
                        name: true,
                        identifier: true,
                        flag: true,
                        isActive: true,
                        deletedAt: true,
                        createdAt: true,
                        companyId: true,
                        company: { select: { id: true, name: true } },
                        facilityType: { select: { id: true, name: true } },
                        _count: {
                            select: {
                                assignments: true,
                                workOrders: true}
                        }
                    },
                    orderBy: { createdAt: 'desc' },
                    skip: (page - 1) * limit,
                    take: limit}),
                prisma.facility.count({ where }),
            ]);

            const data = facilities.map(f => ({
                id: f.id,
                name: f.name,
                identifier: f.identifier,
                flag: f.flag,
                isActive: f.isActive,
                companyId: f.companyId,
                companyName: f.company?.name ?? 'Unknown',
                facilityType: f.facilityType?.name ?? null,
                personnelCount: f._count.assignments,
                taskCount: f._count.workOrders,
                createdAt: f.createdAt}));

            res.json({
                success: true,
                data,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit)}});
        } catch (error) {
            logger.error('God facilities error', { error });
            res.status(500).json({ success: false, error: 'Failed to fetch facilities' });
        }
    }
);

// PUT /api/admin/god/users/:id — God-level user update (name, role, isActive)
router.put('/users/:id',
    param('id').isUUID(),
    requireAuditedAdminStepUp('GOD_USER_UPDATE'),
    body('name').optional().isString().isLength({ min: 2, max: 100 }),
    // Tenant SUPER_ADMIN is never assignable (tenantAccessService forbids it): such a row is hidden from and unmanageable by the tenant.
    body('role').optional().isIn(['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']),
    body('isActive').optional().isBoolean(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = await prisma.user.findUnique({
                where: { id: req.params.id, deletedAt: null },
                select: { id: true, name: true, email: true, role: true, status: true, isActive: true, companyId: true }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            const updateData: any = {};
            if (req.body.name !== undefined) updateData.name = req.body.name.trim();
            if (req.body.role !== undefined) updateData.role = req.body.role;
            if (req.body.isActive !== undefined) updateData.isActive = req.body.isActive;

            if (Object.keys(updateData).length === 0) {
                res.status(400).json({ success: false, error: 'No update fields provided' });
                return;
            }
            if (await wouldRemoveLastActiveAdmin(user, updateData)) {
                res.status(409).json(lastAdminBody);
                return;
            }

            // The audit row commits atomically with the change: if it cannot be
            // written the update is rolled back and the request fails.
            const updated = await prisma.$transaction(async (tx) => {
                const changed = await tx.user.update({
                    where: { id: req.params.id },
                    data: updateData,
                    select: {
                        id: true, name: true, email: true, role: true,
                        status: true, isActive: true, companyId: true,
                        company: { select: { id: true, name: true } },
                        rank: { select: { id: true, name: true } }
                    }
                });
                await tx.godAuditLog.create({
                    data: godAuditData(req, {
                        action: 'UPDATE_USER',
                        description: `Updated user ${changed.name} (${changed.email}): ${JSON.stringify(updateData)}`,
                        targetCompanyId: changed.companyId,
                    }),
                });
                return changed;
            });

            logger.info('God updated user', { userId: updated.id, adminId: req.adminUser!.id, changes: updateData });
            res.json({
                success: true,
                data: {
                    id: updated.id,
                    name: updated.name,
                    email: updated.email,
                    role: updated.role,
                    status: updated.status,
                    isActive: updated.isActive,
                    companyId: updated.companyId,
                    companyName: updated.company?.name || 'Unknown',
                    rankName: updated.rank?.name || null
                }
            });
        } catch (error) {
            logger.error('God update user error', { error });
            res.status(500).json({ success: false, error: 'Failed to update user' });
        }
    }
);

// PUT /api/admin/god/users/:id/deactivate — Soft deactivate user
router.put('/users/:id/deactivate',
    param('id').isUUID(),
    requireAuditedAdminStepUp('GOD_USER_DEACTIVATE'),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid user ID' });
                return;
            }

            const user = await prisma.user.findUnique({
                where: { id: req.params.id, deletedAt: null },
                select: { id: true, name: true, email: true, role: true, status: true, isActive: true, companyId: true }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            if (!user.isActive) {
                res.json({ success: true, data: user, message: 'User already deactivated' });
                return;
            }

            if (await wouldRemoveLastActiveAdmin(user, { isActive: false })) {
                res.status(409).json(lastAdminBody);
                return;
            }

            // Deactivate user, revoke all sessions and write the audit row in one
            // transaction: an unaudited deactivation can never commit.
            const [updated] = await prisma.$transaction([
                prisma.user.update({
                    where: { id: req.params.id },
                    data: { isActive: false },
                    select: { id: true, name: true, email: true, isActive: true, companyId: true }
                }),
                prisma.refreshToken.updateMany({
                    where: { userId: req.params.id, revokedAt: null },
                    data: { revokedAt: new Date() }
                }),
                prisma.godAuditLog.create({
                    data: godAuditData(req, {
                        action: 'DEACTIVATE_USER',
                        description: `Deactivated user ${user.name} (${user.email})`,
                        targetCompanyId: user.companyId,
                    }),
                }),
            ]);

            logger.info('God deactivated user', { userId: updated.id, adminId: req.adminUser!.id });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('God deactivate user error', { error });
            res.status(500).json({ success: false, error: 'Failed to deactivate user' });
        }
    }
);

// GET /api/admin/god/activity-logs — Activity logs with company/facility filters
router.get('/activity-logs',
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('companyId').optional().isUUID(),
    query('facilityId').optional().isUUID(),
    query('action').optional().isString(),
    query('entityType').optional().isString(),
    query('startDate').optional().isISO8601(),
    query('endDate').optional().isISO8601(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const page = Math.max(1, parseInt(req.query.page as string) || 1);
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 25));
            // An operator reading the log sees failed sign-ins too, marked by their outcome (review Y-6).
            const where: any = {};

            if (req.query.companyId) where.companyId = req.query.companyId;
            if (req.query.action) where.action = req.query.action;
            if (req.query.entityType) where.entityType = { contains: req.query.entityType as string, mode: 'insensitive' };
            if (req.query.startDate) where.createdAt = { ...where.createdAt, gte: new Date(req.query.startDate as string) };
            if (req.query.endDate) where.createdAt = { ...where.createdAt, lte: new Date(req.query.endDate as string) };

            // If facilityId is provided, find activity logs that reference this facility
            if (req.query.facilityId) {
                where.OR = [
                    { entityId: req.query.facilityId, entityType: { contains: 'Facility', mode: 'insensitive' } },
                    { metadata: { path: ['facilityId'], equals: req.query.facilityId } },
                ];
            }

            const [logs, total] = await Promise.all([
                prisma.activityLog.findMany({
                    where,
                    select: {
                        id: true,
                        action: true,
                        entityType: true,
                        entityId: true,
                        description: true,
                        metadata: true,
                        outcome: true,
                        createdAt: true,
                        user: { select: { id: true, name: true, email: true } },
                        company: { select: { id: true, name: true } }
                    },
                    orderBy: { createdAt: 'desc' },
                    skip: (page - 1) * limit,
                    take: limit
                }),
                prisma.activityLog.count({ where })
            ]);

            res.json({
                success: true,
                data: logs.map(l => ({
                    id: l.id,
                    action: l.action,
                    entityType: l.entityType,
                    entityId: l.entityId,
                    description: l.description,
                    metadata: l.metadata,
                    outcome: l.outcome,
                    createdAt: l.createdAt,
                    userName: l.user?.name || 'System',
                    userEmail: l.user?.email || null,
                    companyId: l.company?.id || null,
                    companyName: l.company?.name || 'Unknown'
                })),
                pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
            });
        } catch (error) {
            logger.error('God activity logs error', { error });
            res.status(500).json({ success: false, error: 'Failed to fetch activity logs' });
        }
    }
);

export default router;
