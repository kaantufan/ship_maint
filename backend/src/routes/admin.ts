import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { Prisma, SelfServiceEnrollmentStatus, SubscriptionStatus } from '@prisma/client';
import { body, param, query, validationResult } from 'express-validator';
import dns from 'dns';
import { promisify } from 'util';
import { getDefaultCompanyLimits, PLAN_DEFINITIONS } from '../services/planDefinitions';
import { ACTIVE_EQUIPMENT_WHERE, OPERATION_USER_WHERE, resolveCompanyLimits } from '../services/planService';
import { normalizeTaxId, taxIdDigest } from '../utils/taxId';

// D-11: the audit redacts taxId; the keyed digest still shows set / cleared / changed / unchanged.
const taxNumberDigest = (taxId: string | null | undefined) => (taxId ? taxIdDigest(taxId) : null);
// D-10: a Prisma error message can echo the rejected row (tax number included); log its name and code only.
const errorIds = (error: unknown) => ({
    errorName: error instanceof Error ? error.name : 'unknown',
    errorCode: typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : undefined,
});
import { prisma } from '../config/database';
import { config } from '../config';
import logger from '../config/logger';
import { ACTOR_ACTIVITY_WHERE } from '../config/activityEventRegistry';
import {
    requireAdminPermission,
    requireAuditedAdminPermission,
    requireAuditedAdminStepUp,
} from '../middleware/adminAuthorization';
import {
    AdminAuditPersistenceError,
    auditAdminMutation as auditCoreAdminMutation,
    auditAdminMutationFailure as auditCoreAdminFailure,
    respondAdminAuditUnavailable,
} from '../services/adminMutationAudit';
import {
    isValidOrganizationCode,
    normalizeOrganizationCode,
} from '../utils/organizationCode';
import { isBcryptCompatiblePassword } from '../utils/passwordPolicy';
import {
    IMPERSONATION_TOKEN_TTL,
    ImpersonationHandoffUnavailableError,
    impersonationHandoffUrl,
    issueImpersonationHandoff,
} from '../services/impersonationHandoffService';
import {
    createOwnershipChallenge,
    CustomDomainError,
    normalizeCustomDomain,
    digestOwnershipChallenge,
} from '../services/customDomainService';
import { invalidateUserCache } from '../middleware/auth';
import {
    applyAdminPlanChange,
    approveEvaluationRequest,
    rejectEvaluationRequest,
    setEvaluationRemainingDays,
    startFleetPilot,
    SubscriptionLifecycleError,
} from '../services/subscriptionLifecycleService';
import {
    AdminTenantUserError,
    changeAdminTenantUserAccess,
    listAdminTenantUsers,
} from '../services/adminTenantUserService';

const resolveCname = promisify(dns.resolveCname);
const resolveTxt = typeof dns.resolveTxt === 'function'
    ? promisify(dns.resolveTxt)
    : async (_hostname: string): Promise<string[][]> => [];
const router = Router();
// Every plan code with a limits row (free, evaluation, basic, team, pro, enterprise).
const ADMIN_PLAN_CODES = Object.keys(PLAN_DEFINITIONS);
// `evaluation` is the Fleet Pilot: only POST /tenants/:id/fleet-pilot (dates, once-only marker) may set it.
const FLEET_PILOT_PLAN_CODE = 'evaluation';
const FLEET_PILOT_PLAN_REJECTED = {
    success: false,
    error: { code: 'FLEET_PILOT_PLAN_NOT_ALLOWED', message: 'Start the Fleet Pilot with the fleet pilot action instead of setting the plan.' },
};
const TENANT_OVERRIDE_FIELDS = ['maxEquipment', 'maxStorageMB', 'taxId'] as const;
type TenantOverrides = { maxEquipment?: number | null; maxStorageMB?: number | null; taxId?: string | null };

/** Parses the optional equipment/storage overrides and tax number; null when any is invalid. */
function parseTenantOverrides(body: Record<string, unknown>): TenantOverrides | null {
    const overrides: TenantOverrides = {};
    for (const [key, max] of [['maxEquipment', 1_000_000], ['maxStorageMB', 10_485_760]] as const) {
        const value = body[key];
        if (value === undefined) continue;
        if (value !== null && !(typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max)) return null;
        overrides[key] = value;
    }
    if (body.taxId !== undefined) {
        const taxId = body.taxId === null || body.taxId === '' ? null : normalizeTaxId(body.taxId);
        if (taxId === null && body.taxId !== null && body.taxId !== '') return null;
        overrides.taxId = taxId;
    }
    return overrides;
}

/** Adds the plan limits with the tenant's overrides applied (the equipment count is `_count.parts`). */
function withTenantLimits<T extends {
    plan: string; maxUsers: number; maxFacilities: number; maxEquipment: number | null; maxStorageMB: number | null;
}>(tenant: T) {
    return { ...tenant, effectiveLimits: resolveCompanyLimits(PLAN_DEFINITIONS[tenant.plan] ?? PLAN_DEFINITIONS.basic, tenant) };
}

const OPEN_DELETION_REQUESTS: Prisma.MobileDeletionRequestWhereInput = { status: { in: ['PSEUDONYMIZATION_PENDING', 'PROCESSING'] } };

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
            prisma.mobileDeletionRequest.count({ where: OPEN_DELETION_REQUESTS }),
        ]);

        const [
            totalTenants,
            activeTenants,
            suspendedTenants,
            trialTenants,
            totalUsers,
            activeUsers,
            planDistribution,
            openDeletionRequestCount,
        ] = baseQueries;

        // Same exposure rule as recentTenants: internal tenant/user ids only for privileged admins.
        const openDeletionRequests = isPrivileged
            ? await prisma.mobileDeletionRequest.findMany({
                  where: OPEN_DELETION_REQUESTS,
                  take: 25,
                  orderBy: { requestedAt: 'asc' },
                  select: { id: true, companyId: true, userId: true, status: true, requestedAt: true }})
            : [];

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
                recentTenants,
                openDeletionRequestCount,
                openDeletionRequests}});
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
        const validPlans = ADMIN_PLAN_CODES;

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
                            // Seats: active operation users, compared with maxUsers.
                            users: { where: { ...OPERATION_USER_WHERE, deletedAt: null } },
                            facilities: true,
                            workOrders: true,
                            parts: { where: ACTIVE_EQUIPMENT_WHERE },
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
            data: tenants.map(withTenantLimits),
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

const SELF_SERVICE_ENROLLMENT_STATUSES = Object.values(SelfServiceEnrollmentStatus);
const SUBSCRIPTION_STATUSES = Object.values(SubscriptionStatus);

