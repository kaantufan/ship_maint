import { Router, Request, Response } from 'express';
import { validationResult, body } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, canManagePersonnelMiddleware } from '../middleware';
import { LogAction, UserRole } from '@prisma/client';
import { canManageTargetUser } from '../utils/permissionCascade';
import { invalidateUserCache } from '../middleware/auth';
import logger from '../config/logger';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import {
    BadRequestError,
    buildErrorResponse,
    ConflictError,
    HttpError,
} from '../utils/errors';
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

// Personnel creation moved to POST /api/tenant-access. Keep this route as an
// explicit compatibility boundary; no validator or terminal business handler
// may run after the retirement response.
router.post('/', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);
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

// Account lifecycle moved to /api/tenant-access. These retired endpoints stay
// mounted so old clients keep getting the explicit FIELD_MOVED_TO_TENANT_ACCESS
// 400 after authentication, never a 404 or a business handler.
router.patch('/:id/approve', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);
router.post('/bulk-approve', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);
router.delete('/:id', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);
router.post('/:id/reset-password', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);
router.post('/:id/resend-confirmation', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);

// Inline edit endpoint - quick field updates
router.patch('/:id/inline', authenticate, canManagePersonnelMiddleware, rejectLegacyTenantAccessPayload,
    body('field').isIn(['name', 'email']),
    body('value').isString().trim(),
    async (req: Request, res: Response) => {
        try {
            if (req.body?.field === 'email') {
                rejectMovedTenantAccessEndpoint(req, res, () => undefined);
                return;
            }
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json(buildErrorResponse('VALIDATION_ERROR', 'Validation failed', errors.array()));
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const actor = toPersonnelActor(req);
            const { id } = req.params;
            // Email changes were rejected above, so the validator leaves only 'name'.
            const { field, value } = req.body as { field: 'name'; value: string };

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
                await updateActivePersonnelRow(tx, id, { name: value }, currentUser.updatedAt);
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
            res.json({ success: true, data: mutationResult.persisted });
        } catch (error) {
            personnelError(res, error, 'PERSONNEL_INLINE_UPDATE_FAILED', 'Failed to update personnel');
        }
    }
);

router.post('/bulk-delete', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);
router.post('/restore', authenticate, canManagePersonnelMiddleware, rejectMovedTenantAccessEndpoint);

export default router;
