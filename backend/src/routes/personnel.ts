import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { validationResult, body } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, canManagePersonnelMiddleware, checkUserLimit } from '../middleware';
import { LogAction, UserRole, UserStatus } from '@prisma/client';
import { generateUsername } from '../utils/usernameGenerator';
import { validateEmailComplete } from '../utils/emailValidation';
import { sendPasswordResetEmail, sendVerificationEmail } from '../services/emailService';
import { canManageTargetUser } from '../utils/permissionCascade';
import { invalidateUserCache } from '../middleware/auth';
import logger from '../config/logger';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { BadRequestError, buildErrorResponse, ConflictError, ForbiddenError, HttpError } from '../utils/errors';
import {
    authorizePersonnelMutation,
    buildPersonnelVisibilityWhere,
    isEmptyPersonnelVisibilityWhere,
    ensureActiveAdminRemains,
    lockAndReloadPersonnelMutationContext,
    PersonnelActor,
    PersonnelMutationField,
    PersonnelRankContext,
    PersonnelTarget,
    revokePersonnelSessions,
    resolveTenantRole,
    validatePersonnelAssignments,
    writePersonnelAudit,
} from '../services/personnelAuthorizationService';
import {
    rejectLegacyTenantAccessPayload,
    rejectMovedTenantAccessEndpoint,
} from '../services/tenantAccessService';
import { nextAuthorizationUpdatedAt } from '../utils/userAuthorizationVersion';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import { safeEmailErrorMetadata } from '../utils/emailSafety';
import { lockAndCheckTenantQuota } from '../services/tenantQuotaService';

const PERSONNEL_RANK_SELECT = {
    id: true,
    level: true,
    maxManageableLevel: true,
    canManagePersonnel: true,
    permissions: true,
    canApprove: true,
    canAssignPermissions: true,
    canCreateRanks: true,
} as const;

async function findPersonnelRank(
    db: any,
    rankId: string | null | undefined,
): Promise<PersonnelRankContext | null | undefined> {
    if (rankId === undefined) return undefined;
    if (rankId === null) return null;
    return db.rank.findFirst({
        where: { id: rankId },
        select: PERSONNEL_RANK_SELECT,
    });
}

function toPersonnelActor(req: Request): PersonnelActor {
    const user = req.user!;
    return {
        id: user.id,
        companyId: user.companyId,
        name: user.name,
        role: user.role,
        rank: user.rank
            ? {
                id: user.rank.id,
                level: user.rank.level,
                maxManageableLevel: user.rank.maxManageableLevel,
                canManagePersonnel: user.rank.canManagePersonnel,
                permissions: user.rank.permissions,
                canApprove: user.rank.canApprove,
                canAssignPermissions: user.rank.canAssignPermissions,
                canCreateRanks: user.rank.canCreateRanks,
            }
            : null,
    };
}

function toPersonnelTarget(user: any): PersonnelTarget {
    return {
        id: user.id,
        companyId: user.companyId,
        role: user.role,
        status: user.status,
        isActive: user.isActive,
        deletedAt: user.deletedAt ?? null,
        rank: user.rank ? { level: user.rank.level } : null,
        facilityIds: user.facilityAssignments
            ? user.facilityAssignments.map((assignment: { facilityId: string }) => assignment.facilityId)
            : undefined,
    };
}

function fieldsPresent(
    payload: Record<string, unknown>,
    fields: PersonnelMutationField[],
): PersonnelMutationField[] {
    return fields.filter((field) => Object.prototype.hasOwnProperty.call(payload, field));
}

function personnelError(
    res: Response,
    error: unknown,
    fallbackCode: string,
    fallbackMessage: string,
): Response {
    if (error instanceof HttpError) {
        return res.status(error.statusCode).json(
            buildErrorResponse(error.code, error.message, error.details),
        );
    }

    logger.error(fallbackMessage, { error });
    return res.status(500).json(buildErrorResponse(fallbackCode, fallbackMessage));
}

async function updateActivePersonnelRow(
    tx: any,
    id: string,
    data: Record<string, unknown>,
    expectedUpdatedAt: Date,
    additionalWhere: Record<string, unknown> = {},
    options: { preserveAuthorizationRevision?: boolean } = {},
): Promise<void> {
    const monotonicData = Object.prototype.hasOwnProperty.call(data, 'updatedAt')
        ? data
        : {
            ...data,
            updatedAt: options.preserveAuthorizationRevision
                ? expectedUpdatedAt
                : nextAuthorizationUpdatedAt(expectedUpdatedAt),
        };
    const result = await tx.user.updateMany({
        where: { id, deletedAt: null, updatedAt: expectedUpdatedAt, ...additionalWhere },
        data: monotonicData,
    });
    if (result.count !== 1) {
        throw new ConflictError(
            'Personnel state changed; reload and retry',
            'PERSONNEL_STATE_CHANGED',
        );
    }
}

const router = Router();

/**
 * Operational personnel screens may expose responsibility context to a rank
 * manager, but never tenant-account security metadata. Access role, email,
 * activation, verification and username remain exclusively on /tenant-access.
 */
function redactOperationalPersonnel(user: any): Record<string, unknown> {
    return {
        id: user.id,
        name: user.name,
        rankId: user.rankId ?? null,
        rank: user.rank
            ? { id: user.rank.id, name: user.rank.name }
            : null,
        facilityAssignments: user.facilityAssignments ?? [],
        partAssignments: user.partAssignments ?? [],
        maintenanceRecords: user.maintenanceRecords ?? [],
    };
}