// Self-service registrations are deliberately separate from /admin/users,
// which manages platform administrators. This projection contains the
// customer owner and commercial lifecycle needed for support, while keeping
// email HMACs, request fingerprints, consent evidence, and verification
// secrets outside the admin response.
router.get('/registrations',
    requireAdminPermission('tenant.read'),
    query('page').optional().isInt({ min: 1, max: 10000 }),
    query('pageSize').optional().isInt({ min: 1, max: 100 }),
    query('search').optional().isString().isLength({ max: 200 }),
    query('status').optional().isIn(SELF_SERVICE_ENROLLMENT_STATUSES),
    query('subscriptionStatus').optional().isIn(SUBSCRIPTION_STATUSES),
    query('emailVerified').optional().isIn(['true', 'false']),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_REGISTRATION_FILTERS', message: 'Registration filters are invalid.' },
                });
                return;
            }

            const page = Number.parseInt(String(req.query.page ?? '1'), 10);
            const pageSize = Number.parseInt(String(req.query.pageSize ?? '25'), 10);
            const search = String(req.query.search ?? '').trim();
            const status = req.query.status as SelfServiceEnrollmentStatus | undefined;
            const subscriptionStatus = req.query.subscriptionStatus as SubscriptionStatus | undefined;
            const emailVerified = req.query.emailVerified === undefined
                ? undefined
                : req.query.emailVerified === 'true';

            const filters: Prisma.SelfServiceEnrollmentWhereInput[] = [];
            if (emailVerified !== undefined) {
                filters.push({ ownerUser: { is: { emailVerified } } });
            }
            if (search) {
                filters.push({
                    OR: [
                        { company: { is: { name: { contains: search, mode: 'insensitive' } } } },
                        { company: { is: { subdomain: { contains: search, mode: 'insensitive' } } } },
                        { ownerUser: { is: { name: { contains: search, mode: 'insensitive' } } } },
                        { ownerUser: { is: { email: { contains: search, mode: 'insensitive' } } } },
                    ],
                });
            }
            const where: Prisma.SelfServiceEnrollmentWhereInput = {
                ...(status ? { status } : {}),
                ...(subscriptionStatus ? { subscription: { is: { status: subscriptionStatus } } } : {}),
                ...(filters.length ? { AND: filters } : {}),
            };

            const [registrations, total] = await Promise.all([
                prisma.selfServiceEnrollment.findMany({
                    where,
                    skip: (page - 1) * pageSize,
                    take: pageSize,
                    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                    select: {
                        id: true,
                        status: true,
                        expiresAt: true,
                        verifiedAt: true,
                        reviewRequestedAt: true,
                        reviewedAt: true,
                        decisionReason: true,
                        approvedTrialDays: true,
                        createdAt: true,
                        company: {
                            select: {
                                id: true,
                                name: true,
                                subdomain: true,
                                status: true,
                                isActive: true,
                                createdAt: true,
                                suspendedAt: true,
                            },
                        },
                        ownerUser: {
                            select: {
                                id: true,
                                name: true,
                                email: true,
                                role: true,
                                status: true,
                                isActive: true,
                                emailVerified: true,
                                onboardingCompleted: true,
                                createdAt: true,
                                updatedAt: true,
                                activityLogs: {
                                    where: ACTOR_ACTIVITY_WHERE,
                                    select: { createdAt: true },
                                    orderBy: { createdAt: 'desc' },
                                    take: 1,
                                },
                            },
                        },
                        subscription: {
                            select: {
                                id: true,
                                planCode: true,
                                status: true,
                                trialEndsAt: true,
                                updatedAt: true,
                            },
                        },
                    },
                }),
                prisma.selfServiceEnrollment.count({ where }),
            ]);

            const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
            res.json({
                success: true,
                data: registrations.map((registration) => ({
                    id: registration.id,
                    status: registration.status,
                    expiresAt: iso(registration.expiresAt),
                    verifiedAt: iso(registration.verifiedAt),
                    reviewRequestedAt: iso(registration.reviewRequestedAt),
                    reviewedAt: iso(registration.reviewedAt),
                    decisionReason: registration.decisionReason,
                    approvedTrialDays: registration.approvedTrialDays,
                    createdAt: iso(registration.createdAt),
                    owner: {
                        id: registration.ownerUser.id,
                        name: registration.ownerUser.name,
                        email: registration.ownerUser.email,
                        role: registration.ownerUser.role,
                        status: registration.ownerUser.status,
                        isActive: registration.ownerUser.isActive,
                        emailVerified: registration.ownerUser.emailVerified,
                        onboardingCompleted: registration.ownerUser.onboardingCompleted,
                        createdAt: iso(registration.ownerUser.createdAt),
                        updatedAt: iso(registration.ownerUser.updatedAt),
                        lastActivityAt: iso(registration.ownerUser.activityLogs[0]?.createdAt),
                    },
                    company: {
                        ...registration.company,
                        createdAt: iso(registration.company.createdAt),
                        suspendedAt: iso(registration.company.suspendedAt),
                    },
                    subscription: {
                        ...registration.subscription,
                        trialEndsAt: iso(registration.subscription.trialEndsAt),
                        updatedAt: iso(registration.subscription.updatedAt),
                    },
                })),
                total,
                page,
                pageSize,
                totalPages: Math.max(1, Math.ceil(total / pageSize)),
            });
        } catch (error) {
            logger.error('Admin registration list error', { error });
            res.status(500).json({
                success: false,
                error: { code: 'REGISTRATION_LIST_FAILED', message: 'Registrations could not be loaded.' },
            });
        }
    },
);

function hasExactBodyKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const actual = Object.keys(value as Record<string, unknown>).sort();
    return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
}

function evaluationErrorStatus(code: string): number {
    if (code === 'EVALUATION_NOT_FOUND') return 404;
    if (code.startsWith('INVALID_')) return 400;
    if (
        code === 'EVALUATION_NOT_READY'
        || code === 'EVALUATION_NOT_ACTIVE'
        || code === 'EVALUATION_STATE_CONFLICT'
        || code === 'EVALUATION_TENANT_MISMATCH'
    ) return 409;
    return 500;
}

function evaluationErrorMessage(code: string): string {
    const messages: Record<string, string> = {
        EVALUATION_NOT_FOUND: 'The evaluation request was not found.',
        EVALUATION_NOT_READY: 'The evaluation request is not ready for this action.',
        EVALUATION_NOT_ACTIVE: 'The evaluation is not active.',
        EVALUATION_STATE_CONFLICT: 'The evaluation state changed. Reload and try again.',
        EVALUATION_TENANT_MISMATCH: 'The evaluation records are inconsistent.',
        INVALID_EVALUATION_DURATION: 'The evaluation duration is invalid.',
        INVALID_EVALUATION_INPUT: 'The evaluation request is invalid.',
    };
    return messages[code] ?? 'The evaluation operation failed.';
}

type EvaluationLifecycleResult = {
    enrollment: {
        id: string;
        status: string;
        reviewedAt: Date | null;
        reviewedByAdminId: string | null;
        decisionReason: string | null;
        approvedTrialDays: number | null;
    };
    subscription: {
        id: string;
        status: SubscriptionStatus;
        trialStartedAt: Date | null;
        trialEndsAt: Date | null;
    };
    replayed?: boolean;
};

function evaluationDto(result: EvaluationLifecycleResult) {
    const iso = (value: Date | null | undefined) => value?.toISOString?.() ?? value ?? null;
    return {
        registration: {
            id: result.enrollment.id,
            status: result.enrollment.status,
            reviewedAt: iso(result.enrollment.reviewedAt),
            reviewedByAdminId: result.enrollment.reviewedByAdminId ?? null,
            decisionReason: result.enrollment.decisionReason ?? null,
            approvedTrialDays: result.enrollment.approvedTrialDays ?? null,
        },
        subscription: {
            id: result.subscription.id,
            status: result.subscription.status,
            trialStartedAt: iso(result.subscription.trialStartedAt),
            trialEndsAt: iso(result.subscription.trialEndsAt),
        },
        replayed: result.replayed === true,
    };
}

async function handleEvaluationFailure(
    req: Request,
    res: Response,
    action: string,
    error: unknown,
): Promise<void> {
    if (error instanceof AdminAuditPersistenceError) {
        respondAdminAuditUnavailable(res);
        return;
    }
    const code = error instanceof SubscriptionLifecycleError
        ? error.code
        : (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'EVALUATION_OPERATION_FAILED');
    if (!await auditCoreAdminFailure(req, { action, targetId: req.params.id }, code)) {
        respondAdminAuditUnavailable(res);
        return;
    }
    res.status(evaluationErrorStatus(code)).json({
        success: false,
        error: { code, message: evaluationErrorMessage(code) },
    });
}

router.post('/registrations/:id/approve',
    requireAuditedAdminPermission('tenant.manage', 'EVALUATION_APPROVE'),
    requireAuditedAdminStepUp('EVALUATION_APPROVE'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        if (!validationResult(req).isEmpty() || !hasExactBodyKeys(req.body, ['trialDays']) || req.body.trialDays !== 30) {
            res.status(400).json({ success: false, error: { code: 'INVALID_EVALUATION_REQUEST', message: 'Approval requires exactly 30 trial days.' } });
            return;
        }
        try {
            const result = await prisma.$transaction(async (tx) => {
                const changed = await approveEvaluationRequest(tx, {
                    enrollmentId: req.params.id,
                    adminId: req.adminUser!.id,
                    now: new Date(),
                    trialDays: 30,
                });
                await auditCoreAdminMutation(req, {
                    action: 'EVALUATION_APPROVE',
                    companyId: changed.enrollment.companyId,
                    targetId: changed.enrollment.id,
                    before: { status: 'PENDING_ADMIN_APPROVAL' },
                    after: { status: changed.enrollment.status, trialEndsAt: changed.subscription.trialEndsAt },
                    result: { outcome: 'success', replayed: changed.replayed === true },
                }, tx);
                return changed;
            });
            res.json({ success: true, data: evaluationDto(result) });
        } catch (error) {
            await handleEvaluationFailure(req, res, 'EVALUATION_APPROVE', error);
        }
    },
);

