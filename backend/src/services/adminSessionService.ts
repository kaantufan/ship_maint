import crypto from 'crypto';
import { AdminAuthLevel, AdminSession, Prisma } from '@prisma/client';
import { config } from '../config';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { writeAdminAudit } from './adminAuditService';

export const ADMIN_SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;
export const ADMIN_SESSION_ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60_000;
export const ADMIN_REFRESH_CONCURRENCY_GRACE_MS = 2_000;
const ADMIN_REFRESH_TOKEN_BYTES = 32;
const ADMIN_REFRESH_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export interface CreateAdminSessionInput {
    adminUserId: string;
    authLevel: AdminAuthLevel;
    userAgent?: string | null;
    ipAddress?: string | null;
    stepUpAt?: Date | null;
    now?: Date;
}

export interface CreatedAdminSession {
    session: AdminSession;
    refreshToken: string;
}

type AdminSessionClient = Pick<Prisma.TransactionClient, 'adminSession'>;

export interface AdminSessionAuditContext {
    requestId?: string | null;
    requestMethod?: string | null;
}

export type RotateRefreshTokenResult =
    | {
        rotated: true;
        reused: false;
        refreshToken: string;
        session: AdminSession;
    }
    | {
        rotated: false;
        reused: true;
        reason: 'refresh_token_reuse_detected';
        session: AdminSession | null;
    }
    | {
        rotated: false;
        reused: false;
        reason: 'invalid_token' | 'session_not_found' | 'session_revoked' | 'session_expired' | 'concurrent_refresh';
        session: AdminSession | null;
    };

type AdminSessionTransactionHost = {
    $transaction<T>(
        callback: (tx: Prisma.TransactionClient) => Promise<T>,
        options: { isolationLevel: Prisma.TransactionIsolationLevel },
    ): Promise<T>;
};

export async function createAdminSession(
    input: CreateAdminSessionInput,
    db: AdminSessionClient = prisma,
): Promise<CreatedAdminSession> {
    const now = input.now ?? new Date();
    const refreshToken = crypto.randomBytes(ADMIN_REFRESH_TOKEN_BYTES).toString('hex');
    const refreshTokenHash = hashRefreshToken(refreshToken);

    const session = await db.adminSession.create({
        data: {
            adminUserId: input.adminUserId,
            refreshTokenHash,
            previousTokenHash: null,
            previousTokenHashes: [],
            authLevel: input.authLevel,
            userAgent: input.userAgent ?? null,
            ipHash: input.ipAddress ? hashIpAddress(input.ipAddress) : null,
            lastSeenAt: now,
            stepUpAt: input.stepUpAt ?? null,
            idleExpiresAt: new Date(now.getTime() + ADMIN_SESSION_IDLE_TIMEOUT_MS),
            absoluteExpiresAt: new Date(now.getTime() + ADMIN_SESSION_ABSOLUTE_TIMEOUT_MS),
        },
    });

    return { session, refreshToken };
}

