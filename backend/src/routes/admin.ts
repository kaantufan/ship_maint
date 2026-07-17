import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { body, param, validationResult } from 'express-validator';
import dns from 'dns';
import { promisify } from 'util';
import { prisma } from '../config/database';
import { config } from '../config';
import logger from '../config/logger';
import { requireAdminPermission, requireFreshAdminStepUp } from '../middleware';
import { userAccessTokenSignOptions } from '../config/userAccessTokenContract';
import {
    setImpersonationAuthCookie,
    userAuthCookieCanReachHost,
} from '../utils/userAuthCookies';
import { writeAdminAudit, type AdminAuditAction } from '../services/adminAuditService';

const resolveCname = promisify(dns.resolveCname);
const router = Router();

function persistAdminAudit(args: { data: {
    adminUserId: string;
    action: AdminAuditAction;
    targetCompanyId?: string | null;
    targetUserId?: string | null;
    description?: string;
    ipAddress?: string | null;
    metadata?: Record<string, unknown>;
} }): Promise<unknown> {
    return writeAdminAudit({
        actor: { id: args.data.adminUserId, ipAddress: args.data.ipAddress },
        action: args.data.action,
        target: {
            companyId: args.data.targetCompanyId,
            userId: args.data.targetUserId,
            metadata: args.data.metadata,
        },
        result: { status: 'committed' },
    });
}

function rejectInvalidRequest(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (errors.isEmpty()) return false;

    res.status(400).json({
        success: false,
        error: {
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed',
        },
    });
    return true;
}

function enforceValidRequest(req: Request, res: Response, next: NextFunction): void {
    if (!rejectInvalidRequest(req, res)) next();
}

function isAllowedLogoReference(value: unknown): boolean {
    if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;

    try {
        return new URL(value).protocol === 'https:';
    } catch {
        const segments = value.split('/');
        return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)
            && !segments.includes('..')
            && !value.includes('//');
    }
}

function buildImpersonationRedirectUrl(requestHostname: string | undefined): string {
    let appUrl: URL;
    try {
        appUrl = new URL(config.appUrl);
    } catch {
        throw new Error('APP_URL must be an absolute URL');
    }

    if (appUrl.username || appUrl.password) {
        throw new Error('APP_URL must not contain credentials');
    }
    if (config.nodeEnv === 'production' && appUrl.protocol !== 'https:') {
        throw new Error('APP_URL must use HTTPS in production');
    }
    if (config.nodeEnv === 'production' && appUrl.hostname.toLowerCase().startsWith('admin.')) {
        throw new Error('APP_URL must point to the tenant application host');
    }
    if (!userAuthCookieCanReachHost(requestHostname, appUrl.hostname)) {
        throw new Error('User auth cookie cannot reach the configured APP_URL host');
    }

    return new URL('/impersonation', appUrl).toString();
}

// Note: authenticateAdmin is applied at the mount point in routes/index.ts
// Do NOT add it here again to avoid double-execution

// ============================================
// DASHBOARD
// ============================================

router.get('/dashboard', requireAdminPermission('tenant.read'), async (req: Request, res: Response) => {
    try {
        // SECURITY: `recentTenants` exposes tenant subdomains (= the URL where
        // the tenant lives). PLATFORM_SUPPORT does not need that to do
        // read-only support, and a leaked support account would otherwise
        // map every customer's location. Only privileged admins see it.
        const requester = (req as any).adminUser;
        const isPrivileged =
            requester?.role === 'SUPER_ADMIN' || requester?.role === 'PLATFORM_ADMIN';

        const baseQueries = await Promise.all([
            prisma.company.count(),
            prisma.company.count({ where: { status: 'active' } }),
            prisma.company.count({ where: { status: 'suspended' } }),
            prisma.company.count({ where: { status: 'trial' } }),
            prisma.user.count(),
            prisma.user.count({ where: { isActive: true } }),
            prisma.company.groupBy({ by: ['plan'], _count: true }),
        ]);

        const [
            totalTenants,
            activeTenants,
            suspendedTenants,
            trialTenants,
            totalUsers,
            activeUsers,
            planDistribution,
        ] = baseQueries;

        const recentTenants = isPrivileged
            ? await prisma.company.findMany({
                  take: 10,
                  orderBy: { createdAt: 'desc' },
                  select: {
                      id: true,
                      name: true,
                      subdomain: true,
                      plan: true,
                      status: true,
                      createdAt: true}})
            : [];

        res.json({
            success: true,
            data: {
                totalTenants,
                activeTenants,
                suspendedTenants,
                trialTenants,
                totalUsers,
                activeUsers,
                planDistribution: planDistribution.map(p => ({ plan: p.plan, count: p._count })),
                recentTenants}});
    } catch (error) {
        logger.error('Admin dashboard error', { error });
        res.status(500).json({ success: false, error: 'Failed to load dashboard' });
    }
});

// ============================================
// TENANT MANAGEMENT
// ============================================

