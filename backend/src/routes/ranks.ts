import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateRankCreate, validateRankUpdate} from '../middleware';
import { LogAction, Prisma, UserRole } from '@prisma/client';
import { validateRankLevelCascade, validatePermissionCascade } from '../utils/permissionCascade';
import { invalidateUserCacheAcrossInstances } from '../middleware/auth';
import { disconnectPersonnelSocketsAcrossInstances } from '../socket/socketServer';
import {
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { runUsersAuthorizationMutation } from '../services/authorizationBarrierService';
import { HttpError } from '../utils/errors';

const router = Router();
const RANK_UPDATE_MAX_ATTEMPTS = 3;
const RANK_PROPAGATION_CONCURRENCY = 16;

type RankManagerActor = {
    role: UserRole;
    rank?: { canCreateRanks?: boolean } | null;
};

function isRankAdmin(actor: RankManagerActor): boolean {
    return actor.role === UserRole.ADMIN || actor.role === UserRole.SUPER_ADMIN;
}

function canManageRanks(actor: RankManagerActor): boolean {
    if (isRankAdmin(actor)) return true;
    if (actor.role !== UserRole.MANAGER && actor.role !== UserRole.TECHNICIAN) return false;
    return actor.rank?.canCreateRanks === true;
}

function rankMutationError(
    statusCode: number,
    message: string,
    code = 'RANK_MUTATION_REJECTED',
): HttpError {
    return new HttpError(statusCode, code, message);
}

function rankMembershipChangedError(): HttpError {
    return Object.assign(
        new HttpError(
            409,
            'RANK_MEMBERSHIP_CHANGED',
            'Rank membership changed; retry the update',
        ),
        { retryRankUpdate: true },
    );
}

function isRetryableRankMembershipChange(error: unknown): boolean {
    return (error as { retryRankUpdate?: boolean })?.retryRankUpdate === true;
}

function sortedUniqueIds(ids: string[]): string[] {
    return [...new Set(ids)].sort();
}

function sameIds(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}

async function lockAndReloadRankActor(
    tx: any,
    companyId: string,
    actorId: string,
    targetRankId?: string,
) {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "users"
        WHERE "companyId" = ${companyId}
          AND "id" = ${actorId}
        FOR UPDATE
    `);
    const identity = await tx.user.findFirst({
        where: { id: actorId, _includeDeleted: true },
        select: { rankId: true },
    });
    if (!identity) throw rankMutationError(403, 'Rank actor is no longer active');

    const rankIds = [...new Set([identity.rankId, targetRankId].filter(Boolean) as string[])]
        .sort();
    if (rankIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "ranks"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(rankIds)})
            ORDER BY "id"
            FOR UPDATE
        `);
    }
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "companies"
        WHERE "id" = ${companyId}
        FOR SHARE
    `);
    const actor = await tx.user.findFirst({
        where: { id: actorId, _includeDeleted: true },
        select: {
            ...USER_AUTHORIZATION_STATE_SELECT,
            name: true,
            company: { select: COMPANY_AUTHENTICATION_STATE_SELECT },
        },
    });
    if (
        !actor
        || actor.companyId !== companyId
        || actor.deletedAt !== null
        || !actor.isActive
        || !isUserAuthenticationEligible(actor)
        || !actor.company
        || !isCompanyAuthenticationEligible(actor.company)
    ) {
        throw rankMutationError(403, 'Rank actor authorization changed');
    }
    if (!canManageRanks(actor)) {
        throw rankMutationError(403, 'Insufficient permissions');
    }
    return actor;
}

async function findRankMemberIds(tx: any, companyId: string, rankId: string): Promise<string[]> {
    const members = await tx.user.findMany({
        where: { companyId, rankId },
        select: { id: true },
        orderBy: { id: 'asc' },
    });
    return sortedUniqueIds(members.map(({ id }: { id: string }) => id));
}

async function lockAndReloadRankUpdateContext(
    tx: any,
    companyId: string,
    actorId: string,
    targetRankId: string,
    candidateMemberIds: string[] | null,
) {
    const userIds = sortedUniqueIds([actorId, ...(candidateMemberIds ?? [])]);
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "users"
        WHERE "companyId" = ${companyId}
          AND "id" IN (${Prisma.join(userIds)})
        ORDER BY "id"
        FOR UPDATE
    `);

    const identity = await tx.user.findFirst({
        where: { id: actorId, _includeDeleted: true },
        select: { rankId: true },
    });
    if (!identity) throw rankMutationError(403, 'Rank actor is no longer active');

    const rankIds = sortedUniqueIds(
        [identity.rankId, targetRankId].filter((id): id is string => typeof id === 'string'),
    );
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "ranks"
        WHERE "companyId" = ${companyId}
          AND "id" IN (${Prisma.join(rankIds)})
        ORDER BY "id"
        FOR UPDATE
    `);
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "companies"
        WHERE "id" = ${companyId}
        FOR SHARE
    `);

    const actor = await tx.user.findFirst({
        where: { id: actorId, _includeDeleted: true },
        select: {
            ...USER_AUTHORIZATION_STATE_SELECT,
            name: true,
            company: { select: COMPANY_AUTHENTICATION_STATE_SELECT },
        },
    });
    if (
        !actor
        || actor.companyId !== companyId
        || actor.deletedAt !== null
        || !actor.isActive
        || !isUserAuthenticationEligible(actor)
        || !actor.company
        || !isCompanyAuthenticationEligible(actor.company)
    ) {
        throw rankMutationError(403, 'Rank actor authorization changed');
    }
    if (!canManageRanks(actor)) {
        throw rankMutationError(403, 'Insufficient permissions');
    }

    const currentRank = await tx.rank.findFirst({ where: { id: targetRankId } });
    if (!currentRank) throw rankMutationError(404, 'Rank not found', 'RANK_NOT_FOUND');

    const stableMemberIds = candidateMemberIds === null
        ? []
        : await findRankMemberIds(tx, companyId, targetRankId);
    if (candidateMemberIds !== null && !sameIds(candidateMemberIds, stableMemberIds)) {
        throw rankMembershipChangedError();
    }

    return { actor, currentRank, affectedUserIds: stableMemberIds };
}

