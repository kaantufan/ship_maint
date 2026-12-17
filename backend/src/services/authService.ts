import { prisma } from '../config/database';
import { config } from '../config';
import jwt, { SignOptions } from 'jsonwebtoken';
import crypto from 'crypto';
import net from 'net';
import bcrypt from 'bcryptjs';
import { Prisma, UserRole } from '@prisma/client';
import {
    redisFindRevokedTokens,
    redisSetRevokedToken,
    redisIsRevokedToken,
    redisIsRevokedTokenStrict,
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
import { DeviceInfo, ipNetwork, isSameDevice, parseUserAgent } from '../utils/deviceParser';
import {
    confirmSecurityEventInTransaction,
    digestSecurityActionToken,
    prepareSecurityAction,
    queueDeviceDeletionConfirmationSecurityEvent,
    queueNewDeviceLoginSecurityEvent,
    SecurityEmailSuppressedError,
    SECURITY_DEVICE_DELETION_CONFIRMATION,
    verifySecurityActionToken,
} from './securityEventOutboxService';
import { isBcryptCompatiblePassword } from '../utils/passwordPolicy';

/**
 * Token pair returned after login or refresh.
 */
export interface TokenPair {
    accessToken: string;
    refreshToken: string;
}

export interface LoginSessionResult extends TokenPair {
    isNewDevice: boolean;
    deviceInfo: DeviceInfo;
    /** A retired dead session could still hold a live access token; the caller must drop the user's sockets. */
    staleDeviceAccessRevoked: boolean;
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
    securityVersion: number;
}

function samePasswordHashDigest(left: string, passwordHash: string): boolean {
    const right = crypto.createHash('sha256').update(passwordHash).digest('hex');
    const leftBytes = Buffer.from(left);
    const rightBytes = Buffer.from(right);
    return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes);
}

// Longer than the browser refresh client's 30s request timeout. A second tab
// may observe the committed DB rotation before the winner's Set-Cookie reaches
// the browser; it must remain retryable throughout that delivery window.
export interface AccountLockResult {
    locked: boolean;
    retryAfterMs?: number;
    /** Which counter tripped: one source network, or the account as a whole. */
    scope?: 'source' | 'account';
}