// List all tenants
router.get('/tenants', requireAdminPermission('tenant.read'), async (req: Request, res: Response) => {
    try {
        const page = Math.max(1, Math.min(parseInt(req.query.page as string) || 1, 10000));
        const pageSize = Math.max(1, Math.min(parseInt(req.query.pageSize as string) || 20, 100));
        const search = (req.query.search as string)?.substring(0, 200); // Limit search length
        const status = req.query.status as string;
        const plan = req.query.plan as string;

        const validStatuses = ['active', 'suspended', 'trial', 'cancelled'];
        // Keep the filter contract aligned with Company.plan and tenant provisioning.
        const validPlans = ['basic', 'pro', 'enterprise'];

        const where: any = {};
        if (search) {
            where.OR = [
                { name: { contains: search, mode: 'insensitive' } },
                { subdomain: { contains: search, mode: 'insensitive' } }
            ];
        }
        if (status && validStatuses.includes(status)) where.status = status;
        if (plan && validPlans.includes(plan)) where.plan = plan;

        const [tenants, total] = await Promise.all([
            prisma.company.findMany({
                where,
                skip: (page - 1) * pageSize,
                take: pageSize,
                orderBy: { createdAt: 'desc' },
                include: {
                    _count: {
                        select: {
                            users: true,
                            facilities: true,
                            workOrders: true
                        }
                    },
                    tenantDomains: {
                        select: { id: true, domain: true, type: true, verified: true, isPrimary: true }
                    }
                }
            }),
            prisma.company.count({ where })
        ]);

        res.json({
            success: true,
            data: tenants,
            total,
            page,
            pageSize,
            totalPages: Math.ceil(total / pageSize)
        });
    } catch (error) {
        logger.error('List tenants error', { error });
        res.status(500).json({ success: false, error: 'Failed to list tenants' });
    }
});

// Get tenant detail
router.get('/tenants/:id', requireAdminPermission('tenant.read'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
    if (rejectInvalidRequest(req, res)) return;
    try {
        const tenant = await prisma.company.findUnique({
            where: { id: req.params.id },
            include: {
                _count: {
                    select: {
                        users: true,
                        facilities: true,
                        workOrders: true,
                        inventoryItems: true,
                        documents: true
                    }
                },
                tenantDomains: true,
                users: {
                    select: { id: true, email: true, name: true, role: true, isActive: true, createdAt: true },
                    orderBy: { createdAt: 'desc' },
                    take: 10
                }
            }
        });

        if (!tenant) {
            res.status(404).json({ success: false, error: 'Tenant not found' });
            return;
        }

        res.json({ success: true, data: tenant });
    } catch (error) {
        logger.error('Get tenant error', { error });
        res.status(500).json({ success: false, error: 'Failed to get tenant' });
    }
});

