import { Router, Request, Response } from 'express';
import { query, validationResult } from 'express-validator';
import rateLimit from 'express-rate-limit';
import { prisma } from '../config/database';
import logger from '../config/logger';

const router = Router();

// Note: authenticateAdmin is applied at the mount point in routes/index.ts

// Strict rate limiting for god endpoints — 30 requests per 15 minutes per IP
const godRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: { success: false, error: 'Too many god dashboard requests, slow down' },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
});
router.use(godRateLimiter);

// PLATFORM_ADMIN role enforcement — only PLATFORM_ADMIN can access god endpoints
const requirePlatformAdmin = (req: Request, res: Response, next: Function): void => {
    if (!req.adminUser || req.adminUser.role !== 'PLATFORM_ADMIN') {
        res.status(403).json({ success: false, error: 'God mode requires PLATFORM_ADMIN role' });
        return;
    }
    next();
};
router.use(requirePlatformAdmin);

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
            }).catch(() => {});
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

            const page = parseInt(req.query.page as string) || 1;
            const pageSize = parseInt(req.query.pageSize as string) || 50;
            const where: any = {};

            if (req.query.companyId) where.companyId = req.query.companyId;
            if (req.query.type) where.type = req.query.type;
            if (req.query.severity) where.severity = req.query.severity;
            if (req.query.from) where.createdAt = { ...where.createdAt, gte: new Date(req.query.from as string) };
            if (req.query.to) where.createdAt = { ...where.createdAt, lte: new Date(req.query.to as string) };

            const [data, total] = await Promise.all([
                prisma.errorTrackingLog.findMany({
                    where,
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
                }).catch(() => {});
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
            }).catch(() => {});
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
            }).catch(() => {});
        });

        res.json({ success: true, data: activeSessions });
    } catch (error) {
        logger.error('God sessions error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch sessions' });
    }
});

export default router;
