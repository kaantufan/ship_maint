import { prisma } from '../config/database';
import { config } from '../config';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { LogAction, Prisma, UserRole } from '@prisma/client';
import {
    redisFindRevokedTokens,
    redisSetRevokedToken,
    redisSetRevokedTokenStrict,
    redisIsRevokedToken,
    redisIsRevokedTokenStrict,
    readTokenAndAuthorizationGateStrict,
    type UserAuthorizationGate,
} from './cacheInvalidator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    buildUserAuthorizationVersion,
    COMPANY_AUTHENTICATION_STATE_SELECT,
    isCompanyAuthenticationEligible,
    isUserAuthenticationEligible,
    nextAuthorizationUpdatedAt,
    UserAuthorizationState,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { DeviceInfo, isSameDevice, parseUserAgent } from '../utils/deviceParser';
import { userAccessTokenSignOptions } from '../config/userAccessTokenContract';
import { runUserAuthorizationMutation } from './authorizationBarrierService';

/**
 * Token pair returned after login or refresh.
 */
export interface TokenPair {
    accessToken: string;
    refreshToken: string;
}

export interface DeviceSessionRemovalContext {
    actorUserId?: string;
    ipAddress?: string;
    requestId?: string;
}

export interface LoginSessionResult extends TokenPair {
    isNewDevice: boolean;
    deviceInfo: DeviceInfo;
    user: {
        id: string;
        email: string;
        username: string | null;
        name: string;
        role: UserRole;
        rankId: string | null;
        rank: unknown;
        companyId: string;
        emailVerified: boolean;
        company: {
            id: string;
            name: string;
            terminology: unknown;
        };
    };
}

interface IssuedTokenPair extends TokenPair {
    refreshTokenId: string;
}

interface AccessTokenPayload {
    userId: string;
    email: string;
    role: UserRole;
    companyId: string;
    type: 'user';
    authzVersion: string;
}

// Longer than the browser refresh client's 30s request timeout. A second tab
// may observe the committed DB rotation before the winner's Set-Cookie reaches
// the browser; it must remain retryable throughout that delivery window.
export const REFRESH_ROTATION_RETRY_GRACE_MS = 45_000;
const USER_REFRESH_TOKEN_SECRET_PATTERN = /^[0-9a-f]{128}$/;
const USER_REFRESH_TOKEN_TENANT_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export class RefreshAlreadyRotatedError extends Error {
    readonly code = 'REFRESH_ALREADY_ROTATED';

    constructor() {
        super('Refresh token was already rotated by another request');
        this.name = 'RefreshAlreadyRotatedError';
    }
}

export class DeviceLimitReachedError extends Error {
    readonly code = 'DEVICE_LIMIT_REACHED';

    constructor(readonly maxDevices: number) {
        super(`Active device limit of ${maxDevices} reached`);
        this.name = 'DeviceLimitReachedError';
    }
}

/**
 * Authentication service — handles token lifecycle, refresh, revocation.
 */
export class AuthService {
    /**
     * In-memory access token revocation list. Single-container deployment is
     * sufficient; for multi-instance, swap to Redis SET with TTL.
     * Map<sha256(token), expiresAtMs>
     */
    private revokedAccessTokens = new Map<string, number>();
    private revocationCleanupInterval: NodeJS.Timeout | null = null;

    private createRefreshTokenValue(companyId: string): string {
        return `${companyId}.${crypto.randomBytes(64).toString('hex')}`;
    }

    private parseRefreshTokenValue(refreshTokenValue: string): {
        companyId: string;
        tokenHash: string;
    } | null {
        const separator = refreshTokenValue.indexOf('.');
        if (
            separator <= 0
            || separator !== refreshTokenValue.lastIndexOf('.')
        ) return null;

        const companyId = refreshTokenValue.slice(0, separator);
        const secret = refreshTokenValue.slice(separator + 1);
        if (
            !USER_REFRESH_TOKEN_TENANT_PATTERN.test(companyId)
            || !USER_REFRESH_TOKEN_SECRET_PATTERN.test(secret)
        ) return null;

        return {
            companyId,
            tokenHash: this.hashToken(refreshTokenValue),
        };
    }

