import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { prisma } from '../config/database';
import { AdminRole, UserRole } from '@prisma/client';
import { authService } from '../services/authService';
import {
    ensureUserAuthorizationVersionStrict,
    onRemoteInvalidation,
    publishUserCacheInvalidation,
    RevocationStoreUnavailableError,
} from '../services/cacheInvalidator';
import { requireAdminStepUp as buildRequireAdminStepUp } from './adminAuthorization';

export { requireAdminPermission } from './adminAuthorization';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    buildUserAuthorizationVersion,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { buildErrorResponse } from '../utils/errors';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import { USER_ACCESS_TOKEN_VERIFY_OPTIONS } from '../config/userAccessTokenContract';

// Short-lived user cache to avoid hitting DB on every single API call
//
// L1 cache TTL reduced from 60s → 10s (R3 hardening, V7.2):
// Combined with Redis pub/sub invalidation (see cacheInvalidator.ts), the
// effective stale window on a role/status change is < 10 ms on the local
// instance and < 10 ms on remote instances when Redis is healthy. When Redis
// is unavailable, the stale window degrades to at most 10 seconds (down from
// the previous 60 seconds).
const userCache = new Map<string, { data: any; expiresAt: number }>();
const USER_CACHE_TTL_MS = 10_000; // 10 seconds (was 60s)

// Register the subscriber callback so incoming Redis pub/sub messages from
// other backend instances clear this instance's local cache entry immediately.
// This call is side-effect-free if Redis has not been initialized yet —
// onRemoteInvalidation just stores the callback reference.
onRemoteInvalidation((userId: string) => {
    userCache.delete(userId);
});

function getCachedUser(userId: string) {
    const entry = userCache.get(userId);
    if (entry && entry.expiresAt > Date.now()) return entry.data;
    if (entry) userCache.delete(userId);
    return null;
}

/** @internal Exposed for testing only — clears the in-memory user cache */
export function _clearUserCacheForTesting(): void {
    userCache.clear();
}

/**
 * P3-04 hardening (12 May 2026): production-grade user cache invalidation.
 * R3 hardening (V7.2): now also publishes to Redis pub/sub so ALL backend
 * instances clear their local cache entry within ~10 ms.
 *
 * Call this whenever a user record is mutated (deactivate, role change, rank change)
 * so the change takes effect immediately instead of waiting up to TTL.
 *
 * Wire this into:
 *   - /api/users/:id PUT (role/rank/isActive change)
 *   - /api/admin/users/:id PUT
 *   - /api/personnel deactivate
 *   - /api/auth/logout (already covered by access-token revocation list, but also clear cache)
 *
 * Fallback: if Redis is unavailable, the local Map entry is still deleted
 * immediately. Other instances retain their stale entry until the 10s TTL
 * expires — the same degraded behavior as V7.1.
 */
export function invalidateUserCache(userId: string): void {
    // Always clear local cache first — this instance is immediately up-to-date
    // regardless of Redis availability.
    userCache.delete(userId);

    // Best-effort publish to notify other instances.
    // The returned promise is intentionally not awaited — a Redis failure must
    // never block or throw in the caller's request handler.
    publishUserCacheInvalidation(userId).catch(() => {
        // already logged inside publishUserCacheInvalidation — nothing to do here
    });
}

/**
 * Security-sensitive variant used after authorization mutations. It only
 * resolves when the shared invalidation channel accepted the event; callers
 * can then fail closed instead of reporting a globally effective change while
 * another instance may still hold stale authority.
 */
export async function invalidateUserCacheAcrossInstances(userId: string): Promise<void> {
    userCache.delete(userId);
    const published = await publishUserCacheInvalidation(userId);
    if (!published) {
        throw new Error('Cross-instance user cache invalidation is unavailable');
    }
}

function setCachedUser(userId: string, data: any) {
    userCache.set(userId, { data, expiresAt: Date.now() + USER_CACHE_TTL_MS });
    // Evict stale entries periodically (keep map from growing)
    if (userCache.size > 200) {
        const now = Date.now();
        for (const [key, val] of userCache) {
            if (val.expiresAt < now) userCache.delete(key);
        }
    }
}