router.post('/registrations/:id/reject',
    requireAuditedAdminPermission('tenant.manage', 'EVALUATION_REJECT'),
    requireAuditedAdminStepUp('EVALUATION_REJECT'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
        if (
            !validationResult(req).isEmpty()
            || !hasExactBodyKeys(req.body, ['reason'])
            || reason.length < 3
            || reason.length > 500
        ) {
            res.status(400).json({ success: false, error: { code: 'INVALID_EVALUATION_REQUEST', message: 'A rejection reason between 3 and 500 characters is required.' } });
            return;
        }
        try {
            const result = await prisma.$transaction(async (tx) => {
                const changed = await rejectEvaluationRequest(tx, {
                    enrollmentId: req.params.id,
                    adminId: req.adminUser!.id,
                    now: new Date(),
                    reason,
                });
                await auditCoreAdminMutation(req, {
                    action: 'EVALUATION_REJECT',
                    companyId: changed.enrollment.companyId,
                    targetId: changed.enrollment.id,
                    before: { status: 'PENDING_ADMIN_APPROVAL' },
                    after: { status: changed.enrollment.status },
                    metadata: { reason },
                    result: { outcome: 'success' },
                }, tx);
                return changed;
            });
            res.json({ success: true, data: evaluationDto(result) });
        } catch (error) {
            await handleEvaluationFailure(req, res, 'EVALUATION_REJECT', error);
        }
    },
);

router.patch('/registrations/:id/remaining-days',
    requireAuditedAdminPermission('tenant.manage', 'EVALUATION_REMAINING_DAYS'),
    requireAuditedAdminStepUp('EVALUATION_REMAINING_DAYS'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        const daysRemaining = req.body?.daysRemaining;
        if (
            !validationResult(req).isEmpty()
            || !hasExactBodyKeys(req.body, ['daysRemaining'])
            || !Number.isInteger(daysRemaining)
            || daysRemaining < 1
            || daysRemaining > 365
        ) {
            res.status(400).json({ success: false, error: { code: 'INVALID_EVALUATION_REQUEST', message: 'Remaining days must be an integer between 1 and 365.' } });
            return;
        }
        try {
            const result = await prisma.$transaction(async (tx) => {
                const changed = await setEvaluationRemainingDays(tx, {
                    enrollmentId: req.params.id,
                    adminId: req.adminUser!.id,
                    now: new Date(),
                    daysRemaining,
                });
                await auditCoreAdminMutation(req, {
                    action: 'EVALUATION_REMAINING_DAYS',
                    companyId: changed.enrollment.companyId,
                    targetId: changed.enrollment.id,
                    after: { daysRemaining, trialEndsAt: changed.subscription.trialEndsAt },
                    result: { outcome: 'success' },
                }, tx);
                return changed;
            });
            res.json({ success: true, data: evaluationDto(result) });
        } catch (error) {
            await handleEvaluationFailure(req, res, 'EVALUATION_REMAINING_DAYS', error);
        }
    },
);

router.get('/tenants/:id/users',
    requireAdminPermission('tenant.read'),
    param('id').isUUID(),
    query('page').optional().isInt({ min: 1, max: 10000 }),
    query('pageSize').optional().isInt({ min: 1, max: 100 }),
    query('search').optional().isString().isLength({ max: 200 }),
    async (req: Request, res: Response) => {
        if (!validationResult(req).isEmpty()) {
            res.status(400).json({ success: false, error: { code: 'INVALID_TENANT_USER_FILTERS', message: 'Tenant user filters are invalid.' } });
            return;
        }
        try {
            const result = await listAdminTenantUsers(prisma, {
                companyId: req.params.id,
                page: Number.parseInt(String(req.query.page ?? '1'), 10),
                pageSize: Number.parseInt(String(req.query.pageSize ?? '25'), 10),
                search: String(req.query.search ?? '').trim(),
            });
            res.json({ success: true, ...result });
        } catch (error) {
            const code = error instanceof AdminTenantUserError ? error.code : 'TENANT_USER_LIST_FAILED';
            res.status(code === 'TENANT_NOT_FOUND' ? 404 : 500).json({ success: false, error: { code, message: code === 'TENANT_NOT_FOUND' ? 'Tenant not found.' : 'Tenant users could not be loaded.' } });
        }
    },
);

router.patch('/tenants/:id/users/:userId/access',
    requireAuditedAdminPermission('tenant.manage', 'TENANT_USER_ACCESS'),
    requireAuditedAdminStepUp('TENANT_USER_ACCESS'),
    param('id').isUUID(),
    param('userId').isUUID(),
    async (req: Request, res: Response) => {
        const action = req.body?.action;
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
        if (
            !validationResult(req).isEmpty()
            || !hasExactBodyKeys(req.body, ['action', 'reason'])
            || (action !== 'SUSPEND' && action !== 'REACTIVATE')
            || reason.length < 3
            || reason.length > 500
        ) {
            res.status(400).json({ success: false, error: { code: 'INVALID_TENANT_USER_ACCESS_REQUEST', message: 'A valid action and reason between 3 and 500 characters are required.' } });
            return;
        }
        try {
            const result = await changeAdminTenantUserAccess(prisma, {
                companyId: req.params.id,
                userId: req.params.userId,
                action,
                reason,
                now: new Date(),
            }, async (tx, changed) => {
                await auditCoreAdminMutation(req, {
                    action: 'TENANT_USER_ACCESS',
                    companyId: changed.companyId,
                    userId: changed.userId,
                    targetId: changed.userId,
                    before: changed.before,
                    after: changed.after,
                    metadata: { accessAction: changed.action, reason: changed.reason },
                    result: { outcome: 'success' },
                }, tx);
            });
            res.json({ success: true, data: result.user });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            const code = error instanceof AdminTenantUserError
                ? error.code
                : (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code
                    : 'TENANT_USER_ACCESS_FAILED');
            if (!await auditCoreAdminFailure(req, {
                action: 'TENANT_USER_ACCESS', companyId: req.params.id, userId: req.params.userId, targetId: req.params.userId,
            }, code)) {
                respondAdminAuditUnavailable(res);
                return;
            }
            const status = code === 'TENANT_USER_NOT_FOUND' || code === 'TENANT_NOT_FOUND' ? 404
                : code.startsWith('INVALID_') ? 400 : 409;
            res.status(status).json({ success: false, error: { code, message: 'The tenant user access change could not be completed.' } });
        }
    },
);

