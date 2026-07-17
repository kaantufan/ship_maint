import { AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { hasAdminPermission, type AdminPermission } from '../config/adminPermissions';
import { DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS } from '../middleware/adminAuthorization';
import { HttpError } from '../utils/errors';

export interface AdminMutationAuthorizationContext {
    actorId: string;
    sessionId?: string;
    securityVersion?: number;
}

export interface RevalidatedAdminMutationActor {
    id: string;
    role: AdminRole;
    authLevel: AdminAuthLevel;
}

const ADMIN_MUTATION_ACTOR_SELECT = {
    id: true,
    role: true,
    isActive: true,
    securityVersion: true,
} as const;

/**
 * Serialize a platform mutation against the current admin identity and session.
 * Middleware authorization is only a fast pre-check; this locked revalidation is
 * the authority used by the mutation transaction.
 */
export async function lockAndRevalidateAdminMutationActor(
    tx: any,
    context: AdminMutationAuthorizationContext,
    permission: AdminPermission,
): Promise<RevalidatedAdminMutationActor> {
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "admin_users"
        WHERE "id" = ${context.actorId}
        FOR UPDATE
    `);
    const actor = await tx.adminUser.findUnique({
        where: { id: context.actorId },
        select: ADMIN_MUTATION_ACTOR_SELECT,
    });
    if (
        !actor
        || !actor.isActive
        || (actor.role !== AdminRole.SUPER_ADMIN && actor.role !== AdminRole.PLATFORM_ADMIN)
        || !hasAdminPermission(actor.role, permission)
        || typeof context.securityVersion !== 'number'
        || actor.securityVersion !== context.securityVersion
    ) {
        throw new HttpError(403, 'ADMIN_MUTATION_ACTOR_FORBIDDEN', 'Platform administrator authorization changed');
    }

    if (!context.sessionId) {
        throw new HttpError(403, 'ADMIN_MUTATION_SESSION_INVALID', 'Platform administrator session changed');
    }
    await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "admin_sessions"
        WHERE "id" = ${context.sessionId}
          AND "adminUserId" = ${context.actorId}
        FOR UPDATE
    `);
    const session = await tx.adminSession.findFirst({
        where: { id: context.sessionId, adminUserId: context.actorId },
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
        || session.authLevel !== AdminAuthLevel.PASSWORD_WEBAUTHN
        || !(session.stepUpAt instanceof Date)
        || Number.isNaN(session.stepUpAt.getTime())
        || now - session.stepUpAt.getTime() > DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS
        || !(session.idleExpiresAt instanceof Date)
        || session.idleExpiresAt.getTime() <= now
        || !(session.absoluteExpiresAt instanceof Date)
        || session.absoluteExpiresAt.getTime() <= now
    ) {
        throw new HttpError(403, 'ADMIN_MUTATION_SESSION_INVALID', 'Platform administrator session changed');
    }

    return {
        id: actor.id,
        role: actor.role,
        authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
    };
}