// List all personnel in company
// ADMIN sees all; personnel with canManagePersonnel sees only manageable ranks
router.get('/', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);

        const whereClause = await buildPersonnelVisibilityWhere(db, toPersonnelActor(req));
        if (!whereClause) {
            res.status(403).json(buildErrorResponse(
                'PERSONNEL_RANK_FORBIDDEN',
                'Cannot view personnel accounts',
            ));
            return;
        }
        if (isEmptyPersonnelVisibilityWhere(whereClause)) {
            res.json({ success: true, data: [] });
            return;
        }

        const users = await db.user.findMany({
            where: whereClause,
            select: {
                id: true,
                email: true,
                username: true,
                name: true,
                role: true,
                status: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                isActive: true,
                emailVerified: true,
                createdAt: true,
                facilityAssignments: {
                    include: {
                        facility: { select: { id: true, name: true } }
                    }
                },
                partAssignments: {
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                }
            },
            orderBy: { name: 'asc' }
        });

        const actorIsTenantAdmin = req.user!.role === UserRole.ADMIN
            || req.user!.role === UserRole.SUPER_ADMIN;
        res.json({
            success: true,
            data: actorIsTenantAdmin
                ? users
                : users.map((user: any) => redactOperationalPersonnel(user)),
        });
    } catch (error) {
        logger.error('Error fetching personnel', { error });
        res.status(500).json(buildErrorResponse(
            'PERSONNEL_FETCH_FAILED',
            'Failed to fetch personnel',
        ));
    }
});

// Get single personnel detail
router.get('/:id', authenticate, canManagePersonnelMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const actorIsTenantAdmin = req.user!.role === UserRole.ADMIN
            || req.user!.role === UserRole.SUPER_ADMIN;
        const actorFacilityIds = await getAccessibleFacilityIds(db, req.user!);
        const user = await db.user.findFirst({
            where: {
                id: req.params.id,
                role: { not: UserRole.SUPER_ADMIN },
            },
            select: {
                id: true,
                email: true,
                username: true,
                name: true,
                role: true,
                rankId: true,
                rank: { select: { id: true, name: true, level: true, canApprove: true } },
                isActive: true,
                status: true,
                emailVerified: true,
                createdAt: true,
                facilityAssignments: {
                    include: {
                        facility: { select: { id: true, name: true, identifier: true } }
                    }
                },
                partAssignments: {
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                },
                maintenanceRecords: {
                    take: 10,
                    orderBy: { createdAt: 'desc' },
                    ...(actorFacilityIds !== null
                        ? {
                            where: {
                                part: {
                                    system: {
                                        facilityId: { in: actorFacilityIds },
                                    },
                                },
                            },
                        }
                        : {}),
                    include: {
                        part: { select: { id: true, name: true } }
                    }
                }
            }
        });

        if (!user) {
            res.status(404).json({ error: { code: 'PERSONNEL_NOT_FOUND', message: 'Personnel not found' } });
            return;
        }

        if (!actorIsTenantAdmin) {
            if (user.role === UserRole.ADMIN || !user.rank || !canManageTargetUser(req.user!, user.rank.level)) {
                res.status(403).json({
                    error: {
                        code: 'PERSONNEL_RANK_FORBIDDEN',
                        message: 'Cannot view this personnel account',
                    },
                });
                return;
            }
            const actorFacilityIdSet = new Set(actorFacilityIds ?? []);
            const targetFacilityIds = user.facilityAssignments.map((assignment) => (
                assignment.facilityId ?? assignment.facility.id
            ));
            if (
                targetFacilityIds.length === 0
                || targetFacilityIds.some((facilityId) => !actorFacilityIdSet.has(facilityId))
            ) {
                res.status(403).json(buildErrorResponse(
                    'PERSONNEL_FACILITY_SCOPE_FORBIDDEN',
                    'Cannot view personnel outside your facility scope',
                ));
                return;
            }
        }

        res.json({
            success: true,
            data: actorIsTenantAdmin ? user : redactOperationalPersonnel(user),
        });
    } catch {
        res.status(500).json({ error: { code: 'PERSONNEL_FETCH_FAILED', message: 'Failed to fetch personnel' } });
    }
});