// Create new tenant (Company provisioning)
router.post('/tenants', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    body('name').isString().isLength({ min: 2 }),
    body('subdomain').optional().isString().bail().custom((value) =>
        value === '' || (value.length >= 2 && value.length <= 50 && /^[a-z0-9-]+$/.test(value))
    ),
    body('plan').optional().isIn(['basic', 'pro', 'enterprise']),
    body('adminEmail').optional().isEmail(),
    body('adminName').optional().isString(),
    body('adminPassword').custom((value, { req }) => {
        const adminEmailSupplied = req.body.adminEmail !== undefined && req.body.adminEmail !== '';
        const passwordAbsent = value === undefined || value === '';
        if (!adminEmailSupplied && passwordAbsent) return true;
        if (typeof value !== 'string' || value.length < 12 || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/.test(value)) {
            throw new Error('Admin password must be 12+ chars with uppercase, lowercase, and a number');
        }
        return true;
    }),
    body('billingEmail').optional().isString().bail().trim().if((value) => value !== '').isEmail(),
    body('trialDays').optional().isInt({ min: 0, max: 3650 }),
    body('maxUsers').optional().isInt({ min: 1 }),
    body('maxFacilities').optional().isInt({ min: 1 }),
    async (req: Request, res: Response) => {
        if (!requireTenantManager(req, res)) return;
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
                return;
            }

            const { name, plan, adminEmail, adminName, adminPassword, billingEmail, trialDays, maxUsers, maxFacilities } = req.body;
            let { subdomain } = req.body;
            const requestedTrialDays = trialDays === undefined ? 0 : Number(trialDays);
            const trialEndsAt = requestedTrialDays > 0
                ? new Date(Date.now() + requestedTrialDays * 24 * 60 * 60 * 1000)
                : null;

            const RESERVED_SUBDOMAINS = ['admin', 'api', 'www', 'app', 'mail', 'smtp', 'ftp', 'ns1', 'ns2', 'cdn', 'static', 'assets'];

            // Auto-generate subdomain from name if missing — avoids needing a Cloudflare DNS
            // record per-test-tenant. Slug + 4-hex suffix until unique & non-reserved.
            if (!subdomain || typeof subdomain !== 'string' || subdomain.trim() === '') {
                const baseSlug = String(name)
                    .toLowerCase()
                    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '') // strip diacritics
                    .replace(/[^a-z0-9]+/g, '-')
                    .replace(/^-+|-+$/g, '')
                    .slice(0, 30) || 'tenant';
                let candidate = '';
                for (let attempt = 0; attempt < 8; attempt++) {
                    // SECURITY: use crypto.randomBytes instead of Math.random().
                    // Math.random is predictable (Mersenne Twister, not seeded
                    // securely) which lets an attacker pre-compute the next
                    // generated suffix and race the create call to claim it
                    // for a different tenant. randomBytes(3) → 6 hex chars.
                    const suffix = crypto.randomBytes(3).toString('hex');
                    candidate = `${baseSlug}-${suffix}`;
                    if (RESERVED_SUBDOMAINS.includes(candidate)) continue;
                    const taken = await prisma.company.findUnique({ where: { subdomain: candidate } });
                    if (!taken) break;
                    candidate = '';
                }
                if (!candidate) {
                    res.status(500).json({ success: false, error: 'Failed to auto-generate unique subdomain' });
                    return;
                }
                subdomain = candidate;
                logger.info('Tenant subdomain auto-generated', { name, subdomain });
            } else {
                // Explicit subdomain — validate availability and reserved list
                const existing = await prisma.company.findUnique({ where: { subdomain } });
                if (existing) {
                    res.status(409).json({ success: false, error: 'Subdomain already taken' });
                    return;
                }
                if (RESERVED_SUBDOMAINS.includes(subdomain)) {
                    res.status(400).json({ success: false, error: 'Subdomain is reserved' });
                    return;
                }
            }

            // Provision tenant in a transaction
            const result = await prisma.$transaction(async (tx) => {
                // 1. Create company
                const company = await tx.company.create({
                    data: {
                        name,
                        subdomain,
                        plan: plan || 'basic',
                        status: trialEndsAt ? 'trial' : 'active',
                        isActive: true,
                        billingEmail: billingEmail || null,
                        subscriptionStartDate: new Date(),
                        trialEndsAt,
                        maxUsers: maxUsers || (plan === 'enterprise' ? 999 : plan === 'pro' ? 50 : 10),
                        maxFacilities: maxFacilities || (plan === 'enterprise' ? 999 : plan === 'pro' ? 20 : 5)
                    }
                });

                // 2. Create default ranks
                await tx.rank.createMany({
                    data: [
                        { name: 'Chief Engineer', level: 1, canApprove: true, department: 'TECHNICAL', permissions: ['MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'MAINTENANCE_APPROVE', 'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE', 'INVENTORY_VIEW', 'INVENTORY_MANAGE', 'DOCUMENT_MANAGE'], companyId: company.id },
                        { name: '2nd Engineer', level: 2, canApprove: false, department: 'TECHNICAL', permissions: ['MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'WORK_ORDER_VIEW', 'WORK_ORDER_CREATE', 'INVENTORY_VIEW'], companyId: company.id },
                        { name: 'Technician', level: 3, canApprove: false, department: 'TECHNICAL', permissions: ['MAINTENANCE_VIEW', 'MAINTENANCE_CREATE', 'WORK_ORDER_VIEW', 'INVENTORY_VIEW'], companyId: company.id }
                    ]
                });

                // 3. Create default facility types
                await tx.facilityType.createMany({
                    data: [
                        { name: 'Vessel', description: 'Maritime vessels', companyId: company.id },
                        { name: 'Workshop', description: 'Maintenance workshop', companyId: company.id },
                        { name: 'Facility', description: 'Shore facility / factory', companyId: company.id }
                    ]
                });

                // 4. Create default maintenance types
                await tx.maintenanceType.createMany({
                    data: [
                        { name: 'Periodic Maintenance', description: 'Scheduled periodic maintenance', color: '#3B82F6', companyId: company.id },
                        { name: 'Corrective Maintenance', description: 'Maintenance due to failure', color: '#EF4444', companyId: company.id },
                        { name: 'Overhaul', description: 'Comprehensive overhaul', color: '#F59E0B', companyId: company.id },
                        { name: 'Emergency Repair', description: 'Emergency repair', color: '#DC2626', companyId: company.id }
                    ]
                });

                // 5. Create tenant admin user if email provided
                let tenantAdmin = null;
                if (adminEmail) {
                    const passwordHash = await bcrypt.hash(adminPassword, 12);
                    tenantAdmin = await tx.user.create({
                        data: {
                            email: adminEmail,
                            passwordHash,
                            name: adminName || 'Company Administrator',
                            role: 'ADMIN',
                            // god dashboard tarafından oluşturulan admin user — email verify
                            // flow'una sokmaya gerek yok, direkt aktif/onaylı.
                            status: 'APPROVED',
                            emailVerified: true,
                            companyId: company.id
                        }
                    });
                }

                return { company, tenantAdmin };
            });

            // Audit log
            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'TENANT_CREATE',
                    targetCompanyId: result.company.id,
                    description: `Created tenant: ${name} (${subdomain})`,
                    metadata: { plan, adminEmail },
                    ipAddress: req.ip || 'unknown'
                }
            });

            res.status(201).json({
                success: true,
                data: {
                    company: result.company,
                    tenantAdmin: result.tenantAdmin ? {
                        id: result.tenantAdmin.id,
                        email: result.tenantAdmin.email,
                        name: result.tenantAdmin.name
                    } : null
                }
            });
        } catch (error) {
            logger.error('Create tenant error', { error });
            res.status(500).json({ success: false, error: 'Failed to create tenant' });
        }
    }
);

