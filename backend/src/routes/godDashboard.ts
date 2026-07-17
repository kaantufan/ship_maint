import { Router, Request, Response, NextFunction } from 'express';
import { query, param, body, validationResult } from 'express-validator';
import rateLimit from 'express-rate-limit';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../config/logger';
import os from 'os';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { HttpError } from '../utils/errors';
import {
    buildUserAuthorizationVersion,
    nextAuthorizationUpdatedAt,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { runUserAuthorizationMutation } from '../services/authorizationBarrierService';
import { writeAdminAudit } from '../services/adminAuditService';
import { requireFreshAdminStepUp } from '../middleware';
import { DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS } from '../middleware/adminAuthorization';

const router = Router();

// Note: authenticateAdmin is applied at the mount point in routes/index.ts

// Strict rate limiting for god endpoints — 30 requests per 15 minutes per IP
const godRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === 'production' ? 30 : 300,
    message: { success: false, error: 'Too many god dashboard requests, slow down' },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false});
router.use(godRateLimiter);

// PLATFORM_ADMIN role enforcement — only PLATFORM_ADMIN can access god endpoints
const requirePlatformAdmin = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.adminUser || req.adminUser.role !== 'PLATFORM_ADMIN') {
        res.status(403).json({ success: false, error: 'God mode requires PLATFORM_ADMIN role' });
        return;
    }
    next();
};
router.use(requirePlatformAdmin);

const PLATFORM_ACTOR_SELECT = {
    id: true,
    role: true,
    isActive: true,
    securityVersion: true,
    updatedAt: true,
} as const;

const PLATFORM_USER_RESPONSE_SELECT = {
    id: true,
    name: true,
    email: true,
    role: true,
    status: true,
    isActive: true,
    companyId: true,
    updatedAt: true,
    company: { select: { id: true, name: true } },
    rank: { select: { id: true, name: true } },
} as const;

async function readPlatformAuthorizationVersion(db: any, companyId: string, userId: string): Promise<string> {
    const state = await db.user.findFirst({
        where: { id: userId, companyId },
        select: USER_AUTHORIZATION_STATE_SELECT,
    });
    if (!state || state.companyId !== companyId) {
        throw new Error('Company-bound authorization state no longer exists');
    }
    return buildUserAuthorizationVersion(state);
}

async function lockAndRevalidatePlatformActor(tx: any, req: Request): Promise<void> {
    const actorId = req.adminUser!.id;
    const sessionId = req.adminSessionId;
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "admin_users" WHERE "id" = ${actorId} FOR UPDATE
    `);
    const actor = await tx.adminUser.findUnique({
        where: { id: actorId },
        select: PLATFORM_ACTOR_SELECT,
    });
    if (!actor || !actor.isActive || actor.role !== 'PLATFORM_ADMIN') {
        throw new HttpError(403, 'PLATFORM_ACTOR_FORBIDDEN', 'Platform administrator authorization changed');
    }
    if (!sessionId) {
        throw new HttpError(403, 'PLATFORM_ACTOR_SESSION_INVALID', 'Platform administrator session changed');
    }
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "admin_sessions"
        WHERE "id" = ${sessionId} AND "adminUserId" = ${actorId}
        FOR UPDATE
    `);
    const session = await tx.adminSession.findFirst({
        where: { id: sessionId, adminUserId: actorId },
        select: {
            authLevel: true,
            stepUpAt: true,
            idleExpiresAt: true,
            absoluteExpiresAt: true,
            revokedAt: true,
        },
    });
    const now = Date.now();
    if (
        !session
        || session.revokedAt !== null
        || session.authLevel !== 'PASSWORD_WEBAUTHN'
        || !(session.stepUpAt instanceof Date)
        || Number.isNaN(session.stepUpAt.getTime())
        || now - session.stepUpAt.getTime() > DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS
        || session.idleExpiresAt.getTime() <= now
        || session.absoluteExpiresAt.getTime() <= now
    ) {
        throw new HttpError(403, 'PLATFORM_ACTOR_SESSION_INVALID', 'Platform administrator session changed');
    }
}