// Create or securely restore personnel. Account creation is canonical tenant
// security, so rank managers cannot use this endpoint even when middleware
// grants them operational personnel-management permissions.
router.post('/',
    authenticate,
    canManagePersonnelMiddleware,
    rejectMovedTenantAccessEndpoint,
    checkUserLimit,
    body('name').trim().isLength({ min: 2, max: 100 }),
    body('email').isEmail().normalizeEmail(),
    body('role').optional().isString(),
    body('rankId').optional().isUUID(),
    body('facilityIds').optional().isArray({ max: 100 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('facilityIds.*').optional().isUUID(),
    body('partIds').optional().isArray({ max: 500 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('partIds.*').optional().isUUID(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);
            const { name, email, rankId, facilityIds = [], partIds = [] } = req.body;
            const requestedRole = resolveTenantRole(req.body.role);

            authorizePersonnelMutation(actor, null, {
                operation: 'CREATE',
                fields: ['name', 'email', 'role', 'rankId', 'facilityIds', 'partIds'],
                requestedRole,
            });

            const emailValidation = await validateEmailComplete(email);
            if (!emailValidation.valid) {
                logger.info('Personnel create — email validation failed', {
                    companyId: actor.companyId,
                    reason: emailValidation.reason,
                });
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed'));
                return;
            }

            const existing = await db.user.findFirst({
                where: { email, _includeDeleted: true } as any,
                include: { rank: { select: { level: true } } },
            });
            if (existing && !existing.deletedAt && existing.isActive !== false) {
                logger.info('Personnel create — duplicate email blocked', { companyId: actor.companyId });
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed'));
                return;
            }
            const restorableUser = existing ?? null;

            let requestedRank: PersonnelRankContext | null = null;
            if (rankId) {
                requestedRank = await findPersonnelRank(db, rankId) ?? null;
                if (!requestedRank) {
                    res.status(400).json(buildErrorResponse('INVALID_RANK', 'Invalid personnel rank'));
                    return;
                }
            }

            if (restorableUser) {
                authorizePersonnelMutation(actor, toPersonnelTarget(restorableUser), {
                    operation: 'CREATE',
                    fields: ['name', 'email', 'role', 'rankId', 'facilityIds', 'partIds'],
                    requestedRole,
                    requestedRank,
                });
            }

            const username = await generateUsername(name, actor.companyId, db);
            const verificationToken = crypto.randomBytes(32).toString('hex');
            const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

            const user = await db.$transaction(async (tx: any) => {
                const {
                    actor: currentActor,
                    targets: [currentRestorableUser],
                } = await lockAndReloadPersonnelMutationContext(
                    tx,
                    actor,
                    restorableUser ? [restorableUser.id] : [],
                    rankId ? [rankId] : [],
                );
                const quota = await lockAndCheckTenantQuota(
                    tx,
                    currentActor.companyId,
                    'user',
                );
                if (!quota.allowed) {
                    throw new ForbiddenError(
                        `User limit reached (${quota.max}). Please upgrade your plan.`,
                        'USER_LIMIT_REACHED',
                    );
                }
                const currentRequestedRank = await findPersonnelRank(tx, rankId);
                if (rankId && !currentRequestedRank) {
                    throw new BadRequestError('Invalid personnel rank', 'INVALID_RANK');
                }

                authorizePersonnelMutation(
                    currentActor,
                    currentRestorableUser ? toPersonnelTarget(currentRestorableUser) : null,
                    {
                        operation: 'CREATE',
                        fields: ['name', 'email', 'role', 'rankId', 'facilityIds', 'partIds'],
                        requestedRole,
                        requestedRank: currentRequestedRank ?? null,
                    },
                );

                await validatePersonnelAssignments(tx, currentActor, {
                    facilityIds,
                    partIds,
                    effectiveFacilityIds: facilityIds,
                });

                let persistedUser;

                if (currentRestorableUser) {
                    await tx.facilityAssignment.deleteMany({ where: { userId: currentRestorableUser.id } });
                    await tx.partAssignment.deleteMany({ where: { userId: currentRestorableUser.id } });
                    await revokePersonnelSessions(tx, [currentRestorableUser.id]);

                    const restored = await tx.user.updateMany({
                        where: {
                            id: currentRestorableUser.id,
                            updatedAt: currentRestorableUser.updatedAt,
                            deletedAt: currentRestorableUser.deletedAt,
                        },
                        data: {
                            name,
                            email,
                            username,
                            passwordHash: '',
                            role: requestedRole,
                            status: UserStatus.PENDING,
                            rankId: rankId || null,
                            invitedById: currentActor.id,
                            emailVerified: false,
                            emailVerificationToken: verificationToken,
                            emailVerificationExpires: verificationExpires,
                            passwordResetToken: null,
                            passwordResetExpires: null,
                            isActive: true,
                            deletedAt: null,
                            updatedAt: nextAuthorizationUpdatedAt(currentRestorableUser.updatedAt),
                        },
                    });
                    if (restored.count !== 1) {
                        throw new ConflictError(
                            'Personnel state changed; reload and retry',
                            'PERSONNEL_STATE_CHANGED',
                        );
                    }

                    persistedUser = await tx.user.findFirst({ where: { id: currentRestorableUser.id } });
                    if (!persistedUser) throw new Error('Restored personnel could not be read');
                } else {
                    persistedUser = await tx.user.create({
                        data: {
                            name,
                            email,
                            username,
                            passwordHash: '',
                            role: requestedRole,
                            status: UserStatus.PENDING,
                            rankId: rankId || null,
                            companyId: currentActor.companyId,
                            invitedById: currentActor.id,
                            emailVerified: false,
                            emailVerificationToken: verificationToken,
                            emailVerificationExpires: verificationExpires,
                        },
                    });
                }

                if (facilityIds.length > 0) {
                    await tx.facilityAssignment.createMany({
                        data: facilityIds.map((facilityId: string) => ({
                            userId: persistedUser.id,
                            facilityId,
                            companyId: currentActor.companyId,
                        })),
                    });
                }
                if (partIds.length > 0) {
                    await tx.partAssignment.createMany({
                        data: partIds.map((partId: string) => ({
                            userId: persistedUser.id,
                            partId,
                            companyId: currentActor.companyId,
                        })),
                    });
                }

                await writePersonnelAudit(
                    tx,
                    currentActor,
                    currentRestorableUser ? LogAction.UPDATE : LogAction.CREATE,
                    persistedUser.id,
                    currentRestorableUser ? 'Personnel account restored and reinvited' : 'Personnel account created',
                    {
                        operation: currentRestorableUser ? 'restore-and-reinvite' : 'create',
                        role: requestedRole,
                        rankId: rankId ?? null,
                        facilityIds,
                        partIds,
                    },
                );
                return persistedUser;
            });

            if (restorableUser) {
                invalidateUserCache(restorableUser.id);
                disconnectPersonnelSockets(
                    actor.companyId,
                    [restorableUser.id],
                    'account-restored',
                );
            }

            sendVerificationEmail(email, verificationToken, name).catch((error) => {
                logger.error('Personnel verification email submission failed', {
                    userId: user.id,
                    companyId: actor.companyId,
                    ...safeEmailErrorMetadata(error),
                });
            });

            res.status(201).json({
                success: true,
                data: {
                    id: user.id,
                    name: user.name,
                    email: user.email,
                    username,
                    role: user.role,
                    rankId: user.rankId,
                    status: UserStatus.PENDING,
                    emailVerified: false,
                    message: 'Verification email submission initiated. The user must choose their own password.',
                },
            });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_CREATE_FAILED', 'Failed to create personnel');
        }
    },
);

// Update personnel
router.put('/:id',
    authenticate,
    canManagePersonnelMiddleware,
    rejectLegacyTenantAccessPayload,
    body('name').optional().trim().isLength({ min: 2, max: 100 }),
    body('role').optional().isString(),
    body('rankId').optional({ nullable: true }).isUUID(),
    body('facilityIds').optional().isArray({ max: 100 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('facilityIds.*').optional().isUUID(),
    body('partIds').optional().isArray({ max: 500 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('partIds.*').optional().isUUID(),
    body('isActive').optional().isBoolean(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);

            const existingUser = await db.user.findFirst({
                where: { id: req.params.id },
                include: {
                    rank: { select: { level: true } },
                    facilityAssignments: { select: { facilityId: true } },
                    partAssignments: { select: { partId: true } },
                },
            });

            if (!existingUser) {
                res.status(404).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Personnel not found'));
                return;
            }

            const { name, role, rankId, facilityIds, partIds, isActive } = req.body;
            const mutationFields = fieldsPresent(req.body, [
                'name', 'role', 'rankId', 'facilityIds', 'partIds', 'isActive',
            ]);
            if (mutationFields.length === 0) {
                res.status(400).json(buildErrorResponse('NO_PERSONNEL_CHANGES', 'No personnel changes supplied'));
                return;
            }

            const requestedRole = role === undefined ? undefined : resolveTenantRole(role);
            authorizePersonnelMutation(actor, toPersonnelTarget(existingUser), {
                operation: 'UPDATE',
                fields: mutationFields,
                requestedRole,
            });

            const requestedRank = await findPersonnelRank(db, rankId);
            if (rankId && !requestedRank) {
                res.status(400).json(buildErrorResponse('INVALID_RANK', 'Invalid personnel rank'));
                return;
            }

            await db.$transaction(async (tx: any) => {
                const {
                    actor: currentActor,
                    targets: [currentUser],
                } = await lockAndReloadPersonnelMutationContext(
                    tx,
                    actor,
                    [req.params.id],
                    typeof rankId === 'string' ? [rankId] : [],
                );
                const currentRequestedRank = await findPersonnelRank(tx, rankId);
                if (rankId && !currentRequestedRank) {
                    throw new BadRequestError('Invalid personnel rank', 'INVALID_RANK');
                }

                authorizePersonnelMutation(currentActor, toPersonnelTarget(currentUser), {
                    operation: 'UPDATE',
                    fields: mutationFields,
                    requestedRole,
                    requestedRank: currentRequestedRank,
                });

                if (facilityIds !== undefined || partIds !== undefined) {
                    const effectiveFacilityIds = facilityIds
                        ?? (currentUser.facilityAssignments ?? [])
                            .map((assignment) => assignment.facilityId);
                    const effectivePartIds = partIds
                        ?? (currentUser.partAssignments ?? [])
                            .map((assignment) => assignment.partId);

                    await validatePersonnelAssignments(tx, currentActor, {
                        facilityIds: effectiveFacilityIds,
                        partIds: effectivePartIds,
                        effectiveFacilityIds,
                    });
                }

                await ensureActiveAdminRemains(tx, currentActor.companyId, [currentUser.id], {
                    ...(requestedRole !== undefined ? { role: requestedRole } : {}),
                    ...(isActive !== undefined ? { isActive } : {}),
                });

                const updateData: any = {};
                if (name !== undefined) updateData.name = name;
                if (requestedRole !== undefined) updateData.role = requestedRole;
                if (rankId !== undefined) updateData.rankId = rankId;
                if (isActive !== undefined) {
                    updateData.isActive = isActive;
                    updateData.passwordResetToken = null;
                    updateData.passwordResetExpires = null;
                    updateData.emailVerificationToken = null;
                    updateData.emailVerificationExpires = null;
                }
                if (facilityIds !== undefined || partIds !== undefined) {
                    updateData.updatedAt = nextAuthorizationUpdatedAt(currentUser.updatedAt);
                }

                if (Object.keys(updateData).length > 0) {
                    const authorizationChanged = mutationFields.some((field) => field !== 'name');
                    await updateActivePersonnelRow(
                        tx,
                        req.params.id,
                        updateData,
                        currentUser.updatedAt,
                        {},
                        { preserveAuthorizationRevision: !authorizationChanged },
                    );
                }

                if (
                    requestedRole !== undefined
                    || rankId !== undefined
                    || isActive !== undefined
                ) {
                    await revokePersonnelSessions(tx, [req.params.id]);
                }

                if (facilityIds !== undefined) {
                    await tx.facilityAssignment.deleteMany({ where: { userId: req.params.id } });
                    if (facilityIds.length > 0) {
                        await tx.facilityAssignment.createMany({
                            data: facilityIds.map((facilityId: string) => ({
                                userId: req.params.id,
                                facilityId,
                                companyId: currentActor.companyId,
                            }))
                        });
                    }
                }

                if (partIds !== undefined) {
                    await tx.partAssignment.deleteMany({ where: { userId: req.params.id } });
                    if (partIds.length > 0) {
                        await tx.partAssignment.createMany({
                            data: partIds.map((partId: string) => ({
                                userId: req.params.id,
                                partId,
                                companyId: currentActor.companyId,
                            }))
                        });
                    }
                }

                await writePersonnelAudit(
                    tx,
                    currentActor,
                    LogAction.UPDATE,
                    req.params.id,
                    'Personnel account updated',
                    {
                        changedFields: mutationFields,
                        before: {
                            role: currentUser.role,
                            rankId: currentUser.rankId,
                            isActive: currentUser.isActive,
                        },
                        after: {
                            ...(requestedRole !== undefined ? { role: requestedRole } : {}),
                            ...(rankId !== undefined ? { rankId } : {}),
                            ...(isActive !== undefined ? { isActive } : {}),
                        },
                    },
                );
            });

            // Invalidate the user's cache entry immediately so the role/rank/status
            // change is visible on the next request without waiting for TTL expiry.
            // Also publishes to Redis so other backend instances clear their copy (R3).
            invalidateUserCache(req.params.id);
            if (mutationFields.some((field) => (
                field === 'role'
                || field === 'rankId'
                || field === 'facilityIds'
                || field === 'partIds'
                || field === 'isActive'
            ))) {
                disconnectPersonnelSockets(
                    actor.companyId,
                    [req.params.id],
                    'authorization-changed',
                );
            }

            const updatedUser = await db.user.findFirst({
                where: { id: req.params.id },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    username: true,
                    role: true,
                    rankId: true,
                    rank: { select: { id: true, name: true, level: true, canApprove: true } },
                    isActive: true,
                    status: true,
                    emailVerified: true,
                    facilityAssignments: {
                        include: { facility: { select: { id: true, name: true } } }
                    },
                    partAssignments: {
                        include: { part: { select: { id: true, name: true } } }
                    }
                }
            });

            res.json({ success: true, data: updatedUser });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_UPDATE_FAILED', 'Failed to update personnel');
        }
    }
);

// Approval initiates the existing verified-email + user-chosen-password flow.
// The endpoint never generates, stores or returns a plaintext password.
router.patch('/:id/approve', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const actor = toPersonnelActor(req);
        const existingUser = await db.user.findFirst({
            where: { id: req.params.id },
            include: { rank: { select: { level: true } } },
        });

        if (!existingUser) {
            res.status(404).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Personnel not found'));
            return;
        }

        if (existingUser.status !== UserStatus.PENDING) {
            res.status(409).json(buildErrorResponse(
                'INVALID_PERSONNEL_STATUS',
                'Only pending personnel can start activation',
            ));
            return;
        }

        authorizePersonnelMutation(actor, toPersonnelTarget(existingUser), {
            operation: 'APPROVE',
            fields: ['status', 'isActive', 'emailVerification'],
        });

        const verificationToken = crypto.randomBytes(32).toString('hex');
        const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

        const activationTarget = await db.$transaction(async (tx: any) => {
            const {
                actor: currentActor,
                targets: [currentUser],
            } = await lockAndReloadPersonnelMutationContext(
                tx,
                actor,
                [existingUser.id],
            );
            if (currentUser.status !== UserStatus.PENDING || currentUser.deletedAt !== null) {
                throw new ConflictError(
                    'Personnel state changed; reload and retry',
                    'PERSONNEL_STATE_CHANGED',
                );
            }
            authorizePersonnelMutation(currentActor, toPersonnelTarget(currentUser), {
                operation: 'APPROVE',
                fields: ['status', 'isActive', 'emailVerification'],
            });
            await updateActivePersonnelRow(tx, currentUser.id, {
                status: UserStatus.PENDING,
                emailVerified: false,
                emailVerificationToken: verificationToken,
                emailVerificationExpires: verificationExpires,
                passwordResetToken: null,
                passwordResetExpires: null,
                isActive: true,
            }, currentUser.updatedAt, { status: UserStatus.PENDING });
            await revokePersonnelSessions(tx, [currentUser.id]);
            await writePersonnelAudit(
                tx,
                currentActor,
                LogAction.APPROVE,
                currentUser.id,
                'Personnel activation initiated',
                { flow: 'email-verification-and-user-chosen-password' },
            );
            return currentUser;
        });

        invalidateUserCache(activationTarget.id);
        disconnectPersonnelSockets(actor.companyId, [activationTarget.id], 'activation-restarted');
        sendVerificationEmail(activationTarget.email, verificationToken, activationTarget.name).catch((error) => {
            logger.error('Personnel activation email submission failed', {
                userId: activationTarget.id,
                companyId: actor.companyId,
                ...safeEmailErrorMetadata(error),
            });
        });

        res.json({
            success: true,
            message: 'Activation email submission initiated. The user must verify their email and choose a password.',
        });
    } catch (error) {
        personnelError(res, error, 'PERSONNEL_APPROVAL_FAILED', 'Failed to initiate personnel activation');
    }
});

// Bulk approve pending personnel
router.post('/bulk-approve', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint,
    body('ids').isArray({ min: 1, max: 100 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('ids.*').isUUID(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);
            const ids = req.body.ids as string[];
            if (new Set(ids).size !== ids.length) {
                res.status(400).json(buildErrorResponse('DUPLICATE_PERSONNEL_ID', 'Duplicate personnel IDs are not allowed'));
                return;
            }

            const pendingUsers = await db.user.findMany({
                where: {
                    id: { in: ids },
                    status: UserStatus.PENDING,
                },
                include: { rank: { select: { level: true } } },
            });

            if (pendingUsers.length !== ids.length) {
                res.status(400).json(buildErrorResponse(
                    'PERSONNEL_NOT_FOUND_OR_NOT_PENDING',
                    'Every selected personnel account must exist and be pending',
                ));
                return;
            }

            for (const user of pendingUsers) {
                authorizePersonnelMutation(actor, toPersonnelTarget(user), {
                    operation: 'APPROVE',
                    fields: ['status', 'isActive', 'emailVerification'],
                });
            }

            const invitations = await db.$transaction(async (tx: any) => {
                const {
                    actor: currentActor,
                    targets: currentUsers,
                } = await lockAndReloadPersonnelMutationContext(
                    tx,
                    actor,
                    ids,
                );
                if (currentUsers.some((user) => (
                    user.status !== UserStatus.PENDING || user.deletedAt !== null
                ))) {
                    throw new ConflictError(
                        'Personnel state changed; reload and retry',
                        'PERSONNEL_STATE_CHANGED',
                    );
                }
                for (const user of currentUsers) {
                    authorizePersonnelMutation(currentActor, toPersonnelTarget(user), {
                        operation: 'APPROVE',
                        fields: ['status', 'isActive', 'emailVerification'],
                    });
                }

                const currentInvitations = currentUsers.map((user) => ({
                    user,
                    token: crypto.randomBytes(32).toString('hex'),
                    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
                }));
                for (const invitation of currentInvitations) {
                    await updateActivePersonnelRow(tx, invitation.user.id, {
                        status: UserStatus.PENDING,
                        emailVerified: false,
                        emailVerificationToken: invitation.token,
                        emailVerificationExpires: invitation.expiresAt,
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        isActive: true,
                    }, invitation.user.updatedAt, { status: UserStatus.PENDING });
                    await revokePersonnelSessions(tx, [invitation.user.id]);
                    await writePersonnelAudit(
                        tx,
                        currentActor,
                        LogAction.APPROVE,
                        invitation.user.id,
                        'Personnel activation initiated in bulk',
                        { flow: 'email-verification-and-user-chosen-password' },
                    );
                }
                return currentInvitations;
            });

            for (const invitation of invitations) {
                invalidateUserCache(invitation.user.id);
            }
            disconnectPersonnelSockets(
                actor.companyId,
                invitations.map((invitation) => invitation.user.id),
                'activation-restarted',
            );
            for (const invitation of invitations) {
                sendVerificationEmail(
                    invitation.user.email,
                    invitation.token,
                    invitation.user.name,
                ).catch((error) => {
                    logger.error('Bulk personnel activation email submission failed', {
                        userId: invitation.user.id,
                        companyId: actor.companyId,
                        ...safeEmailErrorMetadata(error),
                    });
                });
            }

            res.json({
                success: true,
                message: `${invitations.length} activation email submissions initiated`,
                data: invitations.map(({ user }) => ({ id: user.id, name: user.name })),
            });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_BULK_APPROVAL_FAILED', 'Failed to initiate personnel activation');
        }
    }
);

// Deactivate personnel (soft delete)
router.delete('/:id', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const actor = toPersonnelActor(req);
        const existingUser = await db.user.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: { rank: { select: { level: true } } },
        });

        if (!existingUser) {
            res.status(404).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Personnel not found'));
            return;
        }

        authorizePersonnelMutation(actor, toPersonnelTarget(existingUser), {
            operation: 'DEACTIVATE',
            fields: ['isActive', 'deletedAt'],
        });

        const deletedAt = new Date();
        await db.$transaction(async (tx: any) => {
            const {
                actor: currentActor,
                targets: [currentUser],
            } = await lockAndReloadPersonnelMutationContext(
                tx,
                actor,
                [existingUser.id],
            );
            if (currentUser.deletedAt !== null) {
                throw new ConflictError(
                    'Personnel state changed; reload and retry',
                    'PERSONNEL_STATE_CHANGED',
                );
            }
            authorizePersonnelMutation(currentActor, toPersonnelTarget(currentUser), {
                operation: 'DEACTIVATE',
                fields: ['isActive', 'deletedAt'],
            });
            await ensureActiveAdminRemains(tx, currentActor.companyId, [currentUser.id], {
                isActive: false,
                deletedAt,
            });
            await updateActivePersonnelRow(
                tx,
                currentUser.id,
                {
                    isActive: false,
                    deletedAt,
                    passwordResetToken: null,
                    passwordResetExpires: null,
                    emailVerificationToken: null,
                    emailVerificationExpires: null,
                },
                currentUser.updatedAt,
            );
            await revokePersonnelSessions(tx, [currentUser.id], deletedAt);
            await writePersonnelAudit(
                tx,
                currentActor,
                LogAction.DELETE,
                currentUser.id,
                'Personnel account deactivated',
                { previousRole: currentUser.role },
            );
        });

        invalidateUserCache(existingUser.id);
        disconnectPersonnelSockets(actor.companyId, [existingUser.id], 'account-deactivated');

        res.json({ success: true, message: 'Personnel deactivated' });
    } catch (error) {
        personnelError(res, error, 'PERSONNEL_DEACTIVATE_FAILED', 'Failed to deactivate personnel');
    }
});