// Get tenant detail
router.get('/tenants/:id', requireAdminPermission('tenant.read'), async (req: Request, res: Response) => {
    try {
        const tenant = await prisma.company.findUnique({
            where: { id: req.params.id },
            include: {
                _count: {
                    select: {
                        // Seats: active operation users, compared with maxUsers.
                        users: { where: { ...OPERATION_USER_WHERE, deletedAt: null } },
                        facilities: true,
                        workOrders: true,
                        inventoryItems: true,
                        documents: true,
                        parts: { where: ACTIVE_EQUIPMENT_WHERE },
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

        res.json({ success: true, data: withTenantLimits(tenant) });
    } catch (error) {
        logger.error('Get tenant error', { error });
        res.status(500).json({ success: false, error: 'Failed to get tenant' });
    }
});

// Create new tenant (Company provisioning)
router.post('/tenants', requireAuditedAdminPermission('tenant.manage', 'TENANT_CREATE'), requireAuditedAdminStepUp('TENANT_CREATE'),
    body('name').isString().isLength({ min: 2 }),
    body('subdomain')
        .optional({ checkFalsy: true })
        .isString()
        .customSanitizer(normalizeOrganizationCode)
        .custom(isValidOrganizationCode),
    body('plan').optional().isIn(ADMIN_PLAN_CODES),
    body('adminEmail').optional().isEmail(),
    body('adminName').optional().isString(),
    body('adminPassword').custom((value, { req }) => {
        if (!req.body.adminEmail && !value) return true;
        if (!isBcryptCompatiblePassword(value) || value.length < 12 || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/.test(value)) {
            throw new Error('Admin password must be 12+ chars, at most 72 UTF-8 bytes, with uppercase, lowercase, and a number');
        }
        return true;
    }),
    body('billingEmail').optional({ checkFalsy: true }).isEmail(),
    body('trialDays').optional().isInt({ min: 0, max: 3650 }),
    body('maxUsers').optional().isInt({ min: 1 }),
    body('maxFacilities').optional().isInt({ min: 1 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid input', details: errors.array() });
                return;
            }

            const { name, plan, adminEmail, adminName, adminPassword, billingEmail, trialDays, maxUsers, maxFacilities } = req.body;
            const overrides = parseTenantOverrides(req.body);
            if (!overrides) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }
            if (plan === FLEET_PILOT_PLAN_CODE) {
                if (!await auditCoreAdminFailure(req, { action: 'TENANT_CREATE' }, FLEET_PILOT_PLAN_REJECTED.error.code)) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(400).json(FLEET_PILOT_PLAN_REJECTED);
                return;
            }
            if (adminEmail && !isBcryptCompatiblePassword(adminPassword)) {
                res.status(400).json({ success: false, error: 'Invalid input' });
                return;
            }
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
                    if (!await auditCoreAdminFailure(req, { action: 'TENANT_CREATE' }, 'SUBDOMAIN_GENERATION_FAILED')) {
                        respondAdminAuditUnavailable(res);
                        return;
                    }
                    res.status(500).json({ success: false, error: 'Failed to auto-generate unique subdomain' });
                    return;
                }
                subdomain = candidate;
                logger.info('Tenant subdomain auto-generated', { name, subdomain });
            } else {
                // Explicit subdomain — validate availability and reserved list
                const existing = await prisma.company.findUnique({ where: { subdomain } });
                if (existing) {
                    if (!await auditCoreAdminFailure(req, { action: 'TENANT_CREATE' }, 'SUBDOMAIN_TAKEN')) {
                        respondAdminAuditUnavailable(res);
                        return;
                    }
                    res.status(409).json({ success: false, error: 'Subdomain already taken' });
                    return;
                }
                if (RESERVED_SUBDOMAINS.includes(subdomain)) {
                    if (!await auditCoreAdminFailure(req, { action: 'TENANT_CREATE' }, 'SUBDOMAIN_RESERVED')) {
                        respondAdminAuditUnavailable(res);
                        return;
                    }
                    res.status(400).json({ success: false, error: 'Subdomain is reserved' });
                    return;
                }
            }

            const selectedPlan = plan || 'basic';
            const defaultCompanyLimits = getDefaultCompanyLimits(selectedPlan);

            // Provision tenant in a transaction
            const result = await prisma.$transaction(async (tx) => {
                // 1. Create company
                const company = await tx.company.create({
                    data: {
                        name,
                        subdomain,
                        plan: selectedPlan,
                        status: trialEndsAt ? 'trial' : 'active',
                        isActive: true,
                        billingEmail: billingEmail || null,
                        subscriptionStartDate: new Date(),
                        trialEndsAt,
                        maxUsers: maxUsers ?? defaultCompanyLimits.maxUsers,
                        maxFacilities: maxFacilities ?? defaultCompanyLimits.maxFacilities,
                        maxEquipment: overrides.maxEquipment ?? null,
                        maxStorageMB: overrides.maxStorageMB ?? null,
                        taxId: overrides.taxId ?? null,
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

                await auditCoreAdminMutation(req, {
                    action: 'TENANT_CREATE',
                    companyId: company.id,
                    targetId: company.id,
                    metadata: {
                        plan: company.plan,
                        tenantAdminCreated: Boolean(tenantAdmin),
                    },
                    after: {
                        plan: company.plan,
                        status: company.status,
                        isActive: company.isActive,
                        maxEquipment: company.maxEquipment,
                        maxStorageMB: company.maxStorageMB,
                        taxId: company.taxId,
                        taxNumberDigest: taxNumberDigest(company.taxId),
                    },
                    result: { outcome: 'success' },
                }, tx);

                return { company, tenantAdmin };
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
            logger.error('Create tenant error', errorIds(error));
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, { action: 'TENANT_CREATE' }, 'TENANT_CREATE_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create tenant' });
        }
    }
);

// Update tenant
router.patch('/tenants/:id', requireAuditedAdminPermission('tenant.manage', 'TENANT_UPDATE'), requireAuditedAdminStepUp('TENANT_UPDATE'),
    body('name').optional().isString(),
    body('plan').optional().isIn(ADMIN_PLAN_CODES),
    body('maxUsers').optional().isInt({ min: 1 }),
    body('maxFacilities').optional().isInt({ min: 1 }),
    body('status').optional().isIn(['active', 'suspended', 'trial']),
    async (req: Request, res: Response) => {
        const allowed = ['name', 'plan', 'maxUsers', 'maxFacilities', 'status', 'logoUrl', 'billingEmail', 'subscriptionStartDate', 'subscriptionEndDate', 'trialEndsAt', 'features', ...TENANT_OVERRIDE_FIELDS];
        const failureTarget = {
            action: 'TENANT_UPDATE',
            companyId: req.params.id,
            targetId: req.params.id,
            metadata: { changedFields: allowed.filter((key) => req.body?.[key] !== undefined) },
        };
        const refuse = async (status: number, error: { code: string; message: string }) => {
            if (!await auditCoreAdminFailure(req, failureTarget, error.code)) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(status).json({ success: false, error });
        };
        const overrides = parseTenantOverrides(req.body ?? {});
        if (!validationResult(req).isEmpty() || !overrides) {
            await refuse(400, { code: 'INVALID_TENANT_UPDATE', message: 'Tenant update is invalid.' });
            return;
        }
        try {
            const data: any = {};
            for (const key of allowed) {
                if (req.body[key] !== undefined) data[key] = req.body[key];
            }
            Object.assign(data, overrides);
            const editsOverrides = Object.keys(overrides).length > 0;

            let before: Record<string, unknown> | null = null;
            let tenantUserIds: string[] = [];
            let refusal: { code: string; message: string } | null = null;
            // Fleet Pilot dates and status belong to its lifecycle (day-31 close, plan change), not to direct edits.
            const editsPilotLifecycle = ['status', 'trialEndsAt', 'subscriptionEndDate'].some((key) => data[key] !== undefined);
            const tenant = await prisma.$transaction(async (tx) => {
                if (data.plan !== undefined || editsPilotLifecycle || editsOverrides) {
                    const existing = await tx.company.findUnique({
                        where: { id: req.params.id },
                        select: { plan: true, maxEquipment: true, maxStorageMB: true, taxId: true },
                    });
                    before = existing && { ...existing, taxNumberDigest: taxNumberDigest(existing.taxId) };
                    if (editsPilotLifecycle && existing?.plan === FLEET_PILOT_PLAN_CODE) {
                        refusal = {
                            code: 'FLEET_PILOT_DATES_LOCKED',
                            message: 'A Fleet Pilot workspace keeps its status and dates; change its plan or use Suspend / Activate.',
                        };
                        return null;
                    }
                    if (data.plan !== undefined && existing && existing.plan !== data.plan && data.plan === FLEET_PILOT_PLAN_CODE) {
                        refusal = FLEET_PILOT_PLAN_REJECTED.error;
                        return null;
                    }
                    if (data.plan !== undefined && existing && existing.plan !== data.plan) {
                        // Plan move: limits follow the plan table unless the request sets them explicitly.
                        const defaults = getDefaultCompanyLimits(data.plan);
                        data.maxUsers ??= defaults.maxUsers;
                        data.maxFacilities ??= defaults.maxFacilities;
                        // Equipment and storage overrides fall back to the new plan's defaults.
                        data.maxEquipment ??= null;
                        data.maxStorageMB ??= null;
                        await applyAdminPlanChange(tx, {
                            companyId: req.params.id,
                            adminId: req.adminUser!.id,
                            fromPlan: existing.plan,
                            toPlan: data.plan,
                            now: new Date(),
                        });
                        tenantUserIds = (await tx.user.findMany({
                            where: { companyId: req.params.id },
                            select: { id: true },
                        })).map((user) => user.id);
                    }
                }
                const updated = await tx.company.update({
                    where: { id: req.params.id },
                    data,
                });
                await auditCoreAdminMutation(req, {
                    action: 'TENANT_UPDATE',
                    companyId: updated.id,
                    targetId: updated.id,
                    metadata: { changedFields: Object.keys(data).sort() },
                    ...(before !== null ? { before } : {}),
                    after: {
                        plan: updated.plan,
                        status: updated.status,
                        isActive: updated.isActive,
                        maxUsers: updated.maxUsers,
                        maxFacilities: updated.maxFacilities,
                        maxEquipment: updated.maxEquipment,
                        maxStorageMB: updated.maxStorageMB,
                        taxId: updated.taxId,
                        taxNumberDigest: taxNumberDigest(updated.taxId),
                    },
                    result: { outcome: 'success' },
                }, tx);
                return updated;
            });
            if (refusal !== null) {
                await refuse(400, refusal);
                return;
            }
            // Cached auth state carries company status/dates; refresh it on every instance.
            tenantUserIds.forEach(invalidateUserCache);

            res.json({ success: true, data: tenant });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (error instanceof SubscriptionLifecycleError && error.code === 'TENANT_SUSPENDED') {
                await refuse(409, { code: 'TENANT_SUSPENDED', message: 'The workspace is suspended. Activate it before changing its plan.' });
                return;
            }
            logger.error('Update tenant error', errorIds(error));
            if (!await auditCoreAdminFailure(req, failureTarget, 'TENANT_UPDATE_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update tenant' });
        }
    }
);

function fleetPilotErrorStatus(code: string): number {
    if (code === 'COMPANY_NOT_FOUND') return 404;
    if (code.startsWith('INVALID_')) return 400;
    if (
        code === 'FLEET_PILOT_ALREADY_USED'
        || code === 'FLEET_PILOT_TAX_ID_USED'
        || code === 'FLEET_PILOT_TAX_ID_MISMATCH'
        || code === 'FLEET_PILOT_NOT_ELIGIBLE'
        || code === 'FLEET_PILOT_STATE_CONFLICT'
        || code === 'SUBSCRIPTION_NOT_FOUND'
    ) return 409;
    return 500;
}

const FLEET_PILOT_ERROR_MESSAGES: Record<string, string> = {
    COMPANY_NOT_FOUND: 'Tenant not found.',
    INVALID_FLEET_PILOT_INPUT: 'Tax number must be 5 to 20 letters or digits.',
    FLEET_PILOT_ALREADY_USED: 'This workspace has already used its Fleet Pilot.',
    FLEET_PILOT_TAX_ID_USED: 'A Fleet Pilot was already started for this tax number.',
    FLEET_PILOT_TAX_ID_MISMATCH: 'This workspace is registered with a different tax number.',
    FLEET_PILOT_NOT_ELIGIBLE: 'The Fleet Pilot can start only on an active Free workspace.',
    FLEET_PILOT_STATE_CONFLICT: 'The workspace changed. Reload and try again.',
    SUBSCRIPTION_NOT_FOUND: 'This workspace has no subscription record; the Fleet Pilot cannot start.',
};

// Start the 30-day Fleet Pilot on an active Free workspace (once per workspace and per tax number).
router.post('/tenants/:id/fleet-pilot',
    requireAuditedAdminPermission('tenant.manage', 'FLEET_PILOT_START'),
    requireAuditedAdminStepUp('FLEET_PILOT_START'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        const failureTarget = { action: 'FLEET_PILOT_START', companyId: req.params.id, targetId: req.params.id };
        if (req.adminUser!.role !== 'SUPER_ADMIN') {
            if (!await auditCoreAdminFailure(req, failureTarget, 'ADMIN_PERMISSION_DENIED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(403).json({ success: false, error: { code: 'ADMIN_PERMISSION_DENIED', message: 'Only a super admin can start a Fleet Pilot.' } });
            return;
        }
        const taxId = normalizeTaxId(req.body?.taxId);
        if (!validationResult(req).isEmpty() || !hasExactBodyKeys(req.body, ['taxId']) || !taxId) {
            if (!await auditCoreAdminFailure(req, failureTarget, 'INVALID_FLEET_PILOT_REQUEST')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(400).json({ success: false, error: { code: 'INVALID_FLEET_PILOT_REQUEST', message: FLEET_PILOT_ERROR_MESSAGES.INVALID_FLEET_PILOT_INPUT } });
            return;
        }
        try {
            let tenantUserIds: string[] = [];
            const result = await prisma.$transaction(async (tx) => {
                const started = await startFleetPilot(tx, {
                    companyId: req.params.id,
                    adminId: req.adminUser!.id,
                    taxId,
                    now: new Date(),
                });
                await auditCoreAdminMutation(req, {
                    action: 'FLEET_PILOT_START',
                    companyId: req.params.id,
                    targetId: req.params.id,
                    before: { plan: 'free', status: 'active' },
                    after: {
                        plan: started.company.plan,
                        status: started.company.status,
                        maxFacilities: started.company.maxFacilities,
                        maxUsers: started.company.maxUsers,
                        maxEquipment: started.company.maxEquipment,
                        maxStorageMB: started.company.maxStorageMB,
                        taxId: started.company.taxId,
                        taxNumberDigest: taxNumberDigest(started.company.taxId),
                        trialEndsAt: started.subscription.trialEndsAt,
                    },
                    metadata: { taxNumberDigest: taxNumberDigest(taxId) },
                    result: { outcome: 'success' },
                }, tx);
                tenantUserIds = (await tx.user.findMany({
                    where: { companyId: req.params.id },
                    select: { id: true },
                })).map((user) => user.id);
                return started;
            });
            // Cached auth state carries company status/dates; refresh it on every instance.
            tenantUserIds.forEach(invalidateUserCache);
            res.json({
                success: true,
                data: {
                    ...result.company,
                    trialStartedAt: result.subscription.trialStartedAt.toISOString(),
                    trialEndsAt: result.subscription.trialEndsAt.toISOString(),
                },
            });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            const code = error instanceof SubscriptionLifecycleError
                ? error.code
                // A concurrent start that slipped past the row lock still hits the unique marker.
                : (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
                    ? 'FLEET_PILOT_ALREADY_USED'
                    : 'FLEET_PILOT_START_FAILED');
            if (fleetPilotErrorStatus(code) === 500) logger.error('Start fleet pilot error', errorIds(error));
            if (!await auditCoreAdminFailure(req, failureTarget, code)) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(fleetPilotErrorStatus(code)).json({
                success: false,
                error: { code, message: FLEET_PILOT_ERROR_MESSAGES[code] ?? 'The Fleet Pilot could not be started.' },
            });
        }
    },
);

// Suspend tenant
router.post('/tenants/:id/suspend', requireAuditedAdminPermission('tenant.manage', 'TENANT_SUSPEND'), requireAuditedAdminStepUp('TENANT_SUSPEND'),
    body('reason').optional().isString(),
    async (req: Request, res: Response) => {
        try {
            const tenant = await prisma.$transaction(async (tx) => {
                const updated = await tx.company.update({
                    where: { id: req.params.id },
                    data: {
                        status: 'suspended',
                        isActive: false,
                        suspendedAt: new Date(),
                        suspendedReason: req.body.reason || 'Suspended by platform admin',
                    },
                });
                await auditCoreAdminMutation(req, {
                    action: 'TENANT_SUSPEND',
                    companyId: updated.id,
                    targetId: updated.id,
                    metadata: { reasonProvided: Boolean(req.body.reason) },
                    after: { status: 'suspended', isActive: false },
                    result: { outcome: 'success' },
                }, tx);
                return updated;
            });

            res.json({ success: true, data: tenant });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, {
                action: 'TENANT_SUSPEND', companyId: req.params.id, targetId: req.params.id,
                metadata: { reasonProvided: Boolean(req.body.reason) },
            }, 'TENANT_SUSPEND_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to suspend tenant' });
        }
    }
);

// Activate tenant
router.post('/tenants/:id/activate', requireAuditedAdminPermission('tenant.manage', 'TENANT_ACTIVATE'), requireAuditedAdminStepUp('TENANT_ACTIVATE'), async (req: Request, res: Response) => {
    try {
        const tenant = await prisma.$transaction(async (tx) => {
            const subscription = await tx.subscription.findFirst({
                where: { companyId: req.params.id },
                select: { status: true },
            });
            // A running trial (Fleet Pilot) resumes as a trial so its mirror stays coherent.
            const status = subscription?.status === SubscriptionStatus.TRIALING ? 'trial' : 'active';
            const updated = await tx.company.update({
                where: { id: req.params.id },
                data: {
                    status,
                    isActive: true,
                    suspendedAt: null,
                    suspendedReason: null,
                },
            });
            await auditCoreAdminMutation(req, {
                action: 'TENANT_ACTIVATE',
                companyId: updated.id,
                targetId: updated.id,
                after: { status, isActive: true },
                result: { outcome: 'success' },
            }, tx);
            return updated;
        });

        res.json({ success: true, data: tenant });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            respondAdminAuditUnavailable(res);
            return;
        }
        if (!await auditCoreAdminFailure(req, {
            action: 'TENANT_ACTIVATE', companyId: req.params.id, targetId: req.params.id,
        }, 'TENANT_ACTIVATE_FAILED')) {
            respondAdminAuditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: 'Failed to activate tenant' });
    }
});

// Strict rate limiter for impersonation — 5 requests per 15 minutes
const impersonateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    store: createRateLimitStore('admin-impersonate'),
    message: { success: false, error: { code: 'IMPERSONATE_RATE_LIMITED', message: 'Too many impersonation attempts, slow down' } },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false});

// Enhanced Impersonate — can target any user in a tenant (God shadow mode)
// Requires PLATFORM_ADMIN role and password re-verification
router.post('/tenants/:id/impersonate', requireAuditedAdminPermission('tenant.impersonate', 'IMPERSONATE'), requireAuditedAdminStepUp('IMPERSONATE'), impersonateLimiter, async (req: Request, res: Response) => {
    try {
        // Role authority is the tenant.impersonate permission enforced at the route.
        // Re-authentication: admin must provide their password to confirm identity
        const { confirmPassword } = req.body;
        if (!isBcryptCompatiblePassword(confirmPassword)) {
            res.status(400).json({ success: false, error: { code: 'IMPERSONATE_PASSWORD_REQUIRED', message: 'Password confirmation required for impersonation' } });
            return;
        }
        // Why the operator enters a tenant's data; kept with the impersonation audit entry.
        const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
        if (reason.length < 3 || reason.length > 500) {
            res.status(400).json({ success: false, error: { code: 'IMPERSONATE_REASON_REQUIRED', message: 'A reason between 3 and 500 characters is required for impersonation' } });
            return;
        }

        const adminRecord = await prisma.adminUser.findUnique({
            where: { id: req.adminUser!.id },
            select: { passwordHash: true, securityVersion: true }
        });
        if (!adminRecord) {
            res.status(401).json({ success: false, error: { code: 'ADMIN_AUTH_REQUIRED', message: 'Admin user not found' } });
            return;
        }

        const passwordValid = await bcrypt.compare(confirmPassword, adminRecord.passwordHash);
        if (!passwordValid) {
            // Log failed re-auth attempt
            await prisma.godAuditLog.create({
                data: {
                    adminUserId: req.adminUser!.id,
                    action: 'IMPERSONATE_FAILED',
                    targetCompanyId: req.params.id,
                    description: `Failed impersonation re-authentication attempt`,
                    ipAddress: req.ip || 'unknown',
                    userAgent: req.headers['user-agent'] || undefined}
            });
            res.status(403).json({ success: false, error: { code: 'IMPERSONATE_PASSWORD_INVALID', message: 'Password verification failed' } });
            return;
        }

        const company = await prisma.company.findUnique({
            where: { id: req.params.id }
        });

        if (!company) {
            if (!await auditCoreAdminFailure(req, {
                action: 'IMPERSONATE', companyId: req.params.id, targetId: req.params.id,
            }, 'TENANT_NOT_FOUND')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(404).json({ success: false, error: { code: 'TENANT_NOT_FOUND', message: 'Tenant not found' } });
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
                if (!await auditCoreAdminFailure(req, {
                    action: 'IMPERSONATE', companyId: company.id, userId: targetUserId, targetId: targetUserId,
                }, 'TARGET_USER_NOT_FOUND')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(404).json({ success: false, error: { code: 'TARGET_USER_NOT_FOUND', message: 'Target user not found or inactive' } });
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
                if (!await auditCoreAdminFailure(req, {
                    action: 'IMPERSONATE', companyId: company.id, targetId: company.id,
                }, 'TENANT_ADMIN_NOT_FOUND')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(404).json({ success: false, error: { code: 'TENANT_ADMIN_NOT_FOUND', message: 'No active admin found for this tenant' } });
                return;
            }
        }

        const impersonatedUser = {
            id: targetUser.id,
            email: targetUser.email,
            name: targetUser.name,
            role: targetUser.role,
            companyId: targetUser.companyId,
        };
        // The admin host only ever sees a one-time code; the tenant app exchanges it for the token.
        const handoff = await issueImpersonationHandoff({
            godAdminId: req.adminUser!.id,
            godSecurityVersion: adminRecord.securityVersion,
            companyId: company.id,
            companyName: company.name,
            user: impersonatedUser,
        });

        // Log to GodAuditLog (NOT AdminAuditLog — invisible to tenants)
        await prisma.godAuditLog.create({
            data: {
                adminUserId: req.adminUser!.id,
                action: 'IMPERSONATE',
                targetCompanyId: company.id,
                targetUserId: targetUser.id,
                // The reason also goes in the description: that is the field the audit readers show.
                description: `Shadow session: impersonated ${targetUser.email} (${targetUser.role}) in ${company.name}. Reason: ${reason}`,
                ipAddress: req.ip || 'unknown',
                userAgent: req.headers['user-agent'] || undefined,
                metadata: {
                    impersonatedAs: targetUser.id,
                    targetRole: targetUser.role,
                    targetRank: targetUser.rank?.name || null,
                    reason
                }
            }
        });
        // The tenant's activity row is written when the code is exchanged (routes/impersonationHandoff.ts), not here.

        res.json({
            success: true,
            data: {
                url: impersonationHandoffUrl(handoff.code),
                handoffExpiresAt: handoff.expiresAt.toISOString(),
                user: { ...impersonatedUser, companyName: company.name },
                subdomain: company.subdomain,
                expiresIn: IMPERSONATION_TOKEN_TTL
            }
        });
    } catch (error) {
        if (error instanceof ImpersonationHandoffUnavailableError) {
            res.status(503).json({ success: false, error: { code: 'IMPERSONATE_HANDOFF_UNAVAILABLE', message: 'Impersonation is temporarily unavailable.' } });
            return;
        }
        logger.error('Impersonate error', { error });
        if (!await auditCoreAdminFailure(req, {
            action: 'IMPERSONATE', companyId: req.params.id, targetId: req.params.id,
        }, 'IMPERSONATE_FAILED')) {
            respondAdminAuditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: { code: 'IMPERSONATE_FAILED', message: 'Impersonation failed' } });
    }
});

// ============================================
// DOMAIN MANAGEMENT
// ============================================

// Add custom domain to tenant
router.post('/tenants/:id/domains', requireAuditedAdminPermission('tenant.manage', 'DOMAIN_ADD'), requireAuditedAdminStepUp('DOMAIN_ADD'),
    body('domain').isString().isFQDN(),
    async (req: Request, res: Response) => {
        if (process.env.ENABLE_CUSTOM_DOMAINS !== 'true') {
            res.status(404).json({ success: false, error: 'Not found' });
            return;
        }
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid domain format' });
                return;
            }

            let domain: string;
            try {
                domain = normalizeCustomDomain(req.body.domain, config.appDomain);
            } catch (error) {
                const code = error instanceof CustomDomainError ? error.code : 'DOMAIN_INVALID';
                res.status(400).json({ success: false, error: { code, message: 'Invalid custom domain' } });
                return;
            }
            const companyId = req.params.id;

            // Check company exists
            const company = await prisma.company.findUnique({ where: { id: companyId } });
            if (!company) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'DOMAIN_ADD', companyId, targetId: companyId,
                }, 'TENANT_NOT_FOUND')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(404).json({ success: false, error: 'Tenant not found' });
                return;
            }

            // Check domain not already used
            const existing = await prisma.tenantDomain.findUnique({ where: { domain } });
            if (existing) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'DOMAIN_ADD', companyId, targetId: existing.id,
                }, 'DOMAIN_ALREADY_REGISTERED')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(409).json({ success: false, error: 'Domain already registered' });
                return;
            }

            // Generate a random, tenant/domain-bound challenge. Only its digest
            // is persisted; the one-time token is returned in the instructions.
            const challenge = createOwnershipChallenge(companyId, domain);

            const tenantDomain = await prisma.$transaction(async (tx) => {
                const created = await tx.tenantDomain.create({
                    data: {
                        domain,
                        type: 'custom',
                        status: 'PENDING_OWNERSHIP',
                        isPrimary: false,
                        verified: false,
                        challengeHash: challenge.digest,
                        challengeExpiresAt: challenge.expiresAt,
                        companyId,
                    },
                });
                await auditCoreAdminMutation(req, {
                    action: 'DOMAIN_ADD',
                    companyId,
                    targetId: created.id,
                    metadata: { domainId: created.id, type: created.type },
                    after: { verified: created.verified, isPrimary: created.isPrimary },
                    result: { outcome: 'success' },
                }, tx);
                return created;
            });

            const { dnsChallenge: _legacyChallenge, challengeHash: _challengeHash, ...safeDomain } = tenantDomain as typeof tenantDomain & {
                dnsChallenge?: string | null;
                challengeHash?: string | null;
            };
            void _legacyChallenge;
            void _challengeHash;
            res.status(201).json({
                success: true,
                data: safeDomain,
                instructions: {
                    message: 'Add a CNAME record pointing to your platform domain',
                    record: {
                        type: 'CNAME',
                        name: domain,
                        value: config.appDomain || 'your-platform.com'
                    },
                    ownershipChallenge: {
                        type: 'TXT',
                        name: `_neryth-challenge.${domain}`,
                        value: challenge.token,
                        expiresAt: challenge.expiresAt.toISOString(),
                    },
                }
            });
        } catch (error) {
            logger.error('Add domain error', { error });
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, {
                action: 'DOMAIN_ADD', companyId: req.params.id, targetId: req.params.id,
            }, 'DOMAIN_ADD_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to add domain' });
        }
    }
);