// Update tenant
router.patch('/tenants/:id', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('name').optional().isString().trim().isLength({ min: 2, max: 200 }),
    body('plan').optional().isIn(['basic', 'pro', 'enterprise']),
    body('maxUsers').optional().isInt({ min: 1, max: 100000 }).toInt(),
    body('maxFacilities').optional().isInt({ min: 1, max: 10000 }).toInt(),
    body('status').optional().isIn(['active', 'suspended', 'trial', 'cancelled']),
    body('logoUrl').optional({ nullable: true }).custom(isAllowedLogoReference),
    body('billingEmail').optional({ nullable: true }).isString().bail().trim().if((value) => value !== '').isEmail(),
    body('subscriptionStartDate').optional({ nullable: true }).isISO8601({ strict: true, strictSeparator: true }).toDate(),
    body('subscriptionEndDate').optional({ nullable: true }).isISO8601({ strict: true, strictSeparator: true }).toDate(),
    body('trialEndsAt').optional({ nullable: true }).isISO8601({ strict: true, strictSeparator: true }).toDate(),
    body('features').optional().isObject({ strict: true }).custom((value) => JSON.stringify(value).length <= 65536),
    async (req: Request, res: Response) => {
        if (rejectInvalidRequest(req, res)) return;
        if (!requireTenantManager(req, res)) return;
        try {
            const allowed = ['name', 'plan', 'maxUsers', 'maxFacilities', 'status', 'logoUrl', 'billingEmail', 'subscriptionStartDate', 'subscriptionEndDate', 'trialEndsAt', 'features'];
            const data: any = {};
            for (const key of allowed) {
                if (req.body[key] !== undefined) data[key] = req.body[key];
            }

            const tenant = await prisma.company.update({
                where: { id: req.params.id },
                data
            });

            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'TENANT_UPDATE',
                    targetCompanyId: tenant.id,
                    description: `Updated tenant: ${tenant.name}`,
                    metadata: data,
                    ipAddress: req.ip || 'unknown'
                }
            });

            res.json({ success: true, data: tenant });
        } catch (error) {
            logger.error('Update tenant error', { error });
            res.status(500).json({ success: false, error: 'Failed to update tenant' });
        }
    }
);

// Suspend tenant
router.post('/tenants/:id/suspend', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('reason').optional().isString().trim().isLength({ max: 1000 }),
    async (req: Request, res: Response) => {
        if (rejectInvalidRequest(req, res)) return;
        if (!requireTenantManager(req, res)) return;
        try {
            const tenant = await prisma.company.update({
                where: { id: req.params.id },
                data: {
                    status: 'suspended',
                    isActive: false,
                    suspendedAt: new Date(),
                    suspendedReason: req.body.reason || 'Suspended by platform admin'
                }
            });

            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'TENANT_SUSPEND',
                    targetCompanyId: tenant.id,
                    description: `Suspended tenant: ${tenant.name}`,
                    metadata: { reason: req.body.reason },
                    ipAddress: req.ip || 'unknown'
                }
            });

            res.json({ success: true, data: tenant });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to suspend tenant' });
        }
    }
);

// Activate tenant
router.post('/tenants/:id/activate', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
    if (rejectInvalidRequest(req, res)) return;
    if (!requireTenantManager(req, res)) return;
    try {
        const tenant = await prisma.company.update({
            where: { id: req.params.id },
            data: {
                status: 'active',
                isActive: true,
                suspendedAt: null,
                suspendedReason: null
            }
        });

        await persistAdminAudit({
            data: {
                adminUserId: req.adminUser!.id,
                action: 'TENANT_ACTIVATE',
                targetCompanyId: tenant.id,
                description: `Activated tenant: ${tenant.name}`,
                ipAddress: req.ip || 'unknown'
            }
        });

        res.json({ success: true, data: tenant });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to activate tenant' });
    }
});

// Strict rate limiter for impersonation — 5 requests per 15 minutes
const impersonateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { success: false, error: 'Too many impersonation attempts, slow down' },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false});