// Initiate the same one-time reset flow used by forgot-password. No temporary
// password is generated, returned, logged or emailed.
router.post('/:id/reset-password', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const actor = toPersonnelActor(req);
        const existingUser = await db.user.findFirst({
            where: { id: req.params.id },
            include: { rank: { select: { level: true } } },
        });

        if (!existingUser) {
            res.status(404).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Personnel not found'));
            return;
        }

        if (!existingUser.isActive) {
            res.status(409).json(buildErrorResponse('PERSONNEL_INACTIVE', 'Cannot reset an inactive personnel account'));
            return;
        }

        authorizePersonnelMutation(actor, toPersonnelTarget(existingUser), {
            operation: 'RESET_PASSWORD',
            fields: ['passwordReset'],
        });

        const resetToken = crypto.randomBytes(32).toString('hex');
        const resetExpires = new Date(Date.now() + 60 * 60 * 1000);

        const resetTarget = await db.$transaction(async (tx: any) => {
            const {
                actor: currentActor,
                targets: [currentUser],
            } = await lockAndReloadPersonnelMutationContext(
                tx,
                actor,
                [existingUser.id],
            );
            if (!currentUser.isActive || currentUser.deletedAt !== null) {
                throw new ConflictError(
                    'Personnel state changed; reload and retry',
                    'PERSONNEL_STATE_CHANGED',
                );
            }
            authorizePersonnelMutation(currentActor, toPersonnelTarget(currentUser), {
                operation: 'RESET_PASSWORD',
                fields: ['passwordReset'],
            });
            await updateActivePersonnelRow(tx, currentUser.id, {
                passwordResetToken: resetToken,
                passwordResetExpires: resetExpires,
            }, currentUser.updatedAt);
            await revokePersonnelSessions(tx, [currentUser.id]);
            await writePersonnelAudit(
                tx,
                currentActor,
                LogAction.UPDATE,
                currentUser.id,
                'Personnel password reset initiated',
                { flow: 'one-time-reset-link', expiresAt: resetExpires },
            );
            return currentUser;
        });

        invalidateUserCache(resetTarget.id);
        disconnectPersonnelSockets(actor.companyId, [resetTarget.id], 'password-reset-required');
        sendPasswordResetEmail(resetTarget.email, resetToken, resetTarget.name).catch((error) => {
            logger.error('Personnel password reset email submission failed', {
                userId: resetTarget.id,
                companyId: actor.companyId,
                ...safeEmailErrorMetadata(error),
            });
        });

        res.json({
            success: true,
            message: 'Password reset email submission initiated. Delivery is not guaranteed.',
        });
    } catch (error) {
        personnelError(res, error, 'PERSONNEL_PASSWORD_RESET_FAILED', 'Failed to initiate password reset');
    }
});