// Verify domain DNS
router.post('/tenants/:id/domains/:domainId/verify', requireAuditedAdminPermission('tenant.manage', 'DOMAIN_VERIFY'), requireAuditedAdminStepUp('DOMAIN_VERIFY'), async (req: Request, res: Response) => {
    if (process.env.ENABLE_CUSTOM_DOMAINS !== 'true') {
        res.status(404).json({ success: false, error: 'Not found' });
        return;
    }
    try {
        const tenantDomain = await prisma.tenantDomain.findUnique({
            where: { id: req.params.domainId },
            include: { company: true }
        });

        if (!tenantDomain || tenantDomain.companyId !== req.params.id) {
            if (!await auditCoreAdminFailure(req, {
                action: 'DOMAIN_VERIFY', companyId: req.params.id, targetId: req.params.domainId,
            }, 'DOMAIN_NOT_FOUND')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(404).json({ success: false, error: 'Domain not found' });
            return;
        }

        if (tenantDomain.verified) {
            try {
                await auditCoreAdminMutation(req, {
                    action: 'DOMAIN_VERIFY',
                    companyId: tenantDomain.companyId,
                    targetId: tenantDomain.id,
                    metadata: { domainId: tenantDomain.id, changed: false },
                    before: { verified: true },
                    after: { verified: true },
                    result: { outcome: 'success' },
                });
            } catch {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.json({ success: true, message: 'Domain already verified', data: tenantDomain });
            return;
        }

        // New lifecycle rows require the tenant/domain-bound TXT challenge
        // before CNAME verification. Legacy rows without a digest retain the
        // old CNAME-only compatibility path and are never treated as ACTIVE.
        if (tenantDomain.challengeHash) {
            if (!tenantDomain.challengeExpiresAt || tenantDomain.challengeExpiresAt.getTime() <= Date.now()) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'DOMAIN_VERIFY', companyId: tenantDomain.companyId, targetId: tenantDomain.id,
                }, 'OWNERSHIP_CHALLENGE_EXPIRED')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(400).json({ success: false, error: { code: 'OWNERSHIP_CHALLENGE_EXPIRED', message: 'Ownership challenge expired' } });
                return;
            }
            try {
                const records = await resolveTxt(`_neryth-challenge.${tenantDomain.domain}`);
                const values = records.flat().filter((value): value is string => typeof value === 'string');
                const valid = values.some((value) => digestOwnershipChallenge(value, tenantDomain.companyId, tenantDomain.domain) === tenantDomain.challengeHash);
                if (!valid) throw new Error('OWNERSHIP_CHALLENGE_MISMATCH');
            } catch {
                if (!await auditCoreAdminFailure(req, {
                    action: 'DOMAIN_VERIFY', companyId: tenantDomain.companyId, targetId: tenantDomain.id,
                }, 'OWNERSHIP_CHALLENGE_FAILED')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(400).json({ success: false, error: { code: 'OWNERSHIP_CHALLENGE_FAILED', message: 'Ownership challenge verification failed' } });
                return;
            }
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
                if (!await auditCoreAdminFailure(req, {
                    action: 'DOMAIN_VERIFY', companyId: tenantDomain.companyId, targetId: tenantDomain.id,
                    metadata: { domainId: tenantDomain.id },
                }, 'DNS_VERIFICATION_FAILED')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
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
            if (!await auditCoreAdminFailure(req, {
                action: 'DOMAIN_VERIFY', companyId: tenantDomain.companyId, targetId: tenantDomain.id,
                metadata: { domainId: tenantDomain.id },
            }, 'DNS_LOOKUP_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(400).json({
                success: false,
                error: 'DNS lookup failed. Make sure the CNAME record is properly configured.',
                details: { domain: tenantDomain.domain }
            });
            return;
        }

        // Mark as verified
        const updated = await prisma.$transaction(async (tx) => {
            const changed = await tx.tenantDomain.updateMany({
                where: {
                    id: tenantDomain.id,
                    companyId: tenantDomain.companyId,
                    verified: false,
                },
                data: {
                    // Ownership and TLS are separate gates. Keep the host
                    // unavailable to Caddy until a reviewed TLS activation
                    // action moves it to ACTIVE.
                    verified: false,
                    verifiedAt: new Date(),
                    status: 'OWNERSHIP_VERIFIED',
                },
            });
            if (changed.count !== 1) throw new Error('DOMAIN_VERIFY_RACED');
            const verified = await tx.tenantDomain.findFirst({
                where: { id: tenantDomain.id, companyId: tenantDomain.companyId },
            });
            if (!verified) throw new Error('DOMAIN_NOT_FOUND');
            await auditCoreAdminMutation(req, {
                action: 'DOMAIN_VERIFY',
                companyId: tenantDomain.companyId,
                targetId: tenantDomain.id,
                metadata: { domainId: tenantDomain.id, changed: true },
                before: { verified: false },
                after: { verified: false, status: 'OWNERSHIP_VERIFIED' },
                result: { outcome: 'success' },
            }, tx);
            return verified;
        });

        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error('Verify domain error', { error });
        if (error instanceof AdminAuditPersistenceError) {
            respondAdminAuditUnavailable(res);
            return;
        }
        if (!await auditCoreAdminFailure(req, {
            action: 'DOMAIN_VERIFY', companyId: req.params.id, targetId: req.params.domainId,
            metadata: { domainId: req.params.domainId },
        }, 'DOMAIN_VERIFY_FAILED')) {
            respondAdminAuditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: 'Domain verification failed' });
    }
});