async function propagateRankAuthorizationChange(
    companyId: string,
    userIds: string[],
): Promise<void> {
    const outcomes: PromiseSettledResult<void>[] = new Array(userIds.length);
    let nextIndex = 0;
    const worker = async () => {
        while (true) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= userIds.length) return;
            const userId = userIds[index];
            try {
                const effects = await Promise.allSettled([
                    invalidateUserCacheAcrossInstances(userId),
                    disconnectPersonnelSocketsAcrossInstances(
                        companyId,
                        [userId],
                        'rank-authorization-changed',
                    ),
                ]);
                if (effects.some((effect) => effect.status === 'rejected')) {
                    throw new Error(`Rank authorization propagation failed for ${userId}`);
                }
                outcomes[index] = { status: 'fulfilled', value: undefined };
            } catch (reason) {
                outcomes[index] = { status: 'rejected', reason };
            }
        }
    };
    await Promise.all(Array.from(
        { length: Math.min(RANK_PROPAGATION_CONCURRENCY, userIds.length) },
        () => worker(),
    ));
    if (outcomes.some((outcome) => outcome.status === 'rejected')) {
        throw new HttpError(
            503,
            'RANK_AUTHORIZATION_PROPAGATION_FAILED',
            'The rank update committed but realtime authorization propagation is incomplete',
        );
    }
}

type RankOperation = 'create' | 'update' | 'delete';

const RANK_OPERATION_FAILURE_MESSAGES: Record<RankOperation, string> = {
    create: 'Failed to create rank',
    update: 'Failed to update rank',
    delete: 'Failed to delete rank',
};

function isSafeRankHttpError(error: unknown): error is HttpError {
    return error instanceof HttpError
        && Number.isInteger(error.statusCode)
        && error.statusCode >= 400
        && error.statusCode <= 599;
}