// Resend confirmation email
router.post('/:id/resend-confirmation', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const actor = toPersonnelActor(req);
        const user = await db.user.findFirst({
            where: { id: req.params.id },
            include: { rank: { select: { level: true } } },
        });

        if (!user) {
            res.status(404).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Personnel not found'));
            return;
        }

        if (user.status !== UserStatus.PENDING) {
            res.status(409).json(buildErrorResponse(
                'INVALID_PERSONNEL_STATUS',
                'Confirmation can only be resent for pending personnel',
            ));
            return;
        }

        authorizePersonnelMutation(actor, toPersonnelTarget(user), {
            operation: 'RESEND_CONFIRMATION',
            fields: ['emailVerification'],
        });

        const verificationToken = crypto.randomBytes(32).toString('hex');
        const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

        const confirmationTarget = await db.$transaction(async (tx: any) => {
            const {
                actor: currentActor,
                targets: [currentUser],
            } = await lockAndReloadPersonnelMutationContext(
                tx,
                actor,
                [user.id],
            );
            if (currentUser.status !== UserStatus.PENDING || currentUser.deletedAt !== null) {
                throw new ConflictError(
                    'Personnel state changed; reload and retry',
                    'PERSONNEL_STATE_CHANGED',
                );
            }
            authorizePersonnelMutation(currentActor, toPersonnelTarget(currentUser), {
                operation: 'RESEND_CONFIRMATION',
                fields: ['emailVerification'],
            });
            await updateActivePersonnelRow(tx, currentUser.id, {
                emailVerificationToken: verificationToken,
                emailVerificationExpires: verificationExpires,
            }, currentUser.updatedAt, { status: UserStatus.PENDING });
            await writePersonnelAudit(
                tx,
                currentActor,
                LogAction.UPDATE,
                currentUser.id,
                'Personnel confirmation email submission initiated',
                { expiresAt: verificationExpires },
            );
            return currentUser;
        });

        invalidateUserCache(confirmationTarget.id);
        disconnectPersonnelSockets(
            actor.companyId,
            [confirmationTarget.id],
            'verification-restarted',
        );
        sendVerificationEmail(confirmationTarget.email, verificationToken, confirmationTarget.name).catch((error) => {
            logger.error('Personnel verification email submission failed', {
                userId: confirmationTarget.id,
                companyId: actor.companyId,
                ...safeEmailErrorMetadata(error),
            });
        });

        res.json({
            success: true,
            message: 'Verification email submission initiated'
        });
    } catch (error) {
        personnelError(res, error, 'PERSONNEL_CONFIRMATION_FAILED', 'Failed to resend confirmation email');
    }
});