    constructor() {
        // Periodic cleanup of expired revocations every 60s — bounds memory growth.
        // Entries naturally expire when the underlying JWT exp passes.
        this.revocationCleanupInterval = setInterval(() => {
            const now = Date.now();
            for (const [key, expiresAt] of this.revokedAccessTokens) {
                if (expiresAt < now) this.revokedAccessTokens.delete(key);
            }
        }, 60_000);
        // Avoid blocking process shutdown
        if (this.revocationCleanupInterval.unref) {
            this.revocationCleanupInterval.unref();
        }
    }

    /**
     * Mark a specific access token as revoked until it naturally expires.
     * Safe to call on already-expired tokens (no-op).
     */
    revokeAccessToken(token: string): void {
        try {
            const decoded = jwt.decode(token) as { exp?: number } | null;
            if (!decoded?.exp) return;
            const expiresAtMs = decoded.exp * 1000;
            if (expiresAtMs <= Date.now()) return; // already expired, no need
            const key = this.hashToken(token);
            this.revokedAccessTokens.set(key, expiresAtMs);
            // #13 — propagate the revocation to all instances via Redis (best-effort;
            // TTL = remaining token lifetime so the key self-expires).
            void redisSetRevokedToken(key, expiresAtMs - Date.now());
        } catch {
            // ignore malformed tokens — they will fail jwt.verify anyway
        }
    }

    /**
     * Logout-only revocation path. The local denylist is updated immediately,
     * but success is reported only after Redis confirms the cross-instance key.
     * Existing best-effort callers keep using revokeAccessToken().
     */
    async revokeAccessTokenStrict(token: string): Promise<boolean> {
        const decoded = jwt.decode(token) as { exp?: number } | null;
        if (!decoded?.exp) return false;
        const expiresAtMs = decoded.exp * 1000;
        const ttlMs = expiresAtMs - Date.now();
        if (ttlMs <= 0) return false;
        const key = this.hashToken(token);
        this.revokedAccessTokens.set(key, expiresAtMs);
        await redisSetRevokedTokenStrict(key, ttlMs);
        return true;
    }

    /**
     * Check whether an access token has been explicitly revoked (e.g. via logout).
     * Now async: L1 is this instance's in-memory list (fast); L2 is Redis, which
     * catches logouts performed on OTHER instances (#13 multi-instance fix).
     */
    async isAccessTokenRevoked(token: string): Promise<boolean> {
        const key = this.hashToken(token);
        return this.isAccessTokenHashRevoked(key);
    }

    /** Check a retained SHA-256 token digest without retaining the bearer. */
    async isAccessTokenHashRevoked(key: string): Promise<boolean> {
        const expiresAt = this.revokedAccessTokens.get(key);
        if (expiresAt) {
            if (expiresAt < Date.now()) {
                this.revokedAccessTokens.delete(key);
            } else {
                return true;
            }
        }
        return redisIsRevokedToken(key);
    }

    async isAccessTokenRevokedStrict(token: string): Promise<boolean> {
        return this.isAccessTokenHashRevokedStrict(this.hashToken(token));
    }

    async isAccessTokenHashRevokedStrict(key: string): Promise<boolean> {
        const expiresAt = this.revokedAccessTokens.get(key);
        if (expiresAt) {
            if (expiresAt < Date.now()) this.revokedAccessTokens.delete(key);
            else return true;
        }
        return redisIsRevokedTokenStrict(key);
    }

    async readAccessTokenAuthorizationGateStrict(
        token: string,
        companyId: string,
        userId: string,
    ): Promise<{ revoked: boolean; gate: UserAuthorizationGate }> {
        const key = this.hashToken(token);
        const expiresAt = this.revokedAccessTokens.get(key);
        if (expiresAt && expiresAt >= Date.now()) {
            return { revoked: true, gate: { state: 'blocked' } };
        }
        if (expiresAt) this.revokedAccessTokens.delete(key);
        return readTokenAndAuthorizationGateStrict(key, companyId, userId);
    }

    async findRevokedAccessTokenHashes(keys: string[]): Promise<Set<string>> {
        const now = Date.now();
        const revoked = new Set<string>();
        const unresolved: string[] = [];
        for (const key of new Set(keys)) {
            const expiresAt = this.revokedAccessTokens.get(key);
            if (expiresAt && expiresAt >= now) revoked.add(key);
            else {
                if (expiresAt) this.revokedAccessTokens.delete(key);
                unresolved.push(key);
            }
        }
        const remote = await redisFindRevokedTokens(unresolved);
        for (const key of remote) revoked.add(key);
        return revoked;
    }

