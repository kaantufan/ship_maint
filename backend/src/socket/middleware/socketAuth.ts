import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from '../../config';
import { getTenantPrisma, type TenantPrismaClient } from '../../config/tenantPrisma';
import { UserRole } from '@prisma/client';
import { authService } from '../../services/authService';
import { isAdminRole, isRoleAtLeast } from '../../config/rbac';
import { resolveWorkOrderParent } from '../../services/facilityScopeService';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import {
    isRedisRevocationStoreAvailable,
    RevocationStoreUnavailableError,
} from '../../services/cacheInvalidator';
import {
    buildUserAuthorizationVersion,
    isCompanyAuthenticationEligible,
    isUserSecurityVersionCurrent,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../../utils/userAuthorizationVersion';

export interface SocketJwtPayload {
    userId: string;
    email: string;
    role: UserRole;
    companyId: string;
    type: 'user';
    godAdminId?: string;
    isGodSession?: boolean;
    authzVersion?: string;
    securityVersion?: number;
    exp: number;
}

/** Signature/claim-only handshake phase; performs no Redis or database I/O. */
export const preverifySocketToken = (token: string): SocketJwtPayload | null => {
    try {
        const decoded = jwt.verify(token, config.jwtSecret, {
            algorithms: ['HS256'],
        }) as SocketJwtPayload;
        if (
            decoded.type !== 'user'
            || typeof decoded.userId !== 'string'
            || typeof decoded.companyId !== 'string'
            || typeof decoded.exp !== 'number'
            || decoded.exp * 1_000 <= Date.now()
        ) return null;
        return decoded;
    } catch {
        return null;
    }
};

export interface SocketAuthData {
    userId: string;
    email: string;
    name: string;
    role: UserRole;
    companyId: string;
    rankId?: string | null;
    isGodSession?: boolean;
    godAdminId?: string;
    sessionType: 'user' | 'impersonation';
    /** SHA-256 only; the bearer token itself is never retained on the socket. */
    accessTokenHash: string;
    /** Absolute JWT expiry in milliseconds; open sockets may not outlive it. */
    expiresAt: number;
    /** Last successful access-token denylist check. */
    revocationCheckedAt: number;
    /** Exact credential/authorization fingerprint also embedded in the JWT. */
    authzVersion: string;
    /** Durable per-user epoch also carried in the access JWT. */
    securityVersion: number;
    /** Wall-clock time after the database authorization snapshot completed. */
    verifiedAt: number;
}

export type SocketSessionIdentity = Pick<
    SocketAuthData,
    'userId' | 'companyId'
> & Partial<Pick<SocketAuthData,
    'isGodSession' | 'godAdminId' | 'sessionType' | 'accessTokenHash'
    | 'expiresAt' | 'revocationCheckedAt'
>>;

export type SocketPrincipalData = Omit<
    SocketAuthData,
    'isGodSession' | 'godAdminId' | 'sessionType' | 'accessTokenHash' | 'expiresAt'
    | 'revocationCheckedAt'
>;

const SOCKET_USER_SELECT = {
    ...USER_AUTHORIZATION_STATE_SELECT,
    name: true,
    company: {
        select: {
            id: true,
            isActive: true,
            status: true,
            subscriptionEndDate: true,
            trialEndsAt: true,
        },
    },
} as const;

function toSocketPrincipal(
    user: any,
    companyId: string,
    now: Date,
): SocketPrincipalData | null {
    if (
        !user
        || !user.isActive
        || user.deletedAt !== null
        || user.companyId !== companyId
        || !isUserAuthenticationEligible(user)
        || !user.company
        || !isCompanyAuthenticationEligible(user.company, now)
    ) return null;

    return {
        userId: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        companyId: user.companyId,
        rankId: user.rankId,
        authzVersion: buildUserAuthorizationVersion(user),
        securityVersion: user.securityVersion,
        verifiedAt: Date.now(),
    };
}

/**
 * Reload the current socket principal from the database. This deliberately
 * bypasses the HTTP auth cache: open sockets need a durable source of truth to
 * reconcile role/activation changes when Redis Pub/Sub delivery is missed.
 */
export const refreshSocketPrincipal = async (
    companyId: string,
    userId: string,
): Promise<SocketPrincipalData | null> => {
    const db = getTenantPrisma(companyId);
    const user = await db.user.findFirst({
        where: { id: userId },
        select: SOCKET_USER_SELECT,
    });

    const now = new Date();
    return toSocketPrincipal(user, companyId, now);
};

/** Batch fallback reconciliation: one tenant query for many open principals. */
export const refreshSocketPrincipals = async (
    companyId: string,
    userIds: string[],
): Promise<Map<string, SocketPrincipalData>> => {
    if (userIds.length === 0) return new Map();
    const db = getTenantPrisma(companyId);
    const users = await db.user.findMany({
        where: { id: { in: [...new Set(userIds)] } },
        select: SOCKET_USER_SELECT,
    });
    const now = new Date();
    const principals = new Map<string, SocketPrincipalData>();
    for (const user of users) {
        const principal = toSocketPrincipal(user, companyId, now);
        if (principal) principals.set(principal.userId, principal);
    }
    return principals;
};

export const refreshSocketUser = async (
    identity: SocketSessionIdentity,
): Promise<SocketAuthData | null> => {
    const principal = await refreshSocketPrincipal(identity.companyId, identity.userId);
    if (!principal) return null;
    return {
        ...principal,
        sessionType: identity.sessionType ?? 'user',
        accessTokenHash: identity.accessTokenHash ?? '',
        expiresAt: identity.expiresAt ?? Number.MAX_SAFE_INTEGER,
        revocationCheckedAt: identity.revocationCheckedAt ?? Date.now(),
        isGodSession: identity.isGodSession,
        godAdminId: identity.godAdminId,
    };
};

export const isSocketSessionRevoked = async (user: SocketAuthData): Promise<boolean> => (
    user.accessTokenHash.length > 0
    && authService.isAccessTokenHashRevokedStrict(user.accessTokenHash)
);

export const isSocketRevocationStoreAvailable = (): boolean => (
    isRedisRevocationStoreAvailable()
);

export const findRevokedSocketTokenHashes = (
    users: SocketAuthData[],
): Promise<Set<string>> => authService.findRevokedAccessTokenHashes(
    users.map(({ accessTokenHash }) => accessTokenHash).filter(Boolean),
);

// Verify JWT token from socket handshake
export const verifySocketToken = async (
    token: string,
    preverified?: SocketJwtPayload,
): Promise<SocketAuthData | null> => {
    try {
        const decoded = preverified ?? preverifySocketToken(token);
        if (!decoded) return null;
        if (await authService.isAccessTokenRevokedStrict(token)) return null;

        const user = await refreshSocketUser({
            userId: decoded.userId,
            companyId: decoded.companyId,
            sessionType: 'user',
            accessTokenHash: crypto.createHash('sha256').update(token).digest('hex'),
            expiresAt: decoded.exp * 1_000,
            revocationCheckedAt: Date.now(),
        });

        if (!user) {
            return null;
        }

        // Missing claims are rejected intentionally. Accepting legacy/handmade
        // tokens here would recreate a revocation bypass; clients refresh their
        // short-lived access token to obtain the exact authorization version.
        if (
            !decoded.authzVersion
            || decoded.authzVersion !== user.authzVersion
            || !isUserSecurityVersionCurrent(decoded.securityVersion, user.securityVersion)
        ) {
            return null;
        }

        return user;
    } catch (error) {
        if (error instanceof RevocationStoreUnavailableError) throw error;
        return null;
    }
};

// Check if user has permission to view work order comments
export const canViewComments = (_user: SocketAuthData): boolean => {
    // All authenticated users can view comments except REQUESTER (who can also view)
    return true;
};

// Check if user can post comments
export const canPostComment = (user: SocketAuthData): boolean => {
    // VIEWER and REQUESTER cannot post comments
    return user.role !== UserRole.VIEWER && user.role !== UserRole.REQUESTER;
};

/** Tenant + facility authorization for work-order realtime rooms. */
export const canAccessWorkOrderRoom = async (
    user: SocketAuthData,
    workOrderId: string
): Promise<boolean> => {
    const scope = await resolveWorkOrderRealtimeScope(user, workOrderId);
    return scope !== null;
};

export interface WorkOrderRealtimeScope {
    companyId: string;
    facilityId: string;
    userId: string;
    workOrderId: string;
}

type WorkOrderAccessTransaction = Omit<
    TenantPrismaClient,
    '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

export type LockedWorkOrderAccess = {
    workOrderId: string;
    facilityId: string;
    actor: {
        id: string;
        name: string;
        role: UserRole;
    };
};

/**
 * Serialize a work-order read/write with the same advisory and row-lock order
 * as the Task 30 execution lifecycle. Authorization is reloaded only after the
 * work order, facility, actor and assignment rows are locked, so a concurrent
 * delete, deactivation, role downgrade or assignment revoke cannot leave a
 * stale authorization gap before the caller's operation.
 */
export async function withLockedWorkOrderAccess<T>(
    user: Pick<SocketAuthData, 'userId' | 'companyId' | 'role'>,
    workOrderId: string,
    minimumRole: UserRole,
    operation: (
        tx: WorkOrderAccessTransaction,
        access: LockedWorkOrderAccess,
    ) => Promise<T>,
): Promise<T> {
    const db = getTenantPrisma(user.companyId);
    return db.$transaction(async (tx) => {
        await tx.$queryRaw`
            SELECT pg_advisory_xact_lock(
                hashtextextended(${user.companyId} || ':work-execution:' || ${workOrderId}, 0)
            )::text AS "lock"
        `;
        await tx.$queryRaw`
            SELECT "id"
            FROM "work_orders"
            WHERE "id" = ${workOrderId}
              AND "companyId" = ${user.companyId}
            FOR UPDATE
        `;
        const workOrder = await tx.workOrder.findFirst({
            where: { id: workOrderId, companyId: user.companyId, deletedAt: null },
            select: { id: true, facilityId: true },
        });
        if (!workOrder?.facilityId) {
            throw new NotFoundError(
                'Work order not found or inaccessible',
                'WORK_ORDER_NOT_FOUND',
            );
        }

        await tx.$queryRaw`
            SELECT "id"
            FROM "facilities"
            WHERE "id" = ${workOrder.facilityId}
              AND "companyId" = ${user.companyId}
            FOR UPDATE
        `;
        const facility = await tx.facility.findFirst({
            where: {
                id: workOrder.facilityId,
                companyId: user.companyId,
                isActive: true,
                deletedAt: null,
            },
            select: { id: true },
        });
        if (!facility) {
            throw new NotFoundError(
                'Work order not found or inaccessible',
                'WORK_ORDER_NOT_FOUND',
            );
        }

        await tx.$queryRaw`
            SELECT "id"
            FROM "users"
            WHERE "id" = ${user.userId}
              AND "companyId" = ${user.companyId}
            FOR UPDATE
        `;
        const actor = await tx.user.findFirst({
            where: {
                id: user.userId,
                companyId: user.companyId,
                status: 'APPROVED',
                isActive: true,
                deletedAt: null,
            },
            select: { id: true, name: true, role: true },
        });
        if (!actor || !isRoleAtLeast(actor.role, minimumRole)) {
            throw new ForbiddenError(
                'Work order comment authorization changed',
                'WORK_ORDER_COMMENT_FORBIDDEN',
            );
        }

        if (!isAdminRole(actor.role)) {
            await tx.$queryRaw`
                SELECT "id"
                FROM "facility_assignments"
                WHERE "companyId" = ${user.companyId}
                  AND "facilityId" = ${workOrder.facilityId}
                  AND "userId" = ${user.userId}
                FOR UPDATE
            `;
            const assignment = await tx.facilityAssignment.findFirst({
                where: {
                    companyId: user.companyId,
                    facilityId: workOrder.facilityId,
                    userId: user.userId,
                },
                select: { id: true },
            });
            if (!assignment) {
                throw new NotFoundError(
                    'Work order not found or inaccessible',
                    'WORK_ORDER_NOT_FOUND',
                );
            }
        }

        return operation(tx, {
            workOrderId: workOrder.id,
            facilityId: workOrder.facilityId,
            actor,
        });
    });
}

/**
 * Resolve the room's complete authorization scope from current tenant data.
 * The room name is never derived from a client-supplied facility snapshot.
 */
export const resolveWorkOrderRealtimeScope = async (
    user: SocketAuthData,
    workOrderId: string,
): Promise<WorkOrderRealtimeScope | null> => {
    const db = getTenantPrisma(user.companyId);
    let workOrder;
    try {
        workOrder = await resolveWorkOrderParent(
            db,
            { id: user.userId, role: user.role, companyId: user.companyId },
            workOrderId,
        );
    } catch {
        return null;
    }

    return {
        companyId: user.companyId,
        facilityId: workOrder.facilityId,
        userId: user.userId,
        workOrderId,
    };
};

// Check if user can delete a comment
export const canDeleteComment = (user: SocketAuthData, commentUserId: string): boolean => {
    // Users can only delete their own comments
    // Admins can delete any comment in their company
    if (user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN) {
        return true;
    }
    return user.userId === commentUserId;
};