export async function rotateRefreshToken(
    sessionId: string,
    rawRefreshToken: string,
    options?: {
        userAgent?: string | null;
        ipAddress?: string | null;
        now?: Date;
        audit?: AdminSessionAuditContext;
    },
    database: AdminSessionTransactionHost = prisma,
): Promise<RotateRefreshTokenResult> {
    if (!isValidRawRefreshToken(rawRefreshToken)) {
        return {
            rotated: false,
            reused: false,
            reason: 'invalid_token',
            session: null,
        };
    }

    const now = options?.now ?? new Date();
    const incomingTokenHash = hashRefreshToken(rawRefreshToken);

    const rotateInTransaction = () => database.$transaction(async (tx) => {
        const session = await tx.adminSession.findUnique({
            where: { id: sessionId },
        });

        if (!session) {
            return {
                rotated: false,
                reused: false,
                reason: 'session_not_found',
                session: null,
            } satisfies RotateRefreshTokenResult;
        }

        const matchesImmediatePrevious = timingSafeHashEquals(session.previousTokenHash, incomingTokenHash);
        const previousTokenAgeMs = now.getTime() - session.lastSeenAt.getTime();
        if (
            matchesImmediatePrevious
            && isSessionRecordActive(session, now)
            && previousTokenAgeMs >= 0
            && previousTokenAgeMs <= ADMIN_REFRESH_CONCURRENCY_GRACE_MS
        ) {
            return {
                rotated: false,
                reused: false,
                reason: 'concurrent_refresh',
                session,
            } satisfies RotateRefreshTokenResult;
        }

        if (matchesImmediatePrevious || session.previousTokenHashes.some((hash) => timingSafeHashEquals(hash, incomingTokenHash))) {
            const reusedSession = session.revokedAt
                ? session
                : await tx.adminSession.update({
                    where: { id: session.id },
                    data: {
                        revokedAt: now,
                        revokeReason: session.revokeReason ?? 'refresh_token_reuse_detected',
                        refreshReuseDetectedAt: session.refreshReuseDetectedAt ?? now,
                    },
                });

            if (!session.revokedAt && options?.audit) {
                await writeAdminAudit({
                    actor: { id: session.adminUserId },
                    sessionId: session.id,
                    requestId: options.audit.requestId,
                    action: 'ADMIN_SESSION_REVOKED',
                    request: { method: options.audit.requestMethod },
                    result: { status: 'committed' },
                }, tx);
            }

            logger.warn('Admin session refresh-token reuse detected', {
                sessionId: session.id,
                adminUserId: session.adminUserId,
            });

            return {
                rotated: false,
                reused: true,
                reason: 'refresh_token_reuse_detected',
                session: reusedSession,
            } satisfies RotateRefreshTokenResult;
        }

        if (!timingSafeHashEquals(session.refreshTokenHash, incomingTokenHash)) {
            return {
                rotated: false,
                reused: false,
                reason: 'invalid_token',
                session,
            } satisfies RotateRefreshTokenResult;
        }

        if (session.revokedAt) {
            return {
                rotated: false,
                reused: false,
                reason: 'session_revoked',
                session,
            } satisfies RotateRefreshTokenResult;
        }

        if (session.absoluteExpiresAt <= now || session.idleExpiresAt <= now) {
            const revokeReason = session.absoluteExpiresAt <= now
                ? 'absolute_timeout'
                : 'idle_timeout';

            const expiredSession = await tx.adminSession.update({
                where: { id: session.id },
                data: {
                    revokedAt: now,
                    revokeReason,
                },
            });

            if (options?.audit) {
                await writeAdminAudit({
                    actor: { id: session.adminUserId },
                    sessionId: session.id,
                    requestId: options.audit.requestId,
                    action: 'ADMIN_SESSION_REVOKED',
                    request: { method: options.audit.requestMethod },
                    result: { status: 'committed' },
                }, tx);
            }

            return {
                rotated: false,
                reused: false,
                reason: 'session_expired',
                session: expiredSession,
            } satisfies RotateRefreshTokenResult;
        }

        const nextRefreshToken = crypto.randomBytes(ADMIN_REFRESH_TOKEN_BYTES).toString('hex');
        const nextRefreshTokenHash = hashRefreshToken(nextRefreshToken);

        const updatedSession = await tx.adminSession.update({
            where: { id: session.id },
            data: {
                refreshTokenHash: nextRefreshTokenHash,
                previousTokenHash: session.refreshTokenHash,
                previousTokenHashes: [...session.previousTokenHashes, session.refreshTokenHash],
                userAgent: options?.userAgent ?? session.userAgent,
                ipHash: options?.ipAddress ? hashIpAddress(options.ipAddress) : session.ipHash,
                lastSeenAt: now,
                idleExpiresAt: new Date(now.getTime() + ADMIN_SESSION_IDLE_TIMEOUT_MS),
            },
        });

        if (options?.audit) {
            await writeAdminAudit({
                actor: { id: session.adminUserId },
                sessionId: session.id,
                requestId: options.audit.requestId,
                action: 'ADMIN_SESSION_REFRESHED',
                request: { method: options.audit.requestMethod },
                result: { status: 'committed' },
            }, tx);
        }

        return {
            rotated: true,
            reused: false,
            refreshToken: nextRefreshToken,
            session: updatedSession,
        } satisfies RotateRefreshTokenResult;
    }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            return await rotateInTransaction();
        } catch (error) {
            if (attempt === 0 && isSerializableTransactionConflict(error)) {
                continue;
            }
            throw error;
        }
    }

    throw new Error('Admin refresh rotation retry exhausted.');
}