// Enhanced Impersonate — can target any user in a tenant (God shadow mode)
// Requires PLATFORM_ADMIN role and password re-verification
router.post('/tenants/:id/impersonate', requireAdminPermission('tenant.impersonate'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('confirmPassword').exists().bail().isString().bail().isLength({ min: 8, max: 200 }),
    body('targetUserId').optional().isUUID(),
    enforceValidRequest,
    impersonateLimiter,
    async (req: Request, res: Response) => {
    if (rejectInvalidRequest(req, res)) return;
    try {
        // Only PLATFORM_ADMIN can impersonate
        if (!req.adminUser || req.adminUser.role !== 'PLATFORM_ADMIN') {
            res.status(403).json({ success: false, error: 'Impersonation requires PLATFORM_ADMIN role' });
            return;
        }

        // Re-authentication: admin must provide their password to confirm identity
        const { confirmPassword } = req.body;
        if (!confirmPassword) {
            res.status(400).json({ success: false, error: 'Password confirmation required for impersonation' });
            return;
        }

        const adminRecord = await prisma.adminUser.findUnique({
            where: { id: req.adminUser.id },
            select: { passwordHash: true }
        });
        if (!adminRecord) {
            res.status(401).json({ success: false, error: 'Admin user not found' });
            return;
        }

        const passwordValid = await bcrypt.compare(confirmPassword, adminRecord.passwordHash);
        if (!passwordValid) {
            // Log failed re-auth attempt
            await prisma.godAuditLog.create({
                data: {
                    adminUserId: req.adminUser.id,
                    action: 'IMPERSONATE_FAILED',
                    targetCompanyId: req.params.id,
                    description: `Failed impersonation re-authentication attempt`,
                    ipAddress: req.ip || 'unknown',
                    userAgent: req.headers['user-agent'] || undefined}
            });
            res.status(403).json({ success: false, error: 'Password verification failed' });
            return;
        }

        const company = await prisma.company.findUnique({
            where: { id: req.params.id }
        });

        if (!company) {
            res.status(404).json({ success: false, error: 'Tenant not found' });
            return;
        }

        const { targetUserId } = req.body;
        let targetUser;

        if (targetUserId) {
            // Impersonate a specific user
            targetUser = await prisma.user.findFirst({
                where: {
                    id: targetUserId,
                    companyId: company.id,
                    isActive: true
                },
                include: {
                    rank: { select: { id: true, name: true, level: true, canApprove: true } }
                }
            });
            if (!targetUser) {
                res.status(404).json({ success: false, error: 'Target user not found or inactive' });
                return;
            }
        } else {
            // Default: impersonate the company's first system admin
            targetUser = await prisma.user.findFirst({
                where: {
                    companyId: company.id,
                    role: 'ADMIN',
                    isActive: true
                },
                include: {
                    rank: { select: { id: true, name: true, level: true, canApprove: true } }
                }
            });
            if (!targetUser) {
                res.status(404).json({ success: false, error: 'No active admin found for this tenant' });
                return;
            }
        }

        // Validate the destination before minting or setting the shadow cookie.
        // A host/domain mismatch must fail closed without leaving a 15-minute
        // cookie stranded on the admin origin.
        const redirectUrl = buildImpersonationRedirectUrl(req.hostname);
        const token = jwt.sign(
            {
                userId: targetUser.id,
                email: targetUser.email,
                role: targetUser.role,
                companyId: targetUser.companyId,
                type: 'impersonation',
                godAdminId: req.adminUser!.id,
                isGodSession: true
            },
            config.jwtSecret,
            userAccessTokenSignOptions('15m')
        );

        // Log to GodAuditLog (NOT AdminAuditLog — invisible to tenants)
        await prisma.godAuditLog.create({
            data: {
                adminUserId: req.adminUser!.id,
                action: 'IMPERSONATE',
                targetCompanyId: company.id,
                targetUserId: targetUser.id,
                description: `Shadow session: impersonated ${targetUser.email} (${targetUser.role}) in ${company.name}`,
                ipAddress: req.ip || 'unknown',
                userAgent: req.headers['user-agent'] || undefined,
                metadata: {
                    impersonatedAs: targetUser.id,
                    targetRole: targetUser.role,
                    targetRank: targetUser.rank?.name || null
                }
            }
        });

        // A shadow session must never exist without its mandatory platform
        // audit record. Attach the cookie only after the audit write commits.
        setImpersonationAuthCookie(res, token, req.hostname);

        res.json({
            success: true,
            data: {
                redirectUrl,
                subdomain: company.subdomain,
                expiresIn: '15m'
            }
        });
    } catch (error) {
        logger.error('Impersonate error', { error });
        res.status(500).json({ success: false, error: 'Impersonation failed' });
    }
});

// ============================================
// DOMAIN MANAGEMENT
// ============================================

// Add custom domain to tenant
router.post('/tenants/:id/domains', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('domain').isString().bail().trim().toLowerCase().isLength({ min: 4, max: 253 }).isFQDN({
        require_tld: true,
        allow_underscores: false,
        allow_trailing_dot: false,
    }),
    async (req: Request, res: Response) => {
        if (rejectInvalidRequest(req, res)) return;
        if (process.env.ENABLE_CUSTOM_DOMAINS !== 'true') {
            res.status(404).json({ success: false, error: 'Not found' });
            return;
        }
        if (!requireTenantManager(req, res)) return;
        try {
            const { domain } = req.body;
            const companyId = req.params.id;

            // Check company exists
            const company = await prisma.company.findUnique({ where: { id: companyId } });
            if (!company) {
                res.status(404).json({ success: false, error: 'Tenant not found' });
                return;
            }

            // Check domain not already used
            const existing = await prisma.tenantDomain.findUnique({ where: { domain } });
            if (existing) {
                res.status(409).json({ success: false, error: 'Domain already registered' });
                return;
            }

            // Generate DNS challenge code
            const dnsChallenge = `verify-${Buffer.from(companyId).toString('base64').substring(0, 16)}`;

            const tenantDomain = await prisma.tenantDomain.create({
                data: {
                    domain,
                    type: 'custom',
                    isPrimary: false,
                    verified: false,
                    dnsChallenge,
                    companyId
                }
            });

            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'DOMAIN_ADD',
                    targetCompanyId: companyId,
                    description: `Added domain: ${domain}`,
                    ipAddress: req.ip || 'unknown'
                }
            });

            res.status(201).json({
                success: true,
                data: tenantDomain,
                instructions: {
                    message: 'Add a CNAME record pointing to your platform domain',
                    record: {
                        type: 'CNAME',
                        name: domain,
                        value: config.appDomain || 'your-platform.com'
                    }
                }
            });
        } catch (error) {
            logger.error('Add domain error', { error });
            res.status(500).json({ success: false, error: 'Failed to add domain' });
        }
    }
);