// Delete domain
router.delete('/tenants/:id/domains/:domainId', requireAuditedAdminPermission('tenant.manage', 'DOMAIN_DELETE'), requireAuditedAdminStepUp('DOMAIN_DELETE'), async (req: Request, res: Response) => {
    if (process.env.ENABLE_CUSTOM_DOMAINS !== 'true') {
        res.status(404).json({ success: false, error: 'Not found' });
        return;
    }
    try {
        const tenantDomain = await prisma.tenantDomain.findUnique({
            where: { id: req.params.domainId }
        });

        if (!tenantDomain || tenantDomain.companyId !== req.params.id) {
            if (!await auditCoreAdminFailure(req, {
                action: 'DOMAIN_DELETE', companyId: req.params.id, targetId: req.params.domainId,
                metadata: { domainId: req.params.domainId },
            }, 'DOMAIN_NOT_FOUND')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(404).json({ success: false, error: 'Domain not found' });
            return;
        }

        await prisma.$transaction(async (tx) => {
            const deleted = await tx.tenantDomain.deleteMany({
                where: { id: tenantDomain.id, companyId: tenantDomain.companyId },
            });
            if (deleted.count !== 1) throw new Error('DOMAIN_DELETE_RACED');
            await auditCoreAdminMutation(req, {
                action: 'DOMAIN_DELETE',
                companyId: tenantDomain.companyId,
                targetId: tenantDomain.id,
                metadata: { domainId: tenantDomain.id },
                before: { verified: tenantDomain.verified, isPrimary: tenantDomain.isPrimary },
                result: { outcome: 'success' },
            }, tx);
        });

        res.json({ success: true, message: 'Domain deleted' });
    } catch (error) {
        if (error instanceof AdminAuditPersistenceError) {
            respondAdminAuditUnavailable(res);
            return;
        }
        if (!await auditCoreAdminFailure(req, {
            action: 'DOMAIN_DELETE', companyId: req.params.id, targetId: req.params.domainId,
            metadata: { domainId: req.params.domainId },
        }, 'DOMAIN_DELETE_FAILED')) {
            respondAdminAuditUnavailable(res);
            return;
        }
        res.status(500).json({ success: false, error: 'Failed to delete domain' });
    }
});

// ============================================
// AUDIT LOG
// ============================================

// The admin audit log carries admin emails, IPs and action metadata, so it is a
// security record rather than general activity that support staff may read.
router.get('/audit-logs', requireAdminPermission('security.read'), async (req: Request, res: Response) => {
    try {
        const page = Math.max(1, parseInt(req.query.page as string) || 1);
        const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize as string) || 50));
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
router.post('/users', requireAuditedAdminPermission('adminUser.manage', 'ADMIN_USER_CREATE'), requireAuditedAdminStepUp('ADMIN_USER_CREATE'),
    body('email').isEmail().normalizeEmail(),
    body('name').trim().isLength({ min: 2, max: 100 }),
    body('password')
        .isLength({ min: 12 })
        .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
        .custom(isBcryptCompatiblePassword)
        .withMessage('Password must be 12+ characters, at most 72 UTF-8 bytes, with uppercase, lowercase, and a number'),
    body('role').isIn(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT']),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: errors.array() } });
                return;
            }
            const { email, name, password, role } = req.body;
            if (!isBcryptCompatiblePassword(password)) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input' } });
                return;
            }
            const existing = await prisma.adminUser.findUnique({ where: { email } });
            if (existing) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'ADMIN_USER_CREATE', userId: existing.id, targetId: existing.id,
                    metadata: { role },
                }, 'EMAIL_EXISTS')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(409).json({ success: false, error: { code: 'EMAIL_EXISTS', message: 'An admin user with this email already exists' } });
                return;
            }
            const passwordHash = await bcrypt.hash(password, 12);
            const created = await prisma.$transaction(async (tx) => {
                const user = await tx.adminUser.create({
                    data: { email, name, passwordHash, role },
                    select: { id: true, email: true, name: true, role: true, isActive: true, createdAt: true },
                });
                await auditCoreAdminMutation(req, {
                    action: 'ADMIN_USER_CREATE',
                    userId: user.id,
                    targetId: user.id,
                    metadata: { role: user.role },
                    after: { role: user.role, isActive: user.isActive },
                    result: { outcome: 'success' },
                }, tx);
                return user;
            });
            logger.info('Admin user created', { creatorId: req.adminUser!.id, newUserId: created.id, role });
            res.status(201).json({ success: true, data: created });
        } catch (error) {
            logger.error('Failed to create admin user', { error });
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, {
                action: 'ADMIN_USER_CREATE', metadata: { role: req.body.role },
            }, 'ADMIN_USER_CREATE_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to create admin user' } });
        }
    }
);