// Inline edit endpoint - quick field updates
router.patch('/:id/inline', authenticate, canManagePersonnelMiddleware, rejectLegacyTenantAccessPayload,
    body('field').isIn(['name', 'email']),
    body('value').isString().trim(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);
            const { id } = req.params;
            const { field, value } = req.body as { field: 'name' | 'email'; value: string };

            const user = await db.user.findFirst({
                where: { id },
                include: { rank: { select: { level: true } } },
            });

            if (!user) {
                res.status(404).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Personnel not found'));
                return;
            }

            authorizePersonnelMutation(actor, toPersonnelTarget(user), {
                operation: 'INLINE_UPDATE',
                fields: [field],
            });

            if (field === 'email') {
                const emailValidation = await validateEmailComplete(value);
                if (!emailValidation.valid) {
                    res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Invalid email'));
                    return;
                }
                const existing = await db.user.findFirst({
                    where: { email: value, id: { not: id } },
                });
                if (existing) {
                    res.status(409).json(buildErrorResponse('EMAIL_ALREADY_IN_USE', 'Email already in use'));
                    return;
                }
            }

            const emailVerificationToken = field === 'email'
                ? crypto.randomBytes(32).toString('hex')
                : null;
            const emailVerificationExpires = field === 'email'
                ? new Date(Date.now() + 24 * 60 * 60 * 1000)
                : null;

            const mutationResult = await db.$transaction(async (tx: any) => {
                const {
                    actor: currentActor,
                    targets: [currentUser],
                } = await lockAndReloadPersonnelMutationContext(
                    tx,
                    actor,
                    [id],
                );
                authorizePersonnelMutation(currentActor, toPersonnelTarget(currentUser), {
                    operation: 'INLINE_UPDATE',
                    fields: [field],
                });
                if (field === 'email') {
                    const duplicate = await tx.user.findFirst({
                        where: { email: value, id: { not: id } },
                    });
                    if (duplicate) {
                        throw new ConflictError('Email already in use', 'EMAIL_ALREADY_IN_USE');
                    }
                }

                const updateData = field === 'email'
                    ? {
                        email: value,
                        emailVerified: false,
                        emailVerificationToken,
                        emailVerificationExpires,
                        passwordResetToken: null,
                        passwordResetExpires: null,
                    }
                    : { name: value };
                await updateActivePersonnelRow(tx, id, updateData, currentUser.updatedAt);
                const persisted = await tx.user.findFirst({
                    where: { id },
                    select: { id: true, name: true, email: true, updatedAt: true },
                });
                if (!persisted) {
                    throw new ConflictError(
                        'Personnel state changed; reload and retry',
                        'PERSONNEL_STATE_CHANGED',
                    );
                }
                if (field === 'email') await revokePersonnelSessions(tx, [id]);
                await writePersonnelAudit(
                    tx,
                    currentActor,
                    LogAction.UPDATE,
                    id,
                    'Personnel inline field updated',
                    { changedFields: [field] },
                );
                return { persisted, currentUser };
            });

            invalidateUserCache(id);
            if (field === 'email' && emailVerificationToken) {
                disconnectPersonnelSockets(actor.companyId, [id], 'email-verification-required');
                sendVerificationEmail(
                    value,
                    emailVerificationToken,
                    mutationResult.currentUser.name,
                ).catch((error) => {
                    logger.error('Personnel email-change verification submission failed', {
                        userId: id,
                        companyId: actor.companyId,
                        ...safeEmailErrorMetadata(error),
                    });
                });
            }
            res.json({ success: true, data: mutationResult.persisted });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_INLINE_UPDATE_FAILED', 'Failed to update personnel');
        }
    }
);