// Verify domain DNS
router.post('/tenants/:id/domains/:domainId/verify', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    param('domainId').isUUID(),
    async (req: Request, res: Response) => {
    if (rejectInvalidRequest(req, res)) return;
    if (process.env.ENABLE_CUSTOM_DOMAINS !== 'true') {
        res.status(404).json({ success: false, error: 'Not found' });
        return;
    }
    if (!requireTenantManager(req, res)) return;
    try {
        const tenantDomain = await prisma.tenantDomain.findUnique({
            where: { id: req.params.domainId },
            include: { company: true }
        });

        if (!tenantDomain || tenantDomain.companyId !== req.params.id) {
            res.status(404).json({ success: false, error: 'Domain not found' });
            return;
        }

        if (tenantDomain.verified) {
            res.json({ success: true, message: 'Domain already verified', data: tenantDomain });
            return;
        }

        // DNS lookup — check CNAME
        try {
            const records = await resolveCname(tenantDomain.domain);
            const appDomain = config.appDomain || '';

            const isValid = records.some(record => 
                record === appDomain || 
                record.endsWith(`.${appDomain}`) ||
                record === `edge.${appDomain}`
            );

            if (!isValid) {
                res.status(400).json({
                    success: false,
                    error: 'DNS verification failed',
                    details: {
                        found: records,
                        expected: `CNAME → ${appDomain}`
                    }
                });
                return;
            }
        } catch {
            res.status(400).json({
                success: false,
                error: 'DNS lookup failed. Make sure the CNAME record is properly configured.',
                details: { domain: tenantDomain.domain }
            });
            return;
        }

        // Mark as verified
        const updated = await prisma.tenantDomain.update({
            where: { id: tenantDomain.id },
            data: {
                verified: true,
                verifiedAt: new Date()
            }
        });

        await persistAdminAudit({
            data: {
                adminUserId: req.adminUser!.id,
                action: 'DOMAIN_VERIFY',
                targetCompanyId: tenantDomain.companyId,
                description: `Verified domain: ${tenantDomain.domain}`,
                ipAddress: req.ip || 'unknown'
            }
        });

        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error('Verify domain error', { error });
        res.status(500).json({ success: false, error: 'Domain verification failed' });
    }
});

// Delete domain
router.delete('/tenants/:id/domains/:domainId', requireAdminPermission('tenant.manage'), requireFreshAdminStepUp(),
    param('id').isUUID(),
    param('domainId').isUUID(),
    async (req: Request, res: Response) => {
    if (rejectInvalidRequest(req, res)) return;
    if (process.env.ENABLE_CUSTOM_DOMAINS !== 'true') {
        res.status(404).json({ success: false, error: 'Not found' });
        return;
    }
    if (!requireTenantManager(req, res)) return;
    try {
        const tenantDomain = await prisma.tenantDomain.findUnique({
            where: { id: req.params.domainId }
        });

        if (!tenantDomain || tenantDomain.companyId !== req.params.id) {
            res.status(404).json({ success: false, error: 'Domain not found' });
            return;
        }

        await prisma.tenantDomain.delete({ where: { id: tenantDomain.id } });

        await persistAdminAudit({
            data: {
                adminUserId: req.adminUser!.id,
                action: 'DOMAIN_DELETE',
                targetCompanyId: tenantDomain.companyId,
                description: `Deleted domain: ${tenantDomain.domain}`,
                ipAddress: req.ip || 'unknown'
            }
        });

        res.json({ success: true, message: 'Domain deleted' });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to delete domain' });
    }
});

// ============================================
// AUDIT LOG
// ============================================

router.get('/audit-logs', requireAdminPermission('activity.read'), async (req: Request, res: Response) => {
    try {
        const page = parseInt(req.query.page as string) || 1;
        const pageSize = parseInt(req.query.pageSize as string) || 50;
        const companyId = req.query.companyId as string;
        const action = req.query.action as string;

        const where: any = {};
        if (companyId) where.targetCompanyId = companyId;
        if (action) where.action = action;

        const [logs, total] = await Promise.all([
            prisma.adminAuditLog.findMany({
                where,
                skip: (page - 1) * pageSize,
                take: pageSize,
                orderBy: { createdAt: 'desc' },
                include: {
                    adminUser: { select: { id: true, name: true, email: true } }
                }
            }),
            prisma.adminAuditLog.count({ where })
        ]);

        res.json({
            success: true,
            data: logs,
            total,
            page,
            pageSize,
            totalPages: Math.ceil(total / pageSize)
        });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to get audit logs' });
    }
});