// PATCH /admin/users/:id — update role / isActive / name (SUPER_ADMIN only)
router.patch('/users/:id',
    requireAuditedAdminPermission('adminUser.manage', 'ADMIN_USER_UPDATE'),
    requireAuditedAdminStepUp('ADMIN_USER_UPDATE'),
    param('id').isUUID(),
    body('role').optional().isIn(['SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT']),
    body('isActive').optional().isBoolean(),
    body('name').optional().trim().isLength({ min: 2, max: 100 }),
    async (req: Request, res: Response) => {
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
                    if (!await auditCoreAdminFailure(req, {
                        action: 'ADMIN_USER_UPDATE', userId: id, targetId: id,
                        metadata: { changedFields: ['role'] },
                    }, 'CANNOT_MODIFY_SELF')) {
                        respondAdminAuditUnavailable(res);
                        return;
                    }
                    res.status(400).json({ success: false, error: { code: 'CANNOT_MODIFY_SELF', message: 'Cannot change your own role' } });
                    return;
                }
                if (isActive === false) {
                    if (!await auditCoreAdminFailure(req, {
                        action: 'ADMIN_USER_UPDATE', userId: id, targetId: id,
                        metadata: { changedFields: ['isActive'] },
                    }, 'CANNOT_MODIFY_SELF')) {
                        respondAdminAuditUnavailable(res);
                        return;
                    }
                    res.status(400).json({ success: false, error: { code: 'CANNOT_MODIFY_SELF', message: 'Cannot deactivate yourself' } });
                    return;
                }
            }

            const target = await prisma.adminUser.findUnique({ where: { id } });
            if (!target) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'ADMIN_USER_UPDATE', userId: id, targetId: id,
                    metadata: {
                        changedFields: ['role', 'isActive', 'name'].filter((key) => req.body[key] !== undefined),
                    },
                }, 'NOT_FOUND')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Admin user not found' } });
                return;
            }

            const changedFields = [
                ...(role !== undefined ? ['role'] : []),
                ...(isActive !== undefined ? ['isActive'] : []),
                ...(name !== undefined ? ['name'] : []),
            ];
            const updated = await prisma.$transaction(async (tx) => {
                const user = await tx.adminUser.update({
                    where: { id },
                    data: {
                        ...(role !== undefined && { role }),
                        ...(isActive !== undefined && { isActive }),
                        ...(name !== undefined && { name }),
                    },
                    select: { id: true, email: true, name: true, role: true, isActive: true, lastLoginAt: true, createdAt: true },
                });
                await auditCoreAdminMutation(req, {
                    action: 'ADMIN_USER_UPDATE',
                    userId: user.id,
                    targetId: user.id,
                    metadata: { changedFields },
                    before: { role: target.role, isActive: target.isActive },
                    after: { role: user.role, isActive: user.isActive },
                    result: { outcome: 'success' },
                }, tx);
                return user;
            });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Failed to update admin user', { error });
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, {
                action: 'ADMIN_USER_UPDATE', userId: req.params.id, targetId: req.params.id,
                metadata: {
                    changedFields: ['role', 'isActive', 'name'].filter((key) => req.body[key] !== undefined),
                },
            }, 'ADMIN_USER_UPDATE_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to update admin user' } });
        }
    }
);