// Bulk delete personnel
router.post('/bulk-delete', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint,
    body('ids').isArray({ min: 1, max: 100 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('ids.*').isUUID(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);
            const ids = req.body.ids as string[];
            if (new Set(ids).size !== ids.length) {
                res.status(400).json(buildErrorResponse('DUPLICATE_PERSONNEL_ID', 'Duplicate personnel IDs are not allowed'));
                return;
            }

            const users = await db.user.findMany({
                where: { id: { in: ids }, deletedAt: null },
                include: { rank: { select: { level: true } } },
            });

            if (users.length !== ids.length) {
                res.status(400).json(buildErrorResponse('PERSONNEL_NOT_FOUND', 'Some personnel were not found'));
                return;
            }

            for (const user of users) {
                authorizePersonnelMutation(actor, toPersonnelTarget(user), {
                    operation: 'DEACTIVATE',
                    fields: ['isActive', 'deletedAt'],
                });
            }

            const deletedAt = new Date();
            const result = await db.$transaction(async (tx: any) => {
                const {
                    actor: currentActor,
                    targets: currentUsers,
                } = await lockAndReloadPersonnelMutationContext(
                    tx,
                    actor,
                    ids,
                );
                if (currentUsers.some((user) => user.deletedAt !== null)) {
                    throw new ConflictError(
                        'Personnel state changed; reload and retry',
                        'PERSONNEL_STATE_CHANGED',
                    );
                }
                for (const user of currentUsers) {
                    authorizePersonnelMutation(currentActor, toPersonnelTarget(user), {
                        operation: 'DEACTIVATE',
                        fields: ['isActive', 'deletedAt'],
                    });
                }
                await ensureActiveAdminRemains(
                    tx,
                    currentActor.companyId,
                    ids,
                    { isActive: false, deletedAt },
                );
                for (const user of currentUsers) {
                    await updateActivePersonnelRow(tx, user.id, {
                        isActive: false,
                        deletedAt,
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        emailVerificationToken: null,
                        emailVerificationExpires: null,
                    }, user.updatedAt);
                }
                await revokePersonnelSessions(tx, ids, deletedAt);
                for (const user of currentUsers) {
                    await writePersonnelAudit(
                        tx,
                        currentActor,
                        LogAction.DELETE,
                        user.id,
                        'Personnel account deactivated in bulk',
                        { previousRole: user.role },
                    );
                }
                return { count: currentUsers.length };
            });

            ids.forEach(invalidateUserCache);
            disconnectPersonnelSockets(actor.companyId, ids, 'account-deactivated');

            res.json({
                success: true,
                message: `${result.count} personnel deleted`,
                count: result.count
            });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_BULK_DEACTIVATE_FAILED', 'Failed to deactivate personnel');
        }
    }
);