    /** @internal Exposed for testing only */
    _clearAccessTokenRevocationsForTesting(): void {
        this.revokedAccessTokens.clear();
    }

    private async issueTokenPair(
        db: any,
        authorizationState: UserAuthorizationState,
        req?: { ip?: string; headers?: { 'user-agent'?: string } },
    ): Promise<IssuedTokenPair> {
        const authzVersion = buildUserAuthorizationVersion(authorizationState);
        const accessToken = jwt.sign(
            {
                userId: authorizationState.id,
                email: authorizationState.email,
                role: authorizationState.role,
                companyId: authorizationState.companyId,
                type: 'user',
                authzVersion,
            } as AccessTokenPayload,
            config.jwtSecret,
            userAccessTokenSignOptions(config.jwtAccessExpiresIn as any),
        );
        const refreshTokenValue = this.createRefreshTokenValue(authorizationState.companyId);
        const refreshExpiresMs = this.parseDuration(config.jwtRefreshExpiresIn);
        const createdRefreshToken = await db.refreshToken.create({
            data: {
                token: this.hashToken(refreshTokenValue),
                userId: authorizationState.id,
                companyId: authorizationState.companyId,
                expiresAt: new Date(Date.now() + refreshExpiresMs),
                userAgent: req?.headers?.['user-agent'] || null,
                ipAddress: req?.ip || null,
            },
        });
        return {
            accessToken,
            refreshToken: refreshTokenValue,
            refreshTokenId: createdRefreshToken.id,
        };
    }