// POST /admin/users/:id/reset-password — generate new password (SUPER_ADMIN only)
router.post('/users/:id/reset-password',
    requireAuditedAdminPermission('adminUser.manage', 'ADMIN_USER_PASSWORD_RESET'),
    requireAuditedAdminStepUp('ADMIN_USER_PASSWORD_RESET'),
    param('id').isUUID(),
    body('newPassword')
        .isLength({ min: 12 })
        .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
        .custom(isBcryptCompatiblePassword),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input' } });
                return;
            }
            const { id } = req.params;
            const { newPassword } = req.body;
            if (!isBcryptCompatiblePassword(newPassword)) {
                res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input' } });
                return;
            }
            const target = await prisma.adminUser.findUnique({ where: { id } });
            if (!target) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'ADMIN_USER_PASSWORD_RESET', userId: id, targetId: id,
                }, 'NOT_FOUND')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Admin user not found' } });
                return;
            }
            const passwordHash = await bcrypt.hash(newPassword, 12);
            const passwordChangedAt = new Date();
            await prisma.$transaction(async (tx) => {
                await tx.adminUser.update({
                    where: { id },
                    data: {
                        passwordHash,
                        passwordChangedAt,
                        securityVersion: { increment: 1 },
                    },
                });
                await tx.adminSession.updateMany({
                    where: { adminUserId: id, revokedAt: null },
                    data: { revokedAt: passwordChangedAt, revokeReason: 'password_reset' },
                });
                await auditCoreAdminMutation(req, {
                    action: 'ADMIN_USER_PASSWORD_RESET',
                    userId: id,
                    targetId: id,
                    metadata: { credentialRotated: true, sessionsRevoked: true },
                    result: { outcome: 'success' },
                }, tx);
            });
            res.json({ success: true, message: 'Password reset successfully' });
        } catch (error) {
            logger.error('Failed to reset admin password', { error });
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, {
                action: 'ADMIN_USER_PASSWORD_RESET', userId: req.params.id, targetId: req.params.id,
            }, 'ADMIN_USER_PASSWORD_RESET_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to reset password' } });
        }
    }
);

// DELETE /admin/users/:id — hard delete (SUPER_ADMIN only, cannot delete self)
router.delete('/users/:id',
    requireAuditedAdminPermission('adminUser.manage', 'ADMIN_USER_DELETE'),
    requireAuditedAdminStepUp('ADMIN_USER_DELETE'),
    param('id').isUUID(),
    async (req: Request, res: Response) => {
        try {
            const { id } = req.params;
            if (id === req.adminUser!.id) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'ADMIN_USER_DELETE', userId: id, targetId: id,
                }, 'CANNOT_DELETE_SELF')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(400).json({ success: false, error: { code: 'CANNOT_DELETE_SELF', message: 'Cannot delete yourself' } });
                return;
            }
            const target = await prisma.adminUser.findUnique({ where: { id } });
            if (!target) {
                if (!await auditCoreAdminFailure(req, {
                    action: 'ADMIN_USER_DELETE', userId: id, targetId: id,
                }, 'NOT_FOUND')) {
                    respondAdminAuditUnavailable(res);
                    return;
                }
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Admin user not found' } });
                return;
            }
            // Audit logs reference admin_users with ON DELETE RESTRICT — soft delete via isActive=false instead
            const updated = await prisma.$transaction(async (tx) => {
                const user = await tx.adminUser.update({
                    where: { id },
                    data: { isActive: false },
                    select: { id: true, email: true, isActive: true },
                });
                await auditCoreAdminMutation(req, {
                    action: 'ADMIN_USER_DELETE',
                    userId: id,
                    targetId: id,
                    before: { isActive: target.isActive },
                    after: { isActive: false },
                    result: { outcome: 'success' },
                }, tx);
                return user;
            });
            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Failed to delete admin user', { error });
            if (error instanceof AdminAuditPersistenceError) {
                respondAdminAuditUnavailable(res);
                return;
            }
            if (!await auditCoreAdminFailure(req, {
                action: 'ADMIN_USER_DELETE', userId: req.params.id, targetId: req.params.id,
            }, 'ADMIN_USER_DELETE_FAILED')) {
                respondAdminAuditUnavailable(res);
                return;
            }
            res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to delete admin user' } });
        }
    }
);


export default router;