// Extend Express Request type to include user and admin
declare global {
    namespace Express {
        interface Request {
            user?: {
                id: string;
                email: string;
                name: string;
                role: UserRole;
                rankId?: string | null;
                rank?: {
                    id: string;
                    name: string;
                    level: number;
                    canApprove: boolean;
                    department: string;
                    permissions: string[];
                    canManagePersonnel: boolean;
                    maxManageableLevel: number | null;
                    canAssignPermissions: boolean;
                    canCreateRanks: boolean;
                } | null;
                companyId: string;
                /** Hash of the authorization state carried by the JWT. */
                authzVersion?: string;
            };
            adminUser?: {
                id: string;
                email: string;
                name: string;
                role: AdminRole;
            };
            isGodSession?: boolean;
            godAdminId?: string;
        }
    }
}

interface JwtPayload {
    userId: string;
    email: string;
    role: UserRole;
    companyId: string;
    type?: 'user' | 'admin' | 'impersonation';
    godAdminId?: string;
    isGodSession?: boolean;
    authzVersion?: string;
    iat?: number;
}

interface AdminJwtPayload {
    adminId: string;
    email: string;
    role: AdminRole;
    type: 'admin';
    sid: string;
    authLevel: 'PASSWORD_TOTP' | 'PASSWORD_WEBAUTHN' | 'RECOVERY';
    securityVersion: number;
}