async function lockPlatformTarget(tx: any, companyId: string, userId: string): Promise<any> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "users"
        WHERE "companyId" = ${companyId} AND "id" = ${userId}
        FOR UPDATE
    `);
    return tx.user.findFirst({
        where: { id: userId, companyId, deletedAt: null },
        select: {
            id: true,
            companyId: true,
            name: true,
            email: true,
            role: true,
            status: true,
            isActive: true,
            updatedAt: true,
        },
    });
}

async function preserveTenantAdministrator(tx: any, target: any, nextRole: string, nextActive: boolean): Promise<void> {
    if (!['ADMIN', 'SUPER_ADMIN'].includes(target.role)) return;
    if (['ADMIN', 'SUPER_ADMIN'].includes(nextRole) && nextActive) return;
    const remaining = await tx.user.count({
        where: {
            companyId: target.companyId,
            id: { not: target.id },
            role: { in: ['ADMIN', 'SUPER_ADMIN'] },
            status: 'APPROVED',
            isActive: true,
            deletedAt: null,
        },
    });
    if (remaining < 1) {
        throw new HttpError(409, 'LAST_TENANT_ADMIN_REQUIRED', 'The tenant must retain an active administrator');
    }
}

async function revokePlatformTargetSessions(tx: any, companyId: string, userId: string, now: Date): Promise<void> {
    await tx.refreshToken.updateMany({
        where: { userId, companyId, revokedAt: null },
        data: { revokedAt: now },
    });
    await tx.deviceSession.updateMany({
        where: { userId, companyId, isActive: true },
        data: { isActive: false },
    });
}

function platformAdminAuditInput(req: Request, target: any) {
    return {
        actor: { id: req.adminUser!.id, role: req.adminUser!.role as any },
        action: 'ADMIN_USER_UPDATE' as const,
        request: { method: req.method, ipAddress: req.ip },
        target: { companyId: target.companyId, userId: target.id },
        result: { status: 'committed' },
    };
}

async function writeGodUserAudit(
    tx: any,
    req: Request,
    action: string,
    target: any,
    after: Record<string, unknown>,
): Promise<void> {
    await tx.godAuditLog.create({
        data: {
            adminUserId: req.adminUser!.id,
            action,
            description: action,
            targetCompanyId: target.companyId,
            targetUserId: target.id,
            metadata: { changedFields: Object.keys(after).sort() },
            ipAddress: req.ip || 'unknown',
        },
    });
}

function platformMutationOptions(companyId: string) {
    return {
        readCurrentVersion: (db: any, userId: string) =>
            readPlatformAuthorizationVersion(db, companyId, userId),
    };
}

function bestEffortPlatformFanout(companyId: string, userId: string, reason: string): void {
    try {
        invalidateUserCache(userId);
        disconnectPersonnelSockets(companyId, [userId], reason);
    } catch (error) {
        logger.warn('Platform authorization fan-out failed after durable barrier', { companyId, userId, reason, error });
    }
}

function sendPlatformMutationError(res: Response, error: unknown, fallback: string): void {
    if (error instanceof HttpError) {
        res.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
        return;
    }
    res.status(500).json({ error: { code: 'PLATFORM_USER_MUTATION_FAILED', message: fallback } });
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

        // Audit: log god dashboard access (non-blocking)
        setImmediate(() => {
            prisma.godAuditLog.create({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'VIEW_DASHBOARD',
                    description: `Accessed god dashboard`,
                    ipAddress: req.ip || 'unknown'
                }
            }).catch((err) => logger.error('God audit log write failed', { error: err?.message }));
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

            // Audit: log error log access
            setImmediate(() => {
                prisma.godAuditLog.create({
                    data: {
                        adminUserId: req.adminUser!.id,
                        action: 'VIEW_ERRORS',
                        description: `Queried error logs (page ${page}, filters: ${JSON.stringify({ companyId: req.query.companyId, type: req.query.type, severity: req.query.severity })})`,
                        ipAddress: req.ip || 'unknown'
                    }
                }).catch((err) => logger.error('God audit log write failed', { error: err?.message }));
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
                where: { companyId },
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

        // Audit: log user list access
        setImmediate(() => {
            prisma.godAuditLog.create({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'VIEW_COMPANY_USERS',
                    targetCompanyId: companyId,
                    description: `Viewed user list for company ${companyId}`,
                    ipAddress: req.ip || 'unknown'
                }
            }).catch((err) => logger.error('God audit log write failed', { error: err?.message }));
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

        // Audit: log session list access
        setImmediate(() => {
            prisma.godAuditLog.create({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'VIEW_SESSIONS',
                    description: `Viewed all active sessions (${activeSessions.length} returned)`,
                    ipAddress: req.ip || 'unknown'
                }
            }).catch((err) => logger.error('God audit log write failed', { error: err?.message }));
        });

        res.json({ success: true, data: activeSessions });
    } catch (error) {
        logger.error('God sessions error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch sessions' });
    }
});

// POST /api/admin/god/users/:id/approve — Approve a PENDING user (god-level)
router.post('/users/:id/approve',
    requireFreshAdminStepUp(),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid user ID' });
                return;
            }

            const user = await prisma.user.findFirst({
                where: { id: req.params.id, deletedAt: null },
                select: { id: true, name: true, email: true, status: true, companyId: true, updatedAt: true }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            if (user.status === 'APPROVED') {
                res.json({ success: true, data: user, message: 'User already approved' });
                return;
            }

            const now = new Date();
            const updated = await runUserAuthorizationMutation(
                prisma as any,
                user.companyId,
                user.id,
                async (tx, beginBarrier) => {
                    await lockAndRevalidatePlatformActor(tx, req);
                    const locked = await lockPlatformTarget(tx, user.companyId, user.id);
                    if (!locked) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
                    if (locked.status === 'APPROVED') return { changed: false, value: locked };

                    await beginBarrier();
                    const updatedAt = nextAuthorizationUpdatedAt(locked.updatedAt, now);
                    const changed = await tx.user.updateMany({
                        where: { id: locked.id, companyId: locked.companyId, updatedAt: locked.updatedAt },
                        data: { status: 'APPROVED', updatedAt },
                    });
                    if (changed.count !== 1) throw new HttpError(409, 'USER_CHANGED', 'User changed; retry');
                    await revokePlatformTargetSessions(tx, locked.companyId, locked.id, now);
                    await writeAdminAudit(platformAdminAuditInput(req, locked), tx);
                    await writeGodUserAudit(tx, req, 'APPROVE_USER', locked, { status: 'APPROVED' });
                    return {
                        changed: true,
                        value: { ...locked, status: 'APPROVED', updatedAt },
                    };
                },
                platformMutationOptions(user.companyId),
            );

            bestEffortPlatformFanout(user.companyId, user.id, 'god-user-approved');
            logger.info('God approved user', { userId: updated.id, adminId: req.adminUser!.id });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('God approve user error', { error });
            sendPlatformMutationError(res, error, 'Failed to approve user');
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
            where: { createdAt: { gte: last24h } }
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

            // Audit
            setImmediate(() => {
                prisma.godAuditLog.create({
                    data: {
                        adminUserId: req.adminUser!.id,
                        action: 'VIEW_PERSONNEL',
                        description: `Viewed personnel list (page ${page})`,
                        ipAddress: req.ip || 'unknown'
                    }
                }).catch((err) => logger.error('God audit log write failed', { error: err?.message }));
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
    requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('name').optional().isString().isLength({ min: 2, max: 100 }),
    body('role').optional().isIn(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']),
    body('isActive').optional().isBoolean(),
    async (req: Request, res: Response) => {
        try {
            if (!validationResult(req).isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed' });
                return;
            }

            const user = await prisma.user.findFirst({
                where: { id: req.params.id, deletedAt: null },
                select: PLATFORM_USER_RESPONSE_SELECT,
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

            const nextRole = updateData.role ?? user.role;
            const nextActive = updateData.isActive ?? user.isActive;
            const nextName = updateData.name ?? user.name;
            const authorizationChanged = nextRole !== user.role || nextActive !== user.isActive;
            const nameChanged = nextName !== user.name;

            let updated: any = user;
            if (authorizationChanged) {
                const now = new Date();
                updated = await runUserAuthorizationMutation(
                    prisma as any,
                    user.companyId,
                    user.id,
                    async (tx, beginBarrier) => {
                        await lockAndRevalidatePlatformActor(tx, req);
                        const locked = await lockPlatformTarget(tx, user.companyId, user.id);
                        if (!locked) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
                        const lockedRole = updateData.role ?? locked.role;
                        const lockedActive = updateData.isActive ?? locked.isActive;
                        const lockedName = updateData.name ?? locked.name;
                        const lockedAuthorizationChanged = lockedRole !== locked.role || lockedActive !== locked.isActive;
                        const lockedNameChanged = lockedName !== locked.name;
                        if (!lockedAuthorizationChanged && !lockedNameChanged) {
                            return { changed: false, value: locked };
                        }
                        if (!lockedAuthorizationChanged) {
                            throw new HttpError(409, 'USER_CHANGED', 'Authorization state changed; retry');
                        }
                        await preserveTenantAdministrator(tx, locked, lockedRole, lockedActive);
                        await beginBarrier();
                        const updatedAt = nextAuthorizationUpdatedAt(locked.updatedAt, now);
                        const changed = await tx.user.updateMany({
                            where: { id: locked.id, companyId: locked.companyId, updatedAt: locked.updatedAt },
                            data: { name: lockedName, role: lockedRole, isActive: lockedActive, updatedAt },
                        });
                        if (changed.count !== 1) throw new HttpError(409, 'USER_CHANGED', 'User changed; retry');
                        await revokePlatformTargetSessions(tx, locked.companyId, locked.id, now);
                        await writeAdminAudit(platformAdminAuditInput(req, locked), tx);
                        await writeGodUserAudit(tx, req, 'UPDATE_USER', locked,
                            { name: lockedName, role: lockedRole, isActive: lockedActive });
                        const value = await tx.user.findFirst({
                            where: { id: locked.id, companyId: locked.companyId, deletedAt: null },
                            select: PLATFORM_USER_RESPONSE_SELECT,
                        });
                        if (!value) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
                        return { changed: true, value };
                    },
                    platformMutationOptions(user.companyId),
                );
                bestEffortPlatformFanout(user.companyId, user.id, 'god-user-authorization-updated');
            } else if (nameChanged) {
                updated = await prisma.$transaction(async (tx) => {
                    await lockAndRevalidatePlatformActor(tx, req);
                    const locked = await lockPlatformTarget(tx, user.companyId, user.id);
                    if (!locked) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
                    const changed = await tx.user.updateMany({
                        where: { id: locked.id, companyId: locked.companyId, updatedAt: locked.updatedAt },
                        data: { name: nextName, updatedAt: locked.updatedAt },
                    });
                    if (changed.count !== 1) throw new HttpError(409, 'USER_CHANGED', 'User changed; retry');
                    await writeAdminAudit(platformAdminAuditInput(req, locked), tx);
                    await writeGodUserAudit(tx, req, 'UPDATE_USER', locked, { name: nextName });
                    const value = await tx.user.findFirst({
                        where: { id: locked.id, companyId: locked.companyId, deletedAt: null },
                        select: PLATFORM_USER_RESPONSE_SELECT,
                    });
                    if (!value) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
                    return value;
                });
            }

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
            sendPlatformMutationError(res, error, 'Failed to update user');
        }
    }
);

// PUT /api/admin/god/users/:id/deactivate — Soft deactivate user
router.put('/users/:id/deactivate',
    requireFreshAdminStepUp(),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid user ID' });
                return;
            }

            const user = await prisma.user.findFirst({
                where: { id: req.params.id, deletedAt: null },
                select: { id: true, name: true, email: true, role: true, status: true, isActive: true, companyId: true, updatedAt: true }
            });

            if (!user) {
                res.status(404).json({ success: false, error: 'User not found' });
                return;
            }

            if (!user.isActive) {
                res.json({ success: true, data: user, message: 'User already deactivated' });
                return;
            }

            const now = new Date();
            const updated = await runUserAuthorizationMutation(
                prisma as any,
                user.companyId,
                user.id,
                async (tx, beginBarrier) => {
                    await lockAndRevalidatePlatformActor(tx, req);
                    const locked = await lockPlatformTarget(tx, user.companyId, user.id);
                    if (!locked) throw new HttpError(404, 'USER_NOT_FOUND', 'User not found');
                    if (!locked.isActive) return { changed: false, value: locked };
                    await preserveTenantAdministrator(tx, locked, locked.role, false);
                    await beginBarrier();
                    const updatedAt = nextAuthorizationUpdatedAt(locked.updatedAt, now);
                    const changed = await tx.user.updateMany({
                        where: { id: locked.id, companyId: locked.companyId, updatedAt: locked.updatedAt },
                        data: { isActive: false, updatedAt },
                    });
                    if (changed.count !== 1) throw new HttpError(409, 'USER_CHANGED', 'User changed; retry');
                    await revokePlatformTargetSessions(tx, locked.companyId, locked.id, now);
                    await writeAdminAudit(platformAdminAuditInput(req, locked), tx);
                    await writeGodUserAudit(tx, req, 'DEACTIVATE_USER', locked, { isActive: false });
                    return { changed: true, value: { ...locked, isActive: false, updatedAt } };
                },
                platformMutationOptions(user.companyId),
            );

            bestEffortPlatformFanout(user.companyId, user.id, 'god-user-deactivated');
            logger.info('God deactivated user', { userId: updated.id, adminId: req.adminUser!.id });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('God deactivate user error', { error });
            sendPlatformMutationError(res, error, 'Failed to deactivate user');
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
