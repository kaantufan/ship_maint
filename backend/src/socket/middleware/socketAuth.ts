import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from '../../config';
import { getTenantPrisma } from '../../config/tenantPrisma';
import { UserRole } from '@prisma/client';
import { assertWorkOrderAccess } from '../../middleware/facilityAccess';
import { authService } from '../../services/authService';
import {
    ensureUserAuthorizationVersionStrict,
    isRedisRevocationStoreAvailable,
    readTokenAndAuthorizationGateStrict,
    RevocationStoreUnavailableError,
} from '../../services/cacheInvalidator';
import {
    buildUserAuthorizationVersion,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../../utils/userAuthorizationVersion';
import { USER_ACCESS_TOKEN_VERIFY_OPTIONS } from '../../config/userAccessTokenContract';

export interface SocketJwtPayload {
    userId: string;
    email: string;
    role: UserRole;
    companyId: string;
    type: 'user';
    godAdminId?: string;
    isGodSession?: boolean;
    authzVersion?: string;
    exp: number;
}

/** Signature/claim-only handshake phase; performs no Redis or database I/O. */
export const preverifySocketToken = (token: string): SocketJwtPayload | null => {
    try {
        const decoded = jwt.verify(
            token,
            config.jwtSecret,
            USER_ACCESS_TOKEN_VERIFY_OPTIONS,
        ) as SocketJwtPayload;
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

export const isSocketSessionRevoked = async (user: SocketAuthData): Promise<boolean> => {
    if (user.accessTokenHash.length === 0) return true;
    const accessState = await readTokenAndAuthorizationGateStrict(
        user.accessTokenHash,
        user.companyId,
        user.userId,
    );
    if (accessState.revoked || accessState.gate.state === 'blocked') return true;
    // An open socket is not authoritative enough to recreate a missing gate:
    // its snapshot may predate a Redis restart or authorization mutation.
    if (accessState.gate.state === 'missing') return true;
    return accessState.gate.version !== user.authzVersion;
};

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
        const accessState = await authService.readAccessTokenAuthorizationGateStrict(
            token,
            decoded.companyId,
            decoded.userId,
        );
        if (
            accessState.revoked
            || accessState.gate.state === 'blocked'
            || (
                accessState.gate.state === 'version'
                && accessState.gate.version !== decoded.authzVersion
            )
        ) return null;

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
        ) {
            return null;
        }

        const gateCurrent = accessState.gate.state === 'missing'
            ? await ensureUserAuthorizationVersionStrict(decoded.companyId, decoded.userId, user.authzVersion)
            : accessState.gate.state === 'version' && accessState.gate.version === user.authzVersion;
        if (!gateCurrent) return null;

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
): Promise<boolean> => assertWorkOrderAccess(
    { id: user.userId, role: user.role, companyId: user.companyId },
    workOrderId
);

// Check if user can delete a comment
export const canDeleteComment = (user: SocketAuthData, commentUserId: string): boolean => {
    // Users can only delete their own comments
    // Admins can delete any comment in their company
    if (user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN) {
        return true;
    }
    return user.userId === commentUserId;
};