// Authentication middleware for regular users
export const authenticate = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        // Try cookie first, then Authorization header (for API clients)
        let token = req.cookies?.access_token;
        
        if (!token) {
            const authHeader = req.headers.authorization;
            if (authHeader && authHeader.startsWith('Bearer ')) {
                token = authHeader.substring(7);
            }
        }

        if (!token) {
            res.status(401).json({ success: false, error: 'No token provided' });
            return;
        }

        const decoded = jwt.verify(
            token,
            config.jwtSecret,
            USER_ACCESS_TOKEN_VERIFY_OPTIONS,
        ) as JwtPayload;

        if (decoded.type !== 'user' && decoded.type !== 'impersonation') {
            res.status(401).json(buildErrorResponse(
                'INVALID_TOKEN_TYPE',
                'Invalid token type for this endpoint',
            ));
            return;
        }
        if (
            typeof decoded.userId !== 'string'
            || typeof decoded.companyId !== 'string'
        ) {
            res.status(401).json(buildErrorResponse('INVALID_TOKEN', 'Invalid token claims'));
            return;
        }

        const isGodImpersonation = decoded.type === 'impersonation'
            && decoded.isGodSession === true
            && typeof decoded.godAdminId === 'string'
            && decoded.godAdminId.length > 0;
        if (decoded.type === 'impersonation' && !isGodImpersonation) {
            res.status(401).json(buildErrorResponse('INVALID_TOKEN', 'Invalid impersonation claims'));
            return;
        }

        const accessState = await authService.readAccessTokenAuthorizationGateStrict(
            token,
            decoded.companyId,
            decoded.userId,
        );
        if (accessState.revoked) {
            res.status(401).json(buildErrorResponse('TOKEN_REVOKED', 'Token has been revoked'));
            return;
        }
        if (
            accessState.gate.state === 'blocked'
            || (
                accessState.gate.state === 'version'
                && !isGodImpersonation
                && accessState.gate.version !== decoded.authzVersion
            )
        ) {
            res.status(401).json(buildErrorResponse('AUTHORIZATION_CHANGED', 'Authorization changed; sign in again'));
            return;
        }

        // Detect a currently eligible god (impersonation) session. admin.ts
        // does not yet mint authzVersion, so this narrowly scoped token type
        // is exempt from the regular-user fingerprint comparison below.
        if (isGodImpersonation) {
            if (typeof decoded.iat !== 'number') {
                res.status(401).json(buildErrorResponse('INVALID_TOKEN', 'Invalid impersonation issue time'));
                return;
            }
            const godAdmin = await prisma.adminUser.findUnique({
                where: { id: decoded.godAdminId },
                select: { isActive: true, role: true, updatedAt: true },
            });
            // JWT iat has only second precision. Treat every authorization
            // mutation timestamp inside the issue second as newer; allowing a
            // same-second update creates a deterministic revocation bypass.
            const tokenIssueSecond = decoded.iat * 1_000;
            if (
                !godAdmin
                || !godAdmin.isActive
                || godAdmin.role !== 'PLATFORM_ADMIN'
                || godAdmin.updatedAt.getTime() >= tokenIssueSecond
            ) {
                res.status(401).json(buildErrorResponse(
                    'IMPERSONATION_REVOKED',
                    'Impersonation authorization is no longer valid',
                ));
                return;
            }
            req.isGodSession = true;
            req.godAdminId = decoded.godAdminId;
        }

        // Check in-memory cache first to avoid DB hit on every request
        // A missing durable marker may follow Redis restart/eviction. Never
        // seed it from L1: that cache can predate an authorization mutation.
        let user = accessState.gate.state === 'missing'
            ? undefined
            : getCachedUser(decoded.userId);
        if (!user) {
            const db = getTenantPrisma(decoded.companyId);
            const current = await db.user.findFirst({
                where: { id: decoded.userId },
                select: {
                    ...USER_AUTHORIZATION_STATE_SELECT,
                    name: true,
                    rank: {
                        select: {
                            id: true,
                            name: true,
                            level: true,
                            canApprove: true,
                            department: true,
                            permissions: true,
                            canManagePersonnel: true,
                            maxManageableLevel: true,
                            canAssignPermissions: true,
                            canCreateRanks: true,
                            updatedAt: true,
                        }
                    },
                    company: {
                        select: {
                            isActive: true,
                            status: true,
                            subscriptionEndDate: true,
                            trialEndsAt: true,
                        },
                    },
                }
            });

            if (current) {
                const authzVersion = buildUserAuthorizationVersion(current);
                const { passwordHash: _passwordHash, updatedAt: _updatedAt, company, ...safeUser } = current;
                void _passwordHash;
                void _updatedAt;
                user = { ...safeUser, company, authzVersion };
                setCachedUser(decoded.userId, user);
            }
        }

        const now = new Date();
        if (
            !user
            || !user.isActive
            || user.deletedAt !== null
            || !isUserAuthenticationEligible(user)
            || !user.company
            || !isCompanyAuthenticationEligible(user.company, now)
        ) {
            res.status(401).json(buildErrorResponse(
                'ACCOUNT_NOT_ELIGIBLE',
                'User or tenant account is not eligible for authentication',
            ));
            return;
        }


        const authorizationGateCurrent = accessState.gate.state === 'missing'
            ? await ensureUserAuthorizationVersionStrict(decoded.companyId, decoded.userId, user.authzVersion)
            : accessState.gate.state === 'version' && accessState.gate.version === user.authzVersion;
        if (!authorizationGateCurrent) {
            res.status(401).json(buildErrorResponse('AUTHORIZATION_CHANGED', 'Authorization changed; sign in again'));
            return;
        }

        if (
            !isGodImpersonation
            && (!decoded.authzVersion || decoded.authzVersion !== user.authzVersion)
        ) {
            res.status(401).json(buildErrorResponse(
                'AUTHORIZATION_CHANGED',
                'Authorization changed; sign in again',
            ));
            return;
        }

        // CRITICAL: Tenant-Token Cross-Validation
        // God sessions bypass tenant-token cross-validation (they impersonate across tenants)
        if (!req.isGodSession && req.tenantId && user.companyId !== req.tenantId) {
            res.status(403).json(buildErrorResponse(
                'TENANT_TOKEN_MISMATCH',
                'Access denied: token does not match this domain',
            ));
            return;
        }

        req.user = user;
        next();
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            res.status(401).json({ success: false, error: 'Token expired' });
            return;
        }
        if (error instanceof jwt.JsonWebTokenError) {
            res.status(401).json({ success: false, error: 'Invalid token' });
            return;
        }
        if (error instanceof RevocationStoreUnavailableError) {
            res.status(503).json(buildErrorResponse(
                'AUTHORIZATION_STORE_UNAVAILABLE',
                'Authorization verification is temporarily unavailable',
            ));
            return;
        }
        res.status(500).json({ success: false, error: 'Authentication failed' });
    }
};