interface LockoutRule {
    windowMs: number;
    maxFailures: number;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const KNOWN_DEVICE_WINDOW_MS = 30 * 24 * HOUR_MS;

/**
 * Failed-login lockout thresholds.
 *
 * `source` keeps the original progressive limits (5 / 15 min, 10 / 1 h) but
 * scopes them to one (account, client network) pair and adds a daily cap so a
 * single network cannot grind through the account-wide budget on its own.
 *
 * `account` is the global ceiling across all networks. It caps distributed
 * guessing at 100 attempts per account per day (the previous account-wide
 * policy allowed up to ~240/day), while a real user signing in from a fresh
 * network keeps working until a distributed attacker crosses it from at least
 * three (hourly) or five (daily) distinct networks.
 */
export const LOGIN_LOCKOUT_POLICY: { source: LockoutRule[]; account: LockoutRule[] } = {
    source: [
        { windowMs: 15 * MINUTE_MS, maxFailures: 5 },
        { windowMs: HOUR_MS, maxFailures: 10 },
        { windowMs: 24 * HOUR_MS, maxFailures: 20 },
    ],
    account: [
        { windowMs: HOUR_MS, maxFailures: 30 },
        { windowMs: 24 * HOUR_MS, maxFailures: 100 },
    ],
};

const LOGIN_LOCKOUT_RULES = [...LOGIN_LOCKOUT_POLICY.source, ...LOGIN_LOCKOUT_POLICY.account];
const LOGIN_LOCKOUT_MAX_WINDOW_MS = Math.max(...LOGIN_LOCKOUT_RULES.map((rule) => rule.windowMs));
const LOGIN_LOCKOUT_SCAN_LIMIT = Math.max(...LOGIN_LOCKOUT_RULES.map((rule) => rule.maxFailures));

/**
 * Returns how long the lock lasts (ms) for the strictest tripped rule, or null.
 * `failures` must be sorted newest first. A rule with threshold N stays tripped
 * until the N-th newest failure leaves its window.
 */
function evaluateLockoutRules(
    failures: ReadonlyArray<{ createdAt: Date }>,
    rules: ReadonlyArray<LockoutRule>,
    nowMs: number,
): number | null {
    let retryAfterMs: number | null = null;
    for (const rule of rules) {
        const pivot = failures[rule.maxFailures - 1];
        if (!pivot) continue;
        const remainingMs = pivot.createdAt.getTime() + rule.windowMs - nowMs;
        if (remainingMs <= 0) continue;
        retryAfterMs = Math.max(retryAfterMs ?? 0, remainingMs);
    }
    return retryAfterMs;
}

function expandIpv6(address: string): string[] | null {
    let value = address;
    // Embedded IPv4 tail (e.g. 64:ff9b::1.2.3.4) becomes two hextets.
    const v4Tail = value.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (v4Tail) {
        const octets = v4Tail[2].split('.').map(Number);
        value = `${v4Tail[1]}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
    }
    const halves = value.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const missing = 8 - head.length - tail.length;
    if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
    const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
    if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
    return groups.map((group) => group.padStart(4, '0'));
}

/**
 * Coarse client-network key for lockout bucketing: IPv4 /24, IPv6 /64.
 * Grouping by network (not exact address) stops an attacker from rotating
 * through addresses of one allocation to multiply their per-source budget.
 * Returns null when the address is unknown, so callers fall back to strict
 * account-wide counting.
 */
export function loginSourceNetworkKey(ipAddress: string | null | undefined): string | null {
    if (typeof ipAddress !== 'string') return null;
    let address = ipAddress.trim().toLowerCase();
    if (!address || address === 'unknown') return null;
    if (address.startsWith('[') && address.includes(']')) address = address.slice(1, address.indexOf(']'));
    const zoneIndex = address.indexOf('%');
    if (zoneIndex !== -1) address = address.slice(0, zoneIndex);

    const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) address = mapped[1];

    if (net.isIPv4(address)) {
        return `v4:${address.split('.').slice(0, 3).join('.')}`;
    }
    if (net.isIPv6(address)) {
        const groups = expandIpv6(address);
        if (groups) {
            // ::ffff:0:0/96 written in hex form is still an IPv4 client.
            if (groups.slice(0, 6).join(':') === '0000:0000:0000:0000:0000:ffff') {
                const hi = parseInt(groups[6], 16);
                const lo = parseInt(groups[7], 16);
                return `v4:${hi >> 8}.${hi & 0xff}.${lo >> 8}`;
            }
            return `v6:${groups.slice(0, 4).join(':')}`;
        }
    }
    return `raw:${address}`;
}

export const REFRESH_ROTATION_RETRY_GRACE_MS = 45_000;

export class RefreshAlreadyRotatedError extends Error {
    readonly code = 'REFRESH_ALREADY_ROTATED';

    constructor() {
        super('Refresh token was already rotated by another request');
        this.name = 'RefreshAlreadyRotatedError';
    }
}

/** Devices a user may be signed in on at once, web and mobile together, whatever the role (anti account-sharing). */
export const MAX_ACTIVE_DEVICES_PER_USER = 2;

/** Web sessions whose refresh token can still refresh. Call inside a transaction holding the user row lock. */
export function countLiveWebSessions(tx: any, companyId: string, userId: string, now: Date): Promise<number> {
    return tx.deviceSession.count({
        where: { userId, companyId, isActive: true, refreshToken: { is: { revokedAt: null, expiresAt: { gt: now } } } },
    });
}

/**
 * Mobile installations holding a live refresh token, optionally leaving one installation out.
 * Mobile refresh revokes a device whose fingerprint is not the user's current authorization
 * version, so only devices carrying `authzFingerprint` can ever refresh again and count.
 */
export function countLiveMobileDevices(
    tx: any, companyId: string, userId: string, now: Date, authzFingerprint: string, exceptInstallationId?: string,
): Promise<number> {
    return tx.mobileDevice.count({
        where: {
            companyId, userId, isActive: true, revokedAt: null, refreshExpiresAt: { gt: now }, authzFingerprint,
            ...(exceptInstallationId ? { installationId: { not: exceptInstallationId } } : {}),
        },
    });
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
    async revokeAccessToken(token: string): Promise<void> {
        let decoded: { exp?: number } | null;
        try {
            decoded = jwt.decode(token) as { exp?: number } | null;
        } catch {
            // ignore malformed tokens — they will fail jwt.verify anyway
            return;
        }
        if (!decoded?.exp) return;
        const expiresAtMs = decoded.exp * 1000;
        if (expiresAtMs <= Date.now()) return; // already expired, no need
        const key = this.hashToken(token);
        this.revokedAccessTokens.set(key, expiresAtMs);
        // Logout is not acknowledged until the cross-instance decision is
        // durably stored. The local entry remains fail-closed if Redis rejects
        // the write, while the route returns a retryable 503 to the caller.
        await redisSetRevokedToken(key, expiresAtMs - Date.now());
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
                securityVersion: authorizationState.securityVersion,
            } as AccessTokenPayload,
            config.jwtSecret,
            { algorithm: 'HS256', expiresIn: config.jwtAccessExpiresIn as SignOptions['expiresIn'] },
        );
        const refreshTokenValue = crypto.randomBytes(64).toString('hex');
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
        passwordHashDigest?: string,
    ): Promise<LoginSessionResult | null> {
        if (!passwordHashDigest && !isBcryptCompatiblePassword(password)) return null;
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
                || !(
                    passwordHashDigest
                        ? samePasswordHashDigest(passwordHashDigest, authorizationState.passwordHash)
                        : await bcrypt.compare(password, authorizationState.passwordHash)
                )
            ) return null;

            const sessions: Array<{
                id: string;
                userAgent: string;
                refreshTokenId: string | null;
                lastActiveAt: Date;
                refreshToken: { expiresAt: Date; revokedAt: Date | null } | null;
            }> = await tx.deviceSession.findMany({
                where: { userId, companyId, isActive: true },
                select: {
                    id: true,
                    userAgent: true,
                    refreshTokenId: true,
                    lastActiveAt: true,
                    refreshToken: { select: { expiresAt: true, revokedAt: true } },
                },
                orderBy: { lastActiveAt: 'desc' },
            });
            const existingSession = sessions.find((session) => (
                isSameDevice(session.userAgent, userAgent)
            ));
            const maxDevices = MAX_ACTIVE_DEVICES_PER_USER;

            // A session whose refresh token is revoked, expired or already purged can never refresh
            // again (refreshTokens refuses it): its token is revoked and the session switched off.
            const now = new Date();
            const staleSessions = sessions.filter((session) => session !== existingSession && (
                !session.refreshToken
                || session.refreshToken.revokedAt !== null
                || session.refreshToken.expiresAt < now
            ));
            if (staleSessions.length > 0) {
                await tx.refreshToken.updateMany({
                    where: {
                        id: { in: staleSessions.flatMap((session) => session.refreshTokenId ?? []) },
                        userId,
                        companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: now },
                });
                const retired = await tx.deviceSession.updateMany({
                    where: { id: { in: staleSessions.map((session) => session.id) }, userId, companyId, isActive: true },
                    data: { isActive: false, deleteConfirmToken: null, deleteConfirmExpires: null },
                });
                if (retired.count !== staleSessions.length) throw new Error('Device session changed during login');
            }
            // An access token (and its socket, which expires with it) lives jwtAccessExpiresIn from the login
            // or refresh that last set lastActiveAt. Only a session retired inside that window can still hold
            // one; then, like an explicit device removal, every access token of the user is invalidated (the
            // login route drops the sockets). Otherwise no bump: it would also void the user's mobile session.
            const accessCutoff = now.getTime() - this.parseDuration(config.jwtAccessExpiresIn) - 60_000;
            const staleAccessPossible = staleSessions.some((session) => session.lastActiveAt.getTime() > accessCutoff);
            if (staleAccessPossible) {
                const updatedAt = nextAuthorizationUpdatedAt(authorizationState.updatedAt);
                const authorizationInvalidated = await tx.user.updateMany({
                    where: { id: userId, updatedAt: authorizationState.updatedAt },
                    data: { updatedAt },
                });
                if (authorizationInvalidated.count !== 1) {
                    throw new Error('User authorization changed during login');
                }
                // The pair issued below must carry the new authorization version.
                authorizationState.updatedAt = updatedAt;
            }

            // Mobile installations share the limit; mobile login holds this same user row lock.
            if (!existingSession
                && sessions.length - staleSessions.length
                    + await countLiveMobileDevices(tx, companyId, userId, now, buildUserAuthorizationVersion(authorizationState)) >= maxDevices) {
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
                const deviceSessionId = crypto.randomUUID();
                const deviceSessionCreatedAt = new Date();
                // Logout switches the session off, so a re-login always makes a new row. Mail only when no
                // session of this user in the last 30 days had the same browser family + OS on the same network.
                // A session last active before the user row's updatedAt does not count: device removal,
                // log-out-everywhere, refresh-token reuse, password changes and deactivation all move it,
                // a plain logout does not.
                const network = ipNetwork(ipAddress);
                const recentSessions: Array<{ userAgent: string; ipAddress: string; lastIpAddress: string }> = network
                    ? await tx.deviceSession.findMany({
                        where: {
                            userId,
                            companyId,
                            isActive: false,
                            lastActiveAt: {
                                gte: new Date(now.getTime() - KNOWN_DEVICE_WINDOW_MS),
                                gt: authorizationState.updatedAt,
                            },
                        },
                        select: { userAgent: true, ipAddress: true, lastIpAddress: true },
                        orderBy: { lastActiveAt: 'desc' },
                        take: 50,
                    })
                    : [];
                const knownDevice = recentSessions.some((session) => (
                    isSameDevice(session.userAgent, userAgent)
                    && (ipNetwork(session.ipAddress) === network || ipNetwork(session.lastIpAddress) === network)
                ));
                await tx.deviceSession.create({
                    data: {
                        id: deviceSessionId,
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
                        createdAt: deviceSessionCreatedAt,
                    },
                });
                if (!knownDevice) await queueNewDeviceLoginSecurityEvent(tx, {
                    companyId,
                    recipientId: userId,
                    deviceSessionId,
                    browser: deviceInfo.browser,
                    os: deviceInfo.os,
                    deviceType: deviceInfo.deviceType,
                    ipAddress,
                    occurredAt: deviceSessionCreatedAt,
                    now: deviceSessionCreatedAt,
                });
            }

            return {
                accessToken: issued.accessToken,
                refreshToken: issued.refreshToken,
                isNewDevice: !existingSession,
                deviceInfo,
                staleDeviceAccessRevoked: staleAccessPossible,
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
     * Complete a shared-host workspace selection without retaining or passing
     * the plaintext password. The bcrypt-hash digest was captured only after
     * verification and is rechecked under the same user-row lock that commits
     * refresh/device state.
     */
    async generateWorkspaceSelectionLoginSession(
        userId: string,
        companyId: string,
        passwordHashDigest: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } },
    ): Promise<LoginSessionResult | null> {
        if (!passwordHashDigest) return null;
        return this.generateLoginSession(
            userId,
            companyId,
            '',
            req,
            passwordHashDigest,
        );
    }

    /**
     * Refresh token rotation — validates old refresh token, issues new pair.
     * The old token is revoked and replaced.
     */
    async refreshTokens(
        refreshTokenValue: string,
        req?: { ip?: string; headers?: { 'user-agent'?: string } }
    ): Promise<TokenPair | null> {
        const tokenHash = this.hashToken(refreshTokenValue);

        const discoveredToken = await prisma.refreshToken.findUnique({
            where: { token: tokenHash },
            select: { id: true, userId: true, companyId: true },
        });
        if (!discoveredToken) return null;

        return prisma.$transaction(async (tx) => {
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
                where: { token: tokenHash },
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
                // Reuse of a ROTATED token (it has a successor) means it was copied: end everything, like
                // "log out everywhere". The authorization bump voids every access token of the user (web and
                // mobile) and makes the next login from any of these devices send the new-device mail again.
                // A token revoked with no successor (logout, device removal) is only a stale tab: it keeps the
                // older behaviour (refresh tokens revoked below, access tokens run out on their own).
                // The user row is already locked above.
                const copied = Boolean(storedToken.replacedBy);
                const owner = copied
                    ? await tx.user.findFirst({
                        where: { id: discoveredToken.userId, companyId: discoveredToken.companyId },
                        select: { updatedAt: true },
                    })
                    : null;
                if (owner) {
                    await tx.user.updateMany({
                        where: { id: discoveredToken.userId, companyId: discoveredToken.companyId, updatedAt: owner.updatedAt },
                        data: { updatedAt: nextAuthorizationUpdatedAt(owner.updatedAt) },
                    });
                }
                await tx.refreshToken.updateMany({
                    where: {
                        userId: discoveredToken.userId,
                        companyId: discoveredToken.companyId,
                        revokedAt: null,
                    },
                    data: { revokedAt: new Date() },
                });
                if (copied) {
                    await tx.deviceSession.updateMany({
                        where: { userId: discoveredToken.userId, companyId: discoveredToken.companyId, isActive: true },
                        data: { isActive: false },
                    });
                }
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

            const replacementValue = crypto.randomBytes(64).toString('hex');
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
            const accessToken = jwt.sign({
                userId: authorizationState.id,
                email: authorizationState.email,
                role: authorizationState.role,
                companyId: authorizationState.companyId,
                type: 'user',
                authzVersion,
                securityVersion: authorizationState.securityVersion,
            } as AccessTokenPayload, config.jwtSecret, {
                algorithm: 'HS256',
                expiresIn: config.jwtAccessExpiresIn as any,
            });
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
            return { accessToken, refreshToken: replacementValue };
        });
    }

    async removeDeviceSession(
        companyId: string,
        userId: string,
        sessionId: string,
    ): Promise<boolean> {
        const tenantDb = getTenantPrisma(companyId);
        return tenantDb.$transaction(async (tx: any) => {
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
            if (!session) return false;
            const owner = await tx.user.findFirst({
                where: { id: userId, _includeDeleted: true },
                select: { updatedAt: true },
            });
            if (!owner) return false;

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
            return true;
        });
    }

    async requestDeviceSessionRemoval(
        companyId: string,
        userId: string,
        sessionId: string,
    ): Promise<boolean> {
        const tenantDb = getTenantPrisma(companyId);
        return tenantDb.$transaction(async (tx: any) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${companyId}
                  AND "id" = ${userId}
                FOR UPDATE
            `);
            const owner = await tx.user.findFirst({
                where: { id: userId, companyId, _includeDeleted: true },
                select: {
                    id: true,
                    isActive: true,
                    deletedAt: true,
                    emailDeliveryComplaintAt: true,
                },
            });
            if (!owner || !owner.isActive || owner.deletedAt) return false;
            if (owner.emailDeliveryComplaintAt) throw new SecurityEmailSuppressedError();

            const session = await tx.deviceSession.findFirst({
                where: { id: sessionId, userId, companyId, isActive: true },
                select: {
                    id: true,
                    deleteConfirmToken: true,
                    deleteConfirmExpires: true,
                },
            });
            if (!session) return false;
            const now = new Date();
            const activeDeletionRows = await tx.notificationOutbox.findMany({
                where: {
                    companyId,
                    recipientId: userId,
                    eventType: SECURITY_DEVICE_DELETION_CONFIRMATION,
                    status: { in: [
                        'PENDING',
                        'PROCESSING',
                        'QUARANTINED',
                        'SENT',
                    ] },
                },
                select: {
                    id: true,
                    invitationId: true,
                    invitationExpiresAt: true,
                    payload: true,
                },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            });
            const sameSessionRows = activeDeletionRows.filter((row: {
                payload?: unknown;
            }) => (
                row.payload
                && typeof row.payload === 'object'
                && !Array.isArray(row.payload)
                && (row.payload as { sessionId?: unknown }).sessionId === session.id
            ));
            if (
                session.deleteConfirmToken
                && session.deleteConfirmExpires
                && session.deleteConfirmExpires > now
            ) {
                const existing = sameSessionRows.find((row: {
                    invitationId?: string | null;
                    invitationExpiresAt?: Date | null;
                }) => row.invitationExpiresAt?.getTime() === session.deleteConfirmExpires?.getTime());
                if (existing?.invitationId) {
                    const token = prepareSecurityAction({
                        purpose: 'device-deletion',
                        companyId,
                        userId,
                        subjectId: session.id,
                        intentId: existing.invitationId,
                        expiresAt: session.deleteConfirmExpires,
                        now,
                    });
                    if (token.tokenDigest === session.deleteConfirmToken) return true;
                }
            }

            const action = prepareSecurityAction({
                purpose: 'device-deletion',
                companyId,
                userId,
                subjectId: session.id,
                now,
            });
            const updated = await tx.deviceSession.updateMany({
                where: {
                    id: session.id,
                    userId,
                    companyId,
                    isActive: true,
                    deleteConfirmToken: session.deleteConfirmToken,
                },
                data: {
                    deleteConfirmToken: action.tokenDigest,
                    deleteConfirmExpires: action.expiresAt,
                },
            });
            if (updated.count !== 1) throw new Error('Device session changed during removal request');
            const supersededIds = sameSessionRows.map((row: { id: string }) => row.id);
            if (supersededIds.length > 0) {
                await tx.notificationOutbox.updateMany({
                    where: {
                        companyId,
                        recipientId: userId,
                        id: { in: supersededIds },
                        eventType: SECURITY_DEVICE_DELETION_CONFIRMATION,
                        status: { in: ['PENDING', 'QUARANTINED'] },
                    },
                    data: {
                        status: 'DEAD_LETTER',
                        deliveryStatus: 'EXPIRED',
                        deliveryStatusAt: now,
                        processedAt: now,
                        lastError: 'SECURITY_ACTION_SUPERSEDED',
                    },
                });
            }
            await queueDeviceDeletionConfirmationSecurityEvent(tx, {
                companyId,
                recipientId: userId,
                deviceSessionId: session.id,
                intentId: action.intentId,
                expiresAt: action.expiresAt,
                now,
            });
            return true;
        });
    }

    async confirmDeviceSessionRemoval(token: string): Promise<{
        sessionId: string;
        userId: string;
        companyId: string;
    } | null> {
        const claims = verifySecurityActionToken(token, 'device-deletion');
        // Compatibility for links issued before security actions stored token
        // digests. New producers never persist the bearer token itself.
        const discovered = claims
            ? {
                id: claims.subjectId,
                userId: claims.userId,
                companyId: claims.companyId,
            }
            : await prisma.deviceSession.findFirst({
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
            claims,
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
        claims: ReturnType<typeof verifySecurityActionToken>,
    ): Promise<boolean> {
        const tenantDb = getTenantPrisma(companyId);
        return tenantDb.$transaction(async (tx: any) => {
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
                    deleteConfirmExpires: { gt: new Date() },
                    isActive: true,
                },
                select: {
                    id: true,
                    refreshTokenId: true,
                    deleteConfirmToken: true,
                    deleteConfirmExpires: true,
                },
            });
            if (!session) return false;
            const expectedDigest = claims ? digestSecurityActionToken(token) : token;
            if (
                session.deleteConfirmToken !== expectedDigest
                || (claims && (
                    claims.companyId !== companyId
                    || claims.userId !== userId
                    || claims.subjectId !== sessionId
                    || !session.deleteConfirmExpires
                    || claims.expiresAt !== session.deleteConfirmExpires.getTime()
                ))
            ) return false;
            const owner = await tx.user.findFirst({
                where: { id: userId, _includeDeleted: true },
                select: { updatedAt: true },
            });
            if (!owner) return false;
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
                    deleteConfirmToken: expectedDigest,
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
            if (claims) {
                await confirmSecurityEventInTransaction(tx, {
                    companyId,
                    recipientId: userId,
                    eventType: SECURITY_DEVICE_DELETION_CONFIRMATION,
                    intentId: claims.intentId,
                });
            }
            return true;
        });
    }

    /**
     * Revoke a single refresh token (logout from one device).
     */
    async revokeToken(refreshTokenValue: string): Promise<boolean> {
        const tokenHash = this.hashToken(refreshTokenValue);
        const discovered = await prisma.refreshToken.findUnique({
            where: { token: tokenHash },
            select: { id: true, userId: true, companyId: true },
        });
        if (!discovered) return false;

        return prisma.$transaction(async (tx) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "users"
                WHERE "companyId" = ${discovered.companyId}
                  AND "id" = ${discovered.userId}
                FOR UPDATE
            `);

            const chainIds: string[] = [];
            let current = await tx.refreshToken.findUnique({ where: { token: tokenHash } });
            for (let depth = 0; current && depth < 32; depth += 1) {
                if (
                    current.userId !== discovered.userId
                    || current.companyId !== discovered.companyId
                    || chainIds.includes(current.id)
                ) break;
                chainIds.push(current.id);
                if (!current.replacedBy) break;
                current = await tx.refreshToken.findUnique({
                    where: { token: current.replacedBy },
                });
            }
            if (chainIds.length === 0) return false;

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
            return true;
        });
    }

    /**
     * Record a login attempt for brute-force protection.
     */
    async recordLoginAttempt(
        identifier: string,
        ipAddress: string,
        success: boolean,
        companyId: string | null,
        userAgent?: string
    ): Promise<void> {
        const normalizedIdentifier = identifier.trim().toLowerCase();
        await prisma.loginAttempt.create({
            data: { email: normalizedIdentifier, ipAddress, success, companyId, userAgent },
        });
    }

    /**
     * Check whether a login for `identifier` from `ipAddress` must be refused
     * because of earlier failed attempts.
     *
     * Failures are counted on two levels (see LOGIN_LOCKOUT_POLICY):
     * - per (account, source network): the strict, progressive brute-force
     *   limit. An attacker exhausting it only locks out their own network,
     *   so a handful of bad passwords can no longer lock the real user out.
     * - per account across all sources: a much higher ceiling that still
     *   bounds distributed guessing and, once exceeded, locks every source.
     *
     * Callers that cannot supply the client address get the per-source
     * limits applied to every failure (the previous, stricter behaviour).
     */
    async checkAccountLock(
        identifier: string,
        companyId: string | null,
        ipAddress?: string,
    ): Promise<AccountLockResult> {
        const normalizedIdentifier = identifier.trim().toLowerCase();
        const nowMs = Date.now();

        // The legacy `email` column stores either normalized login identifier.
        // Count only inside the selected tenant to prevent cross-tenant locks.
        // `companyId === null` selects the pre-tenant `shared:<email>` namespace.
        // Bounded, newest-first read on the (email, createdAt) index; the
        // newest LOGIN_LOCKOUT_SCAN_LIMIT rows are enough to evaluate every
        // rule because the largest threshold equals that limit.
        const failures: Array<{ ipAddress: string; createdAt: Date }> = await prisma.loginAttempt.findMany({
            where: {
                email: normalizedIdentifier,
                companyId,
                success: false,
                createdAt: { gte: new Date(nowMs - LOGIN_LOCKOUT_MAX_WINDOW_MS) },
            },
            select: { ipAddress: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: LOGIN_LOCKOUT_SCAN_LIMIT,
        });

        const accountRetryMs = evaluateLockoutRules(failures, LOGIN_LOCKOUT_POLICY.account, nowMs);

        const sourceKey = loginSourceNetworkKey(ipAddress);
        const sourceFailures = sourceKey === null
            ? failures
            : failures.filter((failure) => loginSourceNetworkKey(failure.ipAddress) === sourceKey);
        const sourceRetryMs = evaluateLockoutRules(sourceFailures, LOGIN_LOCKOUT_POLICY.source, nowMs);

        if (accountRetryMs === null && sourceRetryMs === null) return { locked: false };
        if (accountRetryMs !== null && (sourceRetryMs === null || accountRetryMs >= sourceRetryMs)) {
            return { locked: true, retryAfterMs: accountRetryMs, scope: 'account' };
        }
        return { locked: true, retryAfterMs: sourceRetryMs!, scope: 'source' };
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