// Restore soft-deleted personnel
router.post('/restore', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint,
    body('ids').isArray({ min: 1, max: 100 })
        .custom((ids: string[]) => new Set(ids).size === ids.length),
    body('ids.*').isUUID(),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);
            const ids = req.body.ids as string[];
            if (new Set(ids).size !== ids.length) {
                res.status(400).json(buildErrorResponse('DUPLICATE_PERSONNEL_ID', 'Duplicate personnel IDs are not allowed'));
                return;
            }

            const users = await db.user.findMany({
                where: {
                    id: { in: ids },
                    deletedAt: { not: null },
                    _includeDeleted: true,
                } as any,
                include: { rank: { select: { level: true } } },
            });

            if (users.length !== ids.length) {
                res.status(400).json(buildErrorResponse(
                    'PERSONNEL_NOT_FOUND_OR_ACTIVE',
                    'Every selected personnel account must exist and be deactivated',
                ));
                return;
            }

            for (const user of users) {
                authorizePersonnelMutation(actor, toPersonnelTarget(user), {
                    operation: 'RESTORE',
                    fields: ['isActive', 'deletedAt'],
                });
            }

            const result = await db.$transaction(async (tx: any) => {
                const {
                    actor: currentActor,
                    targets: currentUsers,
                } = await lockAndReloadPersonnelMutationContext(
                    tx,
                    actor,
                    ids,
                );
                if (currentUsers.some((user) => user.deletedAt === null)) {
                    throw new ConflictError(
                        'Personnel state changed; reload and retry',
                        'PERSONNEL_STATE_CHANGED',
                    );
                }
                for (const user of currentUsers) {
                    authorizePersonnelMutation(currentActor, toPersonnelTarget(user), {
                        operation: 'RESTORE',
                        fields: ['isActive', 'deletedAt'],
                    });
                    const restored = await tx.user.updateMany({
                        where: {
                            id: user.id,
                            updatedAt: user.updatedAt,
                            deletedAt: user.deletedAt,
                        },
                        data: {
                            isActive: true,
                            deletedAt: null,
                            updatedAt: nextAuthorizationUpdatedAt(user.updatedAt),
                            passwordResetToken: null,
                            passwordResetExpires: null,
                            emailVerificationToken: null,
                            emailVerificationExpires: null,
                        },
                    });
                    if (restored.count !== 1) {
                        throw new ConflictError(
                            'Personnel state changed; reload and retry',
                            'PERSONNEL_STATE_CHANGED',
                        );
                    }
                }
                await revokePersonnelSessions(tx, ids);
                for (const user of currentUsers) {
                    await writePersonnelAudit(
                        tx,
                        currentActor,
                        LogAction.UPDATE,
                        user.id,
                        'Personnel account restored',
                        { previousRole: user.role },
                    );
                }
                return { count: currentUsers.length };
            });

            ids.forEach(invalidateUserCache);
            disconnectPersonnelSockets(actor.companyId, ids, 'account-restored');
            res.json({ success: true, message: `${result.count} personnel restored` });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_RESTORE_FAILED', 'Failed to restore personnel');
        }
    }
);

export default router;