// Authentication middleware for platform admin
export const authenticateAdmin = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        const authHeader = req.headers.authorization;
        const token = req.cookies?.admin_access_token ||
            (authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : undefined);

        if (!token) {
            res.status(401).json({ success: false, error: 'No token provided' });
            return;
        }

        if (!config.adminJwtSecret) {
            res.status(503).json({ success: false, error: 'Admin authentication is not configured' });
            return;
        }

        const decoded = jwt.verify(token, config.adminJwtSecret, {
            algorithms: ['HS256'],
            issuer: 'neryth-admin',
            audience: 'neryth-admin-api',
        }) as AdminJwtPayload;

        // Must be admin type token
        if (decoded.type !== 'admin') {
            res.status(401).json({ success: false, error: 'Invalid token type for admin endpoint' });
            return;
        }

        if (typeof decoded.adminId !== 'string' || typeof decoded.sid !== 'string' ||
            typeof decoded.securityVersion !== 'number' || !decoded.authLevel ||
            !['PASSWORD_TOTP', 'PASSWORD_WEBAUTHN', 'RECOVERY'].includes(decoded.authLevel)) {
            res.status(401).json({ success: false, error: 'Invalid admin session claims' });
            return;
        }

        const { getActiveAdminSession } = await import('../services/adminSessionService');
        const activeSession = await getActiveAdminSession(decoded.sid);
        if (!activeSession || activeSession.adminUserId !== decoded.adminId || activeSession.authLevel !== decoded.authLevel) {
            res.status(401).json({ success: false, error: 'Admin session is inactive' });
            return;
        }

        const adminUser = await prisma.adminUser.findUnique({
            where: { id: decoded.adminId },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                isActive: true,
                securityVersion: true
            }
        });

        if (!adminUser || !adminUser.isActive) {
            res.status(401).json({ success: false, error: 'Admin not found or inactive' });
            return;
        }

        if (adminUser.securityVersion !== decoded.securityVersion) {
            res.status(401).json({ success: false, error: 'Admin session has been invalidated' });
            return;
        }
        req.adminUser = {
            id: adminUser.id,
            email: adminUser.email,
            name: adminUser.name,
            role: adminUser.role,
        };
        req.adminSessionId = decoded.sid;
        req.adminSecurityVersion = decoded.securityVersion;
        req.adminAuthLevel = decoded.authLevel;
        // A normal admin request must never mint fresh step-up trust. Only a
        // passkey login or the dedicated session step-up endpoint persists
        // stepUpAt on the server-side session record.
        req.adminStepUpAt = activeSession.stepUpAt ?? undefined;
        next();
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            res.status(401).json({ success: false, error: 'Token expired' });
            return;
        }
        if (error instanceof jwt.JsonWebTokenError) {
            res.status(401).json({ success: false, error: 'Invalid token' });
            return;
        }
        res.status(500).json({ success: false, error: 'Admin authentication failed' });
    }
};

export const requireAdminStepUp = buildRequireAdminStepUp();

// Authorization middleware factory
export const authorize = (...allowedRoles: UserRole[]) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        if (!allowedRoles.includes(req.user.role)) {
            res.status(403).json({ success: false, error: 'Insufficient permissions' });
            return;
        }

        next();
    };
};

// Helper: check if role is an admin-level role (SUPER_ADMIN or ADMIN)
const isAdminRole = (role: UserRole): boolean => {
    return role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;
};

// Check if user is admin
export const isAdmin = (req: Request): boolean => {
    return req.user ? isAdminRole(req.user.role) : false;
};