function isRankNameConflict(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === 'P2002';
}

function sendRankOperationError(
    res: Response,
    error: unknown,
    operation: RankOperation,
): void {
    if (isSafeRankHttpError(error)) {
        res.status(error.statusCode).json({
            error: {
                code: error.code,
                message: error.message,
            },
        });
        return;
    }
    if (isRankNameConflict(error)) {
        res.status(400).json({
            error: {
                code: 'RANK_NAME_EXISTS',
                message: 'Rank name already exists',
            },
        });
        return;
    }
    res.status(500).json({
        error: {
            code: 'RANK_OPERATION_FAILED',
            message: RANK_OPERATION_FAILURE_MESSAGES[operation],
        },
    });
}

function sendRankUpdateError(res: Response, error: unknown): void {
    sendRankOperationError(res, error, 'update');
}

function validateRankCascadeForActor(
    actor: any,
    targetLevel: number | null,
    requestedLevel: number | undefined,
    canApprove: boolean | undefined,
    permissions: string[] | undefined,
): void {
    if (isRankAdmin(actor)) return;
    if (!actor.rank) throw rankMutationError(403, 'Insufficient permissions');
    if (
        targetLevel !== null
        && !validateRankLevelCascade(
            actor.rank.level,
            actor.rank.maxManageableLevel,
            targetLevel,
        )
    ) throw rankMutationError(403, 'Cannot modify a rank at or above your level');
    if (
        requestedLevel !== undefined
        && !validateRankLevelCascade(
            actor.rank.level,
            actor.rank.maxManageableLevel,
            requestedLevel,
        )
    ) throw rankMutationError(403, 'Cannot set rank level at or above your level');
    if (permissions && permissions.length > 0) {
        const cascade = validatePermissionCascade(actor.rank.permissions, permissions, actor.role);
        if (!cascade.valid) {
            throw rankMutationError(
                403,
                `Cannot assign permissions you don't have: ${cascade.invalidPermissions.join(', ')}`,
            );
        }
    }
    if (canApprove === true) {
        throw rankMutationError(403, 'Only administrators can grant approval rights');
    }
}

// Middleware: administrators or MANAGER/TECHNICIAN rank with canCreateRanks
const canManageRanksMiddleware = (req: any, res: any, next: any): void => {
    if (!req.user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return; }
    if (canManageRanks(req.user)) { next(); return; }
    res.status(403).json({ success: false, error: 'Insufficient permissions' });
};

// List ranks (company-scoped, restricted because the response contains authorization policy)
router.get('/', authenticate, canManageRanksMiddleware, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const ranks = await db.rank.findMany({
            where: {},
            include: {
                _count: { select: { users: true } }
            },
            orderBy: { level: 'asc' }
        });
        res.json({ success: true, data: ranks });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch ranks' });
    }
});

// Create rank (administrator or operational role with canCreateRanks)
router.post('/', authenticate, canManageRanksMiddleware, validateRankCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { name, level, canApprove, permissions, department } = req.body;

            const rank = await db.$transaction(async (tx: any) => {
                const actor = await lockAndReloadRankActor(
                    tx,
                    req.user!.companyId,
                    req.user!.id,
                );
                validateRankCascadeForActor(
                    actor,
                    null,
                    level ?? 0,
                    canApprove,
                    permissions,
                );
                return tx.rank.create({
                    data: {
                        name,
                        level: level || 0,
                        canApprove: canApprove || false,
                        department: department || undefined,
                        permissions: permissions || [],
                        companyId: req.user!.companyId,
                    },
                });
            });
            res.status(201).json({ success: true, data: rank });
        } catch (error: unknown) {
            sendRankOperationError(res, error, 'create');
        }
    }
);