    /**
     * Generate an access + refresh token pair for a user.
     */
    async generateTokenPair(
        userId: string,
        _email: string,
        _role: UserRole,
        companyId: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } }
    ): Promise<TokenPair> {
        const tenantDb = getTenantPrisma(companyId);
        return tenantDb.$transaction(async (tx: any) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${companyId}
                  AND "id" = ${userId}
                FOR UPDATE
            `);
            const authorizationState = await tx.user.findFirst({
                where: { id: userId },
                select: {
                    ...USER_AUTHORIZATION_STATE_SELECT,
                    username: true,
                    name: true,
                    rank: {
                        select: {
                            ...USER_AUTHORIZATION_STATE_SELECT.rank.select,
                            name: true,
                            department: true,
                        },
                    },
                    company: {
                        select: {
                            ...COMPANY_AUTHENTICATION_STATE_SELECT,
                            id: true,
                            name: true,
                            terminology: true,
                        },
                    },
                },
            });
            if (
                !authorizationState
                || authorizationState.companyId !== companyId
                || !authorizationState.isActive
                || authorizationState.deletedAt !== null
                || !isUserAuthenticationEligible(authorizationState)
                || !isCompanyAuthenticationEligible(authorizationState.company)
            ) {
                throw new Error('User authorization changed before token issuance');
            }
            const issued = await this.issueTokenPair(tx, authorizationState, req);
            return { accessToken: issued.accessToken, refreshToken: issued.refreshToken };
        });
    }

    /**
     * Atomically validate the credential and establish a device-bound login
     * session. The user-row lock serializes password changes, concurrent
     * logins, device-limit checks and refresh-token creation so a token can
     * never be orphaned from device revocation controls.
     */
    async generateLoginSession(
        userId: string,
        companyId: string,
        password: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } },
    ): Promise<LoginSessionResult | null> {
        const tenantDb = getTenantPrisma(companyId);
        const userAgent = req?.headers?.['user-agent'] || '';
        const ipAddress = req?.ip || 'unknown';
        const deviceInfo = parseUserAgent(userAgent);

        return tenantDb.$transaction(async (tx: any) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${companyId}
                  AND "id" = ${userId}
                FOR UPDATE
            `);
            const authorizationState = await tx.user.findFirst({
                where: { id: userId },
                select: {
                    ...USER_AUTHORIZATION_STATE_SELECT,
                    username: true,
                    name: true,
                    rank: {
                        select: {
                            ...USER_AUTHORIZATION_STATE_SELECT.rank.select,
                            name: true,
                            department: true,
                        },
                    },
                    company: {
                        select: {
                            ...COMPANY_AUTHENTICATION_STATE_SELECT,
                            id: true,
                            name: true,
                            terminology: true,
                        },
                    },
                },
            });
            if (
                !authorizationState
                || authorizationState.companyId !== companyId
                || !authorizationState.isActive
                || authorizationState.deletedAt !== null
                || !isUserAuthenticationEligible(authorizationState)
                || !isCompanyAuthenticationEligible(authorizationState.company)
                || !(await bcrypt.compare(password, authorizationState.passwordHash))
            ) return null;

            const sessions = await tx.deviceSession.findMany({
                where: { userId, companyId, isActive: true },
                select: {
                    id: true,
                    userAgent: true,
                    refreshTokenId: true,
                    lastActiveAt: true,
                },
                orderBy: { lastActiveAt: 'desc' },
            });
            const existingSession = sessions.find((session: { userAgent: string }) => (
                isSameDevice(session.userAgent, userAgent)
            ));
            const maxDevices = authorizationState.role === UserRole.ADMIN ? 5 : 3;

            if (!existingSession && sessions.length >= maxDevices) {
                // Never silently evict a device here: its already-issued access
                // JWT and socket would otherwise remain usable until expiry.
                // Explicit removal performs the full authz-version bump and
                // realtime disconnect before a new device may be admitted.
                throw new DeviceLimitReachedError(maxDevices);
            }

            const issued = await this.issueTokenPair(tx, authorizationState, req);
            if (existingSession) {
                if (existingSession.refreshTokenId) {
                    await tx.refreshToken.updateMany({
                        where: {
                            id: existingSession.refreshTokenId,
                            userId,
                            companyId,
                            revokedAt: null,
                        },
                        data: { revokedAt: new Date() },
                    });
                }
                const relinked = await tx.deviceSession.updateMany({
                    where: { id: existingSession.id, userId, companyId, isActive: true },
                    data: {
                        refreshTokenId: issued.refreshTokenId,
                        lastActiveAt: new Date(),
                        lastIpAddress: ipAddress,
                        ipAddress,
                        userAgent,
                        deviceName: deviceInfo.deviceName,
                        deviceType: deviceInfo.deviceType,
                        browser: deviceInfo.browser,
                        os: deviceInfo.os,
                    },
                });
                if (relinked.count !== 1) {
                    throw new Error('Device session changed during login');
                }
            } else {
                await tx.deviceSession.create({
                    data: {
                        userId,
                        companyId,
                        deviceName: deviceInfo.deviceName,
                        deviceType: deviceInfo.deviceType,
                        browser: deviceInfo.browser,
                        os: deviceInfo.os,
                        ipAddress,
                        lastIpAddress: ipAddress,
                        userAgent,
                        refreshTokenId: issued.refreshTokenId,
                    },
                });
            }

            return {
                accessToken: issued.accessToken,
                refreshToken: issued.refreshToken,
                isNewDevice: !existingSession,
                deviceInfo,
                user: {
                    id: authorizationState.id,
                    email: authorizationState.email,
                    username: authorizationState.username,
                    name: authorizationState.name,
                    role: authorizationState.role,
                    rankId: authorizationState.rankId,
                    rank: authorizationState.rank,
                    companyId: authorizationState.companyId,
                    emailVerified: authorizationState.emailVerified,
                    company: {
                        id: authorizationState.company.id,
                        name: authorizationState.company.name,
                        terminology: authorizationState.company.terminology,
                    },
                },
            };
        });
    }

    /**
     * Refresh token rotation — validates old refresh token, issues new pair.
     * The old token is revoked and replaced.
     */
    async refreshTokens(
        refreshTokenValue: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } }
    ): Promise<TokenPair | null> {
        const parsedToken = this.parseRefreshTokenValue(refreshTokenValue);
        if (!parsedToken) return null;
        const { companyId, tokenHash } = parsedToken;
        const tenantDb = getTenantPrisma(companyId);

        const discoveredToken = await tenantDb.refreshToken.findUnique({
            where: { token: tokenHash, companyId },
            select: { id: true, userId: true, companyId: true },
        });
        if (!discoveredToken || discoveredToken.companyId !== companyId) return null;

        return tenantDb.$transaction(async (tx: any) => {
            // Credential changes, logout-all and refresh rotation all lock the
            // same user row first. Whichever wins, the later operation sees
            // the committed token/password state and cannot resurrect a session.
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${discoveredToken.companyId}
                  AND "id" = ${discoveredToken.userId}
                FOR UPDATE
            `);

            const storedToken = await tx.refreshToken.findUnique({
                where: { token: tokenHash, companyId },
            });
            if (
                !storedToken
                || storedToken.id !== discoveredToken.id
                || storedToken.userId !== discoveredToken.userId
                || storedToken.companyId !== discoveredToken.companyId
            ) return null;

            if (storedToken.revokedAt) {
                const withinRetryGrace = Boolean(
                    storedToken.replacedBy
                    && Date.now() - storedToken.revokedAt.getTime()
                        <= REFRESH_ROTATION_RETRY_GRACE_MS
                );
                if (withinRetryGrace && storedToken.replacedBy) {
                    const activeReplacement = await tx.refreshToken.findFirst({
                        where: {
                            token: storedToken.replacedBy,
                            userId: discoveredToken.userId,
                            companyId: discoveredToken.companyId,
                            revokedAt: null,
                            expiresAt: { gt: new Date() },
                            deviceSession: { is: { isActive: true } },
                        },
                        select: { id: true },
                    });
                    if (activeReplacement) {
                        // A concurrent browser tab lost the user-row-serialized
                        // rotation. The shared HttpOnly cookie now contains the
                        // winner's token, so the client can safely retry once.
                        throw new RefreshAlreadyRotatedError();
                    }
                }
                await tx.refreshToken.updateMany({
                    where: {
                        userId: discoveredToken.userId,
                        companyId: discoveredToken.companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: new Date() },
                });
                return null;
            }
            if (storedToken.expiresAt < new Date()) {
                await tx.refreshToken.updateMany({
                    where: { id: storedToken.id, companyId: discoveredToken.companyId, revokedAt: null },
                    data: { revokedAt: new Date() },
                });
                return null;
            }

            const authorizationState = await tx.user.findFirst({
                where: {
                    id: discoveredToken.userId,
                    companyId: discoveredToken.companyId,
                },
                select: {
                    ...USER_AUTHORIZATION_STATE_SELECT,
                    company: { select: COMPANY_AUTHENTICATION_STATE_SELECT },
                },
            });
            if (
                !authorizationState
                || !authorizationState.isActive
                || authorizationState.deletedAt !== null
                || !isUserAuthenticationEligible(authorizationState)
                || !isCompanyAuthenticationEligible(authorizationState.company)
            ) {
                await tx.refreshToken.updateMany({
                    where: {
                        userId: discoveredToken.userId,
                        companyId: discoveredToken.companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: new Date() },
                });
                return null;
            }

            const linkedDevice = await tx.deviceSession.findFirst({
                where: {
                    userId: discoveredToken.userId,
                    companyId: discoveredToken.companyId,
                    refreshTokenId: storedToken.id,
                    isActive: true,
                },
                select: { id: true },
            });
            if (!linkedDevice) {
                await tx.refreshToken.updateMany({
                    where: {
                        id: storedToken.id,
                        userId: discoveredToken.userId,
                        companyId: discoveredToken.companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: new Date() },
                });
                return null;
            }

            const replacementValue = this.createRefreshTokenValue(discoveredToken.companyId);
            const consumed = await tx.refreshToken.updateMany({
                where: {
                    id: storedToken.id,
                    userId: discoveredToken.userId,
                    companyId: discoveredToken.companyId,
                    revokedAt: null,
                },
                data: {
                    revokedAt: new Date(),
                    replacedBy: this.hashToken(replacementValue),
                },
            });
            if (consumed.count !== 1) return null;

            const authzVersion = buildUserAuthorizationVersion(authorizationState);
            const accessToken = jwt.sign(
                {
                    userId: authorizationState.id,
                    email: authorizationState.email,
                    role: authorizationState.role,
                    companyId: authorizationState.companyId,
                    type: 'user',
                    authzVersion,
                } as AccessTokenPayload,
                config.jwtSecret,
                userAccessTokenSignOptions(config.jwtAccessExpiresIn as any),
            );
            const replacement = await tx.refreshToken.create({
                data: {
                    token: this.hashToken(replacementValue),
                    userId: authorizationState.id,
                    companyId: authorizationState.companyId,
                    expiresAt: new Date(Date.now() + this.parseDuration(config.jwtRefreshExpiresIn)),
                    userAgent: req?.headers?.['user-agent'] || null,
                    ipAddress: req?.ip || null,
                },
            });
            const relinked = await tx.deviceSession.updateMany({
                where: {
                    companyId: authorizationState.companyId,
                    refreshTokenId: storedToken.id,
                },
                data: {
                    refreshTokenId: replacement.id,
                    lastActiveAt: new Date(),
                },
            });
            if (relinked.count !== 1) {
                throw new Error('Device session changed during refresh rotation');
            }
            await tx.activityLog.create({
                data: {
                    userId: authorizationState.id,
                    action: LogAction.UPDATE,
                    entityType: 'Session',
                    entityId: linkedDevice.id,
                    description: 'USER_SESSION_REFRESHED',
                    companyId: authorizationState.companyId,
                    ipAddress: req?.ip,
                    eventCode: 'USER_SESSION_REFRESHED',
                    category: 'USER_SESSION',
                    outcome: 'SUCCESS',
                    metadata: { securityEvent: true, deviceSessionId: linkedDevice.id },
                },
            });
            return { accessToken, refreshToken: replacementValue };
        });
    }

    async removeDeviceSession(
        companyId: string,
        userId: string,
        sessionId: string,
        context: DeviceSessionRemovalContext = {},
    ): Promise<boolean> {
        const tenantDb = getTenantPrisma(companyId);
        return runUserAuthorizationMutation(tenantDb, companyId, userId, async (tx, beginBarrier) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${companyId}
                  AND "id" = ${userId}
                FOR UPDATE
            `);
            const session = await tx.deviceSession.findFirst({
                where: { id: sessionId, userId, companyId, isActive: true },
                select: { id: true, refreshTokenId: true },
            });
            if (!session) return { changed: false, value: false };
            const owner = await tx.user.findFirst({
                where: { id: userId, _includeDeleted: true },
                select: { updatedAt: true },
            });
            if (!owner) return { changed: false, value: false };

            await beginBarrier();
            if (session.refreshTokenId) {
                await tx.refreshToken.updateMany({
                    where: {
                        id: session.refreshTokenId,
                        userId,
                        companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: new Date() },
                });
            }
            const removed = await tx.deviceSession.updateMany({
                where: { id: session.id, userId, companyId, isActive: true },
                data: {
                    isActive: false,
                    deleteConfirmToken: null,
                    deleteConfirmExpires: null,
                },
            });
            if (removed.count !== 1) throw new Error('Device session changed during removal');
            const authorizationInvalidated = await tx.user.updateMany({
                where: { id: userId, updatedAt: owner.updatedAt },
                data: { updatedAt: nextAuthorizationUpdatedAt(owner.updatedAt) },
            });
            if (authorizationInvalidated.count !== 1) {
                throw new Error('User authorization changed during device removal');
            }
            await tx.activityLog.create({
                data: {
                    userId: context.actorUserId ?? userId,
                    action: LogAction.DELETE,
                    entityType: 'DeviceSession',
                    entityId: session.id,
                    description: 'DEVICE_SESSION_FORCE_REMOVED',
                    companyId,
                    ipAddress: context.ipAddress,
                    eventCode: 'DEVICE_SESSION_FORCE_REMOVED',
                    category: 'USER_SESSION',
                    requestId: context.requestId,
                    outcome: 'SUCCESS',
                    metadata: {
                        securityEvent: true,
                        actorUserId: context.actorUserId ?? userId,
                        targetUserId: userId,
                        deviceSessionId: session.id,
                        removalSource: 'FORCE',
                    },
                },
            });
            return { changed: true, value: true };
        });
    }

    async confirmDeviceSessionRemoval(
        token: string,
        context: DeviceSessionRemovalContext = {},
    ): Promise<{
        sessionId: string;
        userId: string;
        companyId: string;
    } | null> {
        const discovered = await prisma.deviceSession.findFirst({
            where: {
                deleteConfirmToken: token,
                deleteConfirmExpires: { gt: new Date() },
                isActive: true,
            },
            select: { id: true, userId: true, companyId: true },
        });
        if (!discovered) return null;

        const removed = await this.removeConfirmedDeviceSession(
            discovered.companyId,
            discovered.userId,
            discovered.id,
            token,
            context,
        );
        return removed ? {
            sessionId: discovered.id,
            userId: discovered.userId,
            companyId: discovered.companyId,
        } : null;
    }

    private async removeConfirmedDeviceSession(
        companyId: string,
        userId: string,
        sessionId: string,
        token: string,
        context: DeviceSessionRemovalContext,
    ): Promise<boolean> {
        const tenantDb = getTenantPrisma(companyId);
        return runUserAuthorizationMutation(tenantDb, companyId, userId, async (tx, beginBarrier) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${companyId}
                  AND "id" = ${userId}
                FOR UPDATE
            `);
            const session = await tx.deviceSession.findFirst({
                where: {
                    id: sessionId,
                    userId,
                    companyId,
                    deleteConfirmToken: token,
                    deleteConfirmExpires: { gt: new Date() },
                    isActive: true,
                },
                select: { id: true, refreshTokenId: true },
            });
            if (!session) return { changed: false, value: false };
            const owner = await tx.user.findFirst({
                where: { id: userId, _includeDeleted: true },
                select: { updatedAt: true },
            });
            if (!owner) return { changed: false, value: false };
            await beginBarrier();
            if (session.refreshTokenId) {
                await tx.refreshToken.updateMany({
                    where: {
                        id: session.refreshTokenId,
                        userId,
                        companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: new Date() },
                });
            }
            const removed = await tx.deviceSession.updateMany({
                where: {
                    id: session.id,
                    userId,
                    companyId,
                    deleteConfirmToken: token,
                    isActive: true,
                },
                data: {
                    isActive: false,
                    deleteConfirmToken: null,
                    deleteConfirmExpires: null,
                },
            });
            if (removed.count !== 1) throw new Error('Device session changed during confirmation');
            const authorizationInvalidated = await tx.user.updateMany({
                where: { id: userId, updatedAt: owner.updatedAt },
                data: { updatedAt: nextAuthorizationUpdatedAt(owner.updatedAt) },
            });
            if (authorizationInvalidated.count !== 1) {
                throw new Error('User authorization changed during device removal');
            }
            await tx.activityLog.create({
                data: {
                    userId,
                    action: LogAction.DELETE,
                    entityType: 'DeviceSession',
                    entityId: session.id,
                    description: 'DEVICE_SESSION_CONFIRMATION_REMOVED',
                    companyId,
                    ipAddress: context.ipAddress,
                    eventCode: 'DEVICE_SESSION_CONFIRMATION_REMOVED',
                    category: 'USER_SESSION',
                    requestId: context.requestId,
                    outcome: 'SUCCESS',
                    metadata: {
                        securityEvent: true,
                        targetUserId: userId,
                        deviceSessionId: session.id,
                        removalSource: 'CONFIRMATION',
                    },
                },
            });
            return { changed: true, value: true };
        });
    }

    /**
     * Revoke a single refresh token (logout from one device).
     */
    async revokeToken(refreshTokenValue: string): Promise<boolean> {
        const parsedToken = this.parseRefreshTokenValue(refreshTokenValue);
        if (!parsedToken) return false;
        const { companyId, tokenHash } = parsedToken;
        const tenantDb = getTenantPrisma(companyId);
        const discovered = await tenantDb.refreshToken.findUnique({
            where: { token: tokenHash, companyId },
            select: { id: true, userId: true, companyId: true },
        });
        if (!discovered || discovered.companyId !== companyId) return false;

        const revokedCount = await tenantDb.$transaction(async (tx: any) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${discovered.companyId}
                  AND "id" = ${discovered.userId}
                FOR UPDATE
            `);

            const chainIds: string[] = [];
            let current = await tx.refreshToken.findUnique({
                where: {
                    token: tokenHash,
                    userId: discovered.userId,
                    companyId: discovered.companyId,
                },
            });
            for (let depth = 0; current && depth < 32; depth += 1) {
                if (
                    current.userId !== discovered.userId
                    || current.companyId !== discovered.companyId
                    || chainIds.includes(current.id)
                ) break;
                chainIds.push(current.id);
                if (!current.replacedBy) break;
                current = await tx.refreshToken.findFirst({
                    where: {
                        token: current.replacedBy,
                        userId: discovered.userId,
                        companyId: discovered.companyId,
                    },
                });
            }
            if (chainIds.length === 0) return 0;

            await tx.refreshToken.updateMany({
                where: {
                    id: { in: chainIds },
                    userId: discovered.userId,
                    companyId: discovered.companyId,
                    revokedAt: null,
                },
                data: { revokedAt: new Date() },
            });
            await tx.deviceSession.updateMany({
                where: {
                    companyId: discovered.companyId,
                    refreshTokenId: { in: chainIds },
                    isActive: true,
                },
                data: { isActive: false },
            });
            await tx.activityLog.create({
                data: {
                    userId: discovered.userId,
                    action: LogAction.LOGOUT,
                    entityType: 'Session',
                    description: 'USER_SESSION_REVOKED',
                    companyId: discovered.companyId,
                    eventCode: 'USER_SESSION_REVOKED',
                    category: 'USER_SESSION',
                    outcome: 'SUCCESS',
                    metadata: { securityEvent: true, revokedSessionCount: chainIds.length },
                },
            });
            return chainIds.length;
        });
        if (revokedCount === 0) return false;
        return true;
    }

    /**
     * Record a login attempt for brute-force protection.
     */
    async recordLoginAttempt(
        email: string,
        ipAddress: string,
        success: boolean,
        companyId?: string,
        userAgent?: string
    ): Promise<void> {
        await prisma.loginAttempt.create({
            data: { email, ipAddress, success, companyId, userAgent },
        });
    }

    /**
     * Check if an account is locked due to too many failed attempts.
     * Returns { locked: boolean, retryAfterMs?: number }
     */
    async checkAccountLock(email: string, _ipAddress: string): Promise<{ locked: boolean; retryAfterMs?: number }> {
        const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000);
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

        // Count recent failures for this email
        const recentFailures = await prisma.loginAttempt.count({
            where: {
                email,
                success: false,
                createdAt: { gte: fifteenMinAgo },
            },
        });

        // Progressive lockout:
        // 5+ failures in 15 min → 15 min lockout
        // 10+ failures in 1 hour → 1 hour lockout
        if (recentFailures >= 10) {
            const hourFailures = await prisma.loginAttempt.count({
                where: {
                    email,
                    success: false,
                    createdAt: { gte: oneHourAgo },
                },
            });

            if (hourFailures >= 10) {
                return { locked: true, retryAfterMs: 60 * 60 * 1000 };
            }
        }

        if (recentFailures >= 5) {
            return { locked: true, retryAfterMs: 15 * 60 * 1000 };
        }

        return { locked: false };
    }

    /**
     * Clean up expired refresh tokens (called by scheduled job).
     */
    async cleanupExpiredTokens(): Promise<number> {
        const result = await prisma.refreshToken.deleteMany({
            where: {
                OR: [
                    { expiresAt: { lt: new Date() } },
                    { revokedAt: { not: null } },
                ],
            },
        });
        return result.count;
    }

    /**
     * Clean up old login attempts (called by scheduled job).
     */
    async cleanupOldLoginAttempts(): Promise<number> {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const result = await prisma.loginAttempt.deleteMany({
            where: { createdAt: { lt: thirtyDaysAgo } },
        });
        return result.count;
    }

    // --- Private helpers ---

    private hashToken(token: string): string {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    private parseDuration(duration: string): number {
        const match = duration.match(/^(\d+)(s|m|h|d)$/);
        if (!match) return 7 * 24 * 60 * 60 * 1000; // default 7 days

        const value = parseInt(match[1], 10);
        switch (match[2]) {
            case 's': return value * 1000;
            case 'm': return value * 60 * 1000;
            case 'h': return value * 60 * 60 * 1000;
            case 'd': return value * 24 * 60 * 60 * 1000;
            default: return 7 * 24 * 60 * 60 * 1000;
        }
    }
}

// Singleton
export const authService = new AuthService();