// Check if user has approval rights (dynamic rank canApprove or Admin)
export const canApprove = (req: Request): boolean => {
    if (!req.user) return false;
    if (isAdminRole(req.user.role)) return true;
    if (req.user.role === UserRole.MANAGER && req.user.rank?.canApprove) return true;
    if (req.user.role === UserRole.TECHNICIAN && req.user.rank?.canApprove) return true;
    return false;
};

// Permission-based authorization middleware
export const hasPermission = (...requiredPermissions: string[]) => {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        // ADMIN and SUPER_ADMIN have all permissions
        if (isAdminRole(req.user.role)) {
            next();
            return;
        }

        // Ranks may customize technician/manager capabilities, but they must
        // never elevate the two read-only roles into writers. All current
        // hasPermission call sites protect mutation endpoints.
        if (req.user.role === UserRole.VIEWER || req.user.role === UserRole.REQUESTER) {
            res.status(403).json({
                error: {
                    code: 'INSUFFICIENT_ROLE',
                    message: 'This action requires at least TECHNICIAN role',
                },
            });
            return;
        }

        // Check if user's rank has any of the required permissions
        const userPermissions = req.user.rank?.permissions || [];
        const hasAny = requiredPermissions.some(p => userPermissions.includes(p));

        if (!hasAny) {
            res.status(403).json({ success: false, error: 'Insufficient permissions' });
            return;
        }

        next();
    };
};

// Personnel management authorization — ADMIN/SUPER_ADMIN or rank with canManagePersonnel
export const canManagePersonnelMiddleware = (
    req: Request, res: Response, next: NextFunction
): void => {
    if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
    }

    // ADMIN and SUPER_ADMIN always pass
    if (isAdminRole(req.user.role)) {
        next();
        return;
    }

    // TECHNICIAN/MANAGER — rank check
    if ((req.user.role === UserRole.TECHNICIAN || req.user.role === UserRole.MANAGER) && req.user.rank?.canManagePersonnel) {
        next();
        return;
    }

    res.status(403).json({ success: false, error: 'Insufficient permissions' });
};

// Check facility access middleware
export const checkFacilityAccess = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json({ success: false, error: 'Not authenticated' });
            return;
        }

        const facilityId = req.params.facilityId || req.body.facilityId || (req.query.facilityId as string | undefined);

        if (!facilityId) {
            next();
            return;
        }

        // Admin has access to all facilities within their company
        if (isAdminRole(req.user.role)) {
            const facility = await prisma.facility.findFirst({
                where: {
                    id: facilityId,
                    companyId: req.user.companyId
                }
            });

            if (!facility) {
                res.status(403).json({ success: false, error: 'Facility not in your company' });
                return;
            }

            next();
            return;
        }

        // Personnel need explicit facility assignment
        const access = await prisma.facilityAssignment.findUnique({
            where: {
                userId_facilityId: {
                    userId: req.user.id,
                    facilityId: facilityId
                }
            }
        });

        if (!access) {
            res.status(403).json({ success: false, error: 'No access to this facility' });
            return;
        }

        next();
    } catch {
        res.status(500).json({ success: false, error: 'Access check failed' });
    }
};

// Check part access middleware
export const checkPartAccess = async (
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> => {
    try {
        if (!req.user) {
            res.status(401).json({
                error: { code: 'AUTHENTICATION_REQUIRED', message: 'Not authenticated' },
            });
            return;
        }

        const partId = req.params.partId || req.body.partId;

        if (!partId) {
            next();
            return;
        }

        const db = getTenantPrisma(req.user.companyId);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, req.user);
        const part = await db.part.findFirst({
            where: {
                id: partId,
                deletedAt: null,
                system: {
                    deletedAt: null,
                    ...(accessibleFacilityIds !== null
                        ? { facilityId: { in: accessibleFacilityIds } }
                        : {}),
                    facility: { deletedAt: null, isActive: true },
                },
            },
            select: { id: true },
        });

        if (!part) {
            res.status(404).json({
                error: { code: 'PART_NOT_FOUND', message: 'Part not found' },
            });
            return;
        }

        next();
    } catch {
        res.status(500).json({
            error: { code: 'PART_ACCESS_CHECK_FAILED', message: 'Access check failed' },
        });
    }
};