// Update rank (administrator or operational role with canCreateRanks)
router.put('/:id', authenticate, canManageRanksMiddleware, validateRankUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { name, level, canApprove, permissions } = req.body;

            const authorizationChanged = level !== undefined
                || canApprove !== undefined
                || permissions !== undefined;
            let result: { rank: any; affectedUserIds: string[] } | null = null;
            for (let attempt = 1; attempt <= RANK_UPDATE_MAX_ATTEMPTS; attempt += 1) {
                try {
                    result = await runUsersAuthorizationMutation(
                        db,
                        req.user!.companyId,
                        async (tx, beginBarriers) => {
                            const candidateMemberIds = authorizationChanged
                                ? await findRankMemberIds(tx, req.user!.companyId, req.params.id)
                                : null;
                            const {
                                actor,
                                currentRank,
                                affectedUserIds,
                            } = await lockAndReloadRankUpdateContext(
                                tx,
                                req.user!.companyId,
                                req.user!.id,
                                req.params.id,
                                candidateMemberIds,
                            );
                            validateRankCascadeForActor(
                                actor,
                                currentRank.level,
                                level,
                                canApprove,
                                permissions,
                            );

                            if (authorizationChanged && affectedUserIds.length > 0) {
                                await beginBarriers(affectedUserIds);
                            }
                            const rank = await tx.rank.update({
                                where: { id: req.params.id },
                                data: {
                                    ...(name !== undefined && { name }),
                                    ...(level !== undefined && { level }),
                                    ...(canApprove !== undefined && { canApprove }),
                                    ...(permissions !== undefined && { permissions }),
                                    ...(!authorizationChanged && { updatedAt: currentRank.updatedAt }),
                                },
                            });
                            await tx.activityLog.create({
                                data: {
                                    action: LogAction.UPDATE,
                                    entityType: 'Rank',
                                    entityId: rank.id,
                                    description: authorizationChanged
                                        ? 'Rank authorization policy updated'
                                        : 'Rank profile updated',
                                    metadata: {
                                        changedFields: Object.keys(req.body).sort(),
                                        affectedUserCount: affectedUserIds.length,
                                    },
                                    userId: actor.id,
                                    userNameSnapshot: actor.name,
                                    companyId: actor.companyId,
                                    ipAddress: req.ip || null,
                                    eventCode: authorizationChanged
                                        ? 'RANK_AUTHORIZATION_POLICY_UPDATED'
                                        : 'RANK_PROFILE_UPDATED',
                                    category: authorizationChanged ? 'AUTHORIZATION' : 'ADMINISTRATION',
                                    outcome: 'committed',
                                    requestId: req.requestId ?? null,
                                },
                            });
                            return {
                                changedUserIds: authorizationChanged ? affectedUserIds : [],
                                value: { rank, affectedUserIds },
                            };
                        },
                    );
                    break;
                } catch (error) {
                    if (isRetryableRankMembershipChange(error) && attempt < RANK_UPDATE_MAX_ATTEMPTS) {
                        continue;
                    }
                    throw error;
                }
            }
            if (!result) throw rankMembershipChangedError();
            if (authorizationChanged && result.affectedUserIds.length > 0) {
                await propagateRankAuthorizationChange(
                    req.user!.companyId,
                    result.affectedUserIds,
                );
            }
            res.json({ success: true, data: result.rank });
        } catch (error: unknown) {
            sendRankUpdateError(res, error);
        }
    }
);

// Delete rank (admin only — personnel cannot delete ranks)
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            await db.$transaction(async (tx: any) => {
                const actor = await lockAndReloadRankActor(
                    tx,
                    req.user!.companyId,
                    req.user!.id,
                    req.params.id,
                );
                if (!isRankAdmin(actor)) {
                    throw rankMutationError(403, 'Only administrators can delete ranks');
                }
                const existing = await tx.rank.findFirst({
                    where: { id: req.params.id },
                    include: { _count: { select: { users: true } } },
                });
                if (!existing) throw rankMutationError(404, 'Rank not found');
                if (existing._count.users > 0) {
                    throw rankMutationError(400, 'Cannot delete: rank is assigned to users');
                }
                await tx.rank.delete({ where: { id: req.params.id } });
            });
            res.json({ success: true, message: 'Rank deleted' });
        } catch (error: unknown) {
            sendRankOperationError(res, error, 'delete');
        }
    }
);

export default router;