// ============================================
// INTERNAL (called by Caddy for on-demand TLS)
// ============================================

// This endpoint is NOT protected by admin auth — it's called internally by Caddy
// to validate if a domain should get a TLS certificate
export const checkDomainHandler = async (req: Request, res: Response) => {
    try {
        const domain = req.query.domain as string;
        if (!domain) {
            res.status(400).send('Missing domain');
            return;
        }

        // Check Company.customDomain
        const company = await prisma.company.findUnique({
            where: { customDomain: domain },
            select: { isActive: true }
        });

        if (company && company.isActive) {
            res.status(200).send('OK');
            return;
        }

        // Check TenantDomain table
        const tenantDomain = await prisma.tenantDomain.findUnique({
            where: { domain },
            include: { company: { select: { isActive: true } } }
        });

        if (tenantDomain && tenantDomain.verified && tenantDomain.company.isActive) {
            res.status(200).send('OK');
            return;
        }

        res.status(404).send('Domain not found');
    } catch {
        res.status(500).send('Error');
    }
};


// ============================================
// ADMIN USER MANAGEMENT (god user CRUD)
// SUPER_ADMIN only — except GET /users (any admin can list)
// ============================================

/**
 * Helper: enforce SUPER_ADMIN-only access on a route.
 */
function requireSuperAdmin(req: Request, res: Response): boolean {
    if (!req.adminUser) {
        res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Not authenticated' } });
        return false;
    }
    if (req.adminUser.role !== 'SUPER_ADMIN') {
        res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'SUPER_ADMIN role required' } });
        return false;
    }
    return true;
}

/** Tenant lifecycle mutations are unavailable to the read-only support tier. */
function requireTenantManager(req: Request, res: Response): boolean {
    if (!req.adminUser) {
        res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Not authenticated' } });
        return false;
    }
    if (req.adminUser.role !== 'SUPER_ADMIN' && req.adminUser.role !== 'PLATFORM_ADMIN') {
        res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'Platform admin role required' } });
        return false;
    }
    return true;
}


// GET /admin/me — return the authenticated admin's current DB record (fresh role + isActive)
router.get('/me', async (req: Request, res: Response) => {
    try {
        if (!req.adminUser) {
            res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Not authenticated' } });
            return;
        }
        const me = await prisma.adminUser.findUnique({
            where: { id: req.adminUser.id },
            select: { id: true, email: true, name: true, role: true, isActive: true, lastLoginAt: true, createdAt: true }});
        if (!me || !me.isActive) {
            res.status(401).json({ success: false, error: { code: 'INACTIVE', message: 'Admin user inactive or missing' } });
            return;
        }
        // Keep this response aligned with /auth/admin/me. The frontend uses
        // authLevel and sessionId to keep a recovery bootstrap session
        // restricted while it enrolls the first passkey.
        res.json({
            success: true,
            data: {
                user: me,
                authLevel: req.adminAuthLevel,
                sessionId: req.adminSessionId,
            },
        });
    } catch (error) {
        logger.error('Failed to fetch admin /me', { error });
        res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to load profile' } });
    }
});

// GET /admin/users — list god users.
// SECURITY: PLATFORM_SUPPORT (read-only support tier) used to see every
// SUPER_ADMIN / PLATFORM_ADMIN email + lastLoginAt → built-in phishing target
// list. We now scope by role:
//   - SUPER_ADMIN / PLATFORM_ADMIN: see the full list
//   - PLATFORM_SUPPORT (and anyone else): see only their own row
router.get('/users', requireAdminPermission('adminUser.read'), async (req: Request, res: Response) => {
    try {
        const requester = (req as any).adminUser;
        const isPrivileged =
            requester?.role === 'SUPER_ADMIN' || requester?.role === 'PLATFORM_ADMIN';

        const where = isPrivileged ? {} : { id: requester?.id };

        const users = await prisma.adminUser.findMany({
            where,
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                isActive: true,
                lastLoginAt: true,
                createdAt: true},
            orderBy: [
                { role: 'asc' },
                { createdAt: 'asc' },
            ]});
        res.json({ success: true, data: users });
    } catch (error) {
        logger.error('Failed to list admin users', { error });
        res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to list admin users' } });
    }
});