export async function revokeSession(
    sessionId: string,
    reason = 'manual_revocation',
    now: Date = new Date(),
    db: AdminSessionClient = prisma,
): Promise<AdminSession | null> {
    const session = await db.adminSession.findUnique({
        where: { id: sessionId },
    });

    if (!session) {
        return null;
    }

    if (session.revokedAt) {
        return session;
    }

    return db.adminSession.update({
        where: { id: sessionId },
        data: {
            revokedAt: now,
            revokeReason: reason,
        },
    });
}

export async function revokeAllAdminSessions(
    adminUserId: string,
    reason = 'admin_logout_all',
    now: Date = new Date(),
    db: AdminSessionClient = prisma,
): Promise<{ count: number }> {
    return db.adminSession.updateMany({
        where: {
            adminUserId,
            revokedAt: null,
        },
        data: {
            revokedAt: now,
            revokeReason: reason,
        },
    });
}

export async function isSessionActive(sessionId: string, now: Date = new Date()): Promise<boolean> {
    return Boolean(await getActiveAdminSession(sessionId, now));
}

export async function getActiveAdminSession(sessionId: string, now: Date = new Date()): Promise<AdminSession | null> {
    const session = await prisma.adminSession.findUnique({ where: { id: sessionId } });
    return session && isSessionRecordActive(session, now) ? session : null;
}

function isSessionRecordActive(session: Pick<AdminSession, 'revokedAt' | 'idleExpiresAt' | 'absoluteExpiresAt'>, now: Date): boolean {
    if (session.revokedAt) {
        return false;
    }

    if (session.idleExpiresAt <= now) {
        return false;
    }

    if (session.absoluteExpiresAt <= now) {
        return false;
    }

    return true;
}

function isValidRawRefreshToken(token: string): boolean {
    return typeof token === 'string' && ADMIN_REFRESH_TOKEN_PATTERN.test(token);
}

function hashRefreshToken(refreshToken: string): string {
    return crypto
        .createHmac('sha256', getAdminSessionHmacKey())
        .update(`admin-refresh:${refreshToken}`, 'utf8')
        .digest('hex');
}

function hashIpAddress(ipAddress: string): string {
    return crypto
        .createHmac('sha256', getAdminSessionHmacKey())
        .update(`admin-ip:${ipAddress}`, 'utf8')
        .digest('hex');
}

function timingSafeHashEquals(storedHash: string | null | undefined, candidateHash: string): boolean {
    if (!storedHash || !/^[a-f0-9]{64}$/i.test(storedHash) || storedHash.length !== candidateHash.length) {
        return false;
    }

    return crypto.timingSafeEqual(
        Buffer.from(storedHash, 'hex'),
        Buffer.from(candidateHash, 'hex')
    );
}

function getAdminSessionHmacKey(): string {
    const hmacKey = process.env.ADMIN_SESSION_HMAC_SECRET;

    if (!hmacKey) {
        throw new Error('ADMIN_SESSION_HMAC_SECRET is required for admin session hashing.');
    }

    if (hmacKey === config.jwtSecret) {
        throw new Error('ADMIN_SESSION_HMAC_SECRET must be separate from JWT_SECRET.');
    }

    return hmacKey;
}

function isSerializableTransactionConflict(error: unknown): boolean {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2034');
}

export const __adminSessionInternals = {
    hashRefreshToken,
    hashIpAddress,
    isValidRawRefreshToken,
    timingSafeHashEquals,
    isSessionRecordActive,
    isSerializableTransactionConflict,
};
