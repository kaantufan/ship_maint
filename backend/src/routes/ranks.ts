import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateRankCreate, validateRankUpdate} from '../middleware';
import { LogAction, Prisma, UserRole } from '@prisma/client';
import { validateRankLevelCascade, validatePermissionCascade } from '../utils/permissionCascade';
import { invalidateUserCache } from '../middleware/auth';
import { errorResponse } from '../utils/errors';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import {
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';

const router = Router();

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

function rankMutationError(statusCode: number, message: string, code?: string): Error {
    return Object.assign(new Error(message), { statusCode, code });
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
    await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "companies"
        WHERE "id" = ${companyId}
        FOR SHARE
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
    ) throw rankMutationError(403, 'Cannot modify a rank at or above your level', 'RANK_LEVEL_FORBIDDEN');
    if (
        requestedLevel !== undefined
        && !validateRankLevelCascade(
            actor.rank.level,
            actor.rank.maxManageableLevel,
            requestedLevel,
        )
    ) throw rankMutationError(403, 'Cannot set rank level at or above your level', 'RANK_LEVEL_FORBIDDEN');
    if (permissions && permissions.length > 0) {
        const cascade = validatePermissionCascade(actor.rank.permissions, permissions, actor.role);
        if (!cascade.valid) {
            throw rankMutationError(
                403,
                `Cannot assign permissions you don't have: ${cascade.invalidPermissions.join(', ')}`,
                'RANK_PERMISSION_FORBIDDEN',
            );
        }
    }
    if (canApprove === true) {
        throw rankMutationError(403, 'Only administrators can grant approval rights', 'RANK_APPROVAL_ADMIN_ONLY');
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
        } catch (error: any) {
            if (error.statusCode) {
                errorResponse(res, error.statusCode, error.message, error.code);
                return;
            }
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'NAME_ALREADY_EXISTS', message: 'Rank name already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create rank' });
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
            const existing = await db.rank.findFirst({
                where: { id: req.params.id }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Rank not found' });
                return;
            }

            const { name, level, canApprove, permissions } = req.body;

            const authorizationChanged = level !== undefined
                || canApprove !== undefined
                || permissions !== undefined;
            const result = await db.$transaction(async (tx: any) => {
                const actor = await lockAndReloadRankActor(
                    tx,
                    req.user!.companyId,
                    req.user!.id,
                    req.params.id,
                );
                const currentRank = await tx.rank.findFirst({
                    where: { id: req.params.id },
                });
                if (!currentRank) throw rankMutationError(404, 'Rank not found');
                validateRankCascadeForActor(
                    actor,
                    currentRank.level,
                    level,
                    canApprove,
                    permissions,
                );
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
                const affectedUsers = authorizationChanged
                    ? await tx.user.findMany({
                        where: { rankId: req.params.id },
                        select: { id: true },
                    })
                    : [];
                await tx.activityLog.create({
                    data: {
                        action: LogAction.UPDATE,
                        entityType: 'Rank',
                        entityId: rank.id,
                        description: authorizationChanged
                            ? 'Rank authorization policy updated'
                            : 'Rank profile updated',
                        metadata: {
                            changedFields: Object.keys(req.body),
                            affectedUserCount: affectedUsers.length,
                        },
                        userId: actor.id,
                        userNameSnapshot: actor.name,
                        companyId: actor.companyId,
                        ipAddress: req.ip || null,
                    },
                });
                return { rank, affectedUserIds: affectedUsers.map(({ id }: { id: string }) => id) };
            });
            if (authorizationChanged && result.affectedUserIds.length > 0) {
                result.affectedUserIds.forEach(invalidateUserCache);
                disconnectPersonnelSockets(
                    req.user!.companyId,
                    result.affectedUserIds,
                    'rank-authorization-changed',
                );
            }
            res.json({ success: true, data: result.rank });
        } catch (error: any) {
            if (error.statusCode) {
                errorResponse(res, error.statusCode, error.message, error.code);
                return;
            }
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'NAME_ALREADY_EXISTS', message: 'Rank name already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update rank' });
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
                    throw rankMutationError(400, 'Cannot delete: rank is assigned to users', 'RANK_IN_USE');
                }
                await tx.rank.delete({ where: { id: req.params.id } });
            });
            res.json({ success: true, message: 'Rank deleted' });
        } catch (error: any) {
            if (error.statusCode) {
                errorResponse(res, error.statusCode, error.message, error.code);
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to delete rank' });
        }
    }
);

export default router;