// POST /admin/users — create new god user (SUPER_ADMIN only)
router.post('/users', requireAdminPermission('adminUser.manage'), requireFreshAdminStepUp(),
    body('email').isEmail().normalizeEmail(),
    body('name').trim().isLength({ min: 2, max: 100 }),
    body('password').isLength({ min: 12 }).matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).withMessage('Password must be 12+ chars with uppercase, lowercase, and a number'),
    body('role').isIn(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT']),
    async (req: Request, res: Response) => {
        if (!requireSuperAdmin(req, res)) return;
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: errors.array() } });
                return;
            }
            const { email, name, password, role } = req.body;
            const existing = await prisma.adminUser.findUnique({ where: { email } });
            if (existing) {
                res.status(409).json({ success: false, error: { code: 'EMAIL_EXISTS', message: 'An admin user with this email already exists' } });
                return;
            }
            const passwordHash = await bcrypt.hash(password, 12);
            const created = await prisma.adminUser.create({
                data: { email, name, passwordHash, role },
                select: { id: true, email: true, name: true, role: true, isActive: true, createdAt: true }});
            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'ADMIN_USER_CREATE',
                    description: `Created admin user ${created.email} with role ${role}`,
                    ipAddress: req.ip || req.socket.remoteAddress || 'unknown'}});
            logger.info('Admin user created', { creatorId: req.adminUser!.id, newUserId: created.id, role });
            res.status(201).json({ success: true, data: created });
        } catch (error) {
            logger.error('Failed to create admin user', { error });
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to create admin user' } });
        }
    }
);

// PATCH /admin/users/:id — update role / isActive / name (SUPER_ADMIN only)
router.patch('/users/:id',
    requireAdminPermission('adminUser.manage'),
    requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('role').optional().isIn(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT']),
    body('isActive').optional().isBoolean(),
    body('name').optional().trim().isLength({ min: 2, max: 100 }),
    async (req: Request, res: Response) => {
        if (!requireSuperAdmin(req, res)) return;
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: errors.array() } });
                return;
            }
            const { id } = req.params;
            const { role, isActive, name } = req.body;

            // Self-modification guard: cannot change own role / cannot deactivate self
            if (id === req.adminUser!.id) {
                if (role !== undefined && role !== req.adminUser!.role) {
                    res.status(400).json({ success: false, error: { code: 'CANNOT_MODIFY_SELF', message: 'Cannot change your own role' } });
                    return;
                }
                if (isActive === false) {
                    res.status(400).json({ success: false, error: { code: 'CANNOT_MODIFY_SELF', message: 'Cannot deactivate yourself' } });
                    return;
                }
            }

            const target = await prisma.adminUser.findUnique({ where: { id } });
            if (!target) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Admin user not found' } });
                return;
            }

            const updated = await prisma.adminUser.update({
                where: { id },
                data: {
                    ...(role !== undefined && { role }),
                    ...(isActive !== undefined && { isActive }),
                    ...(name !== undefined && { name })},
                select: { id: true, email: true, name: true, role: true, isActive: true, lastLoginAt: true, createdAt: true }});

            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'ADMIN_USER_UPDATE',
                    description: `Updated admin user ${updated.email}: ${JSON.stringify({ role, isActive, name })}`,
                    ipAddress: req.ip || req.socket.remoteAddress || 'unknown'}});
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Failed to update admin user', { error });
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to update admin user' } });
        }
    }
);

// POST /admin/users/:id/reset-password — generate new password (SUPER_ADMIN only)
router.post('/users/:id/reset-password',
    requireAdminPermission('adminUser.manage'),
    requireFreshAdminStepUp(),
    param('id').isUUID(),
    body('newPassword').isLength({ min: 12 }).matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/),
    async (req: Request, res: Response) => {
        if (!requireSuperAdmin(req, res)) return;
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input' } });
                return;
            }
            const { id } = req.params;
            const { newPassword } = req.body;
            const target = await prisma.adminUser.findUnique({ where: { id } });
            if (!target) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Admin user not found' } });
                return;
            }
            const passwordHash = await bcrypt.hash(newPassword, 12);
            await prisma.adminUser.update({ where: { id }, data: { passwordHash } });
            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'ADMIN_USER_PASSWORD_RESET',
                    description: `Reset password for admin user ${target.email}`,
                    ipAddress: req.ip || req.socket.remoteAddress || 'unknown'}});
            res.json({ success: true, message: 'Password reset successfully' });
        } catch (error) {
            logger.error('Failed to reset admin password', { error });
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to reset password' } });
        }
    }
);

// DELETE /admin/users/:id — hard delete (SUPER_ADMIN only, cannot delete self)
router.delete('/users/:id',
    requireAdminPermission('adminUser.manage'),
    requireFreshAdminStepUp(),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        if (!requireSuperAdmin(req, res)) return;
        try {
            const { id } = req.params;
            if (id === req.adminUser!.id) {
                res.status(400).json({ success: false, error: { code: 'CANNOT_DELETE_SELF', message: 'Cannot delete yourself' } });
                return;
            }
            const target = await prisma.adminUser.findUnique({ where: { id } });
            if (!target) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Admin user not found' } });
                return;
            }
            // Audit logs reference admin_users with ON DELETE RESTRICT — soft delete via isActive=false instead
            const updated = await prisma.adminUser.update({
                where: { id },
                data: { isActive: false },
                select: { id: true, email: true, isActive: true }});
            await persistAdminAudit({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'ADMIN_USER_DELETE',
                    description: `Deactivated admin user ${target.email}`,
                    ipAddress: req.ip || req.socket.remoteAddress || 'unknown'}});
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Failed to delete admin user', { error });
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to delete admin user' } });
        }
    }
);


export default router;
