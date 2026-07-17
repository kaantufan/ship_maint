import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel, AdminSession } from '@prisma/client';

const { mockPrisma, mockLogger } = vi.hoisted(() => {
    const adminSessionModel = {
        create: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
    };

    return {
        mockPrisma: {
            adminSession: adminSessionModel,
            adminAuditLog: { create: vi.fn() },
            $transaction: vi.fn(),
        },
        mockLogger: {
            warn: vi.fn(),
            info: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        },
    };
});

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'tenant-jwt-secret-that-is-definitely-separate',
    },
}));

vi.mock('../config/logger', () => ({
    default: mockLogger,
}));

import {
    ADMIN_SESSION_ABSOLUTE_TIMEOUT_MS,
    ADMIN_SESSION_IDLE_TIMEOUT_MS,
    __adminSessionInternals,
    createAdminSession,
    isSessionActive,
    revokeAllAdminSessions,
    revokeSession,
    rotateRefreshToken,
} from './adminSessionService';

function cloneSession<T>(value: T): T {
    return structuredClone(value);
}

function buildSession(overrides: Partial<AdminSession> = {}): AdminSession {
    return {
        id: '33333333-3333-4333-8333-333333333333',
        adminUserId: 'admin-1',
        refreshTokenHash: __adminSessionInternals.hashRefreshToken('a'.repeat(64)),
        previousTokenHash: null,
        previousTokenHashes: [],
        authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        userAgent: 'Mozilla/5.0',
        ipHash: __adminSessionInternals.hashIpAddress('127.0.0.1'),
        lastSeenAt: new Date('2026-07-15T09:00:00.000Z'),
        stepUpAt: null,
        idleExpiresAt: new Date('2026-07-15T09:30:00.000Z'),
        absoluteExpiresAt: new Date('2026-07-15T17:00:00.000Z'),
        revokedAt: null,
        revokeReason: null,
        refreshReuseDetectedAt: null,
        createdAt: new Date('2026-07-15T09:00:00.000Z'),
        updatedAt: new Date('2026-07-15T09:00:00.000Z'),
        ...overrides,
    };
}

describe('adminSessionService', () => {
    let sessionState: AdminSession | null;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-15T09:00:00.000Z'));

        process.env.ADMIN_SESSION_HMAC_SECRET = 'admin-session-hmac-secret-that-is-long-and-separate';
        sessionState = null;

        mockLogger.warn.mockReset();
        mockLogger.info.mockReset();
        mockLogger.error.mockReset();
        mockLogger.debug.mockReset();

        mockPrisma.adminSession.create.mockReset();
        mockPrisma.adminSession.findUnique.mockReset();
        mockPrisma.adminSession.update.mockReset();
        mockPrisma.adminSession.updateMany.mockReset();
        mockPrisma.adminAuditLog.create.mockReset();
        mockPrisma.adminAuditLog.create.mockResolvedValue({ id: 'audit-1' });
        mockPrisma.$transaction.mockReset();

        mockPrisma.adminSession.create.mockImplementation(async ({ data }: { data: Partial<AdminSession> }) => {
            sessionState = buildSession({
                id: '33333333-3333-4333-8333-333333333333',
                adminUserId: data.adminUserId,
                refreshTokenHash: data.refreshTokenHash,
                previousTokenHash: data.previousTokenHash ?? null,
                authLevel: data.authLevel,
                userAgent: data.userAgent ?? null,
                ipHash: data.ipHash ?? null,
                lastSeenAt: data.lastSeenAt ?? new Date(),
                stepUpAt: data.stepUpAt ?? null,
                idleExpiresAt: data.idleExpiresAt!,
                absoluteExpiresAt: data.absoluteExpiresAt!,
                revokedAt: data.revokedAt ?? null,
                revokeReason: data.revokeReason ?? null,
                refreshReuseDetectedAt: data.refreshReuseDetectedAt ?? null,
                createdAt: new Date(),
                updatedAt: new Date(),
            });

            return cloneSession(sessionState);
        });

        mockPrisma.adminSession.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
            if (!sessionState || sessionState.id !== where.id) {
                return null;
            }

            return cloneSession(sessionState);
        });

        mockPrisma.adminSession.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Partial<AdminSession> }) => {
            if (!sessionState || sessionState.id !== where.id) {
                return null;
            }

            sessionState = buildSession({
                ...sessionState,
                ...data,
                updatedAt: new Date(),
            });

            return cloneSession(sessionState);
        });

        mockPrisma.adminSession.updateMany.mockImplementation(async ({ where, data }: { where: { adminUserId?: string; revokedAt?: null }; data: Partial<AdminSession> }) => {
            if (!sessionState) {
                return { count: 0 };
            }

            const matchesAdminUser = !where.adminUserId || where.adminUserId === sessionState.adminUserId;
            const matchesRevokedAt = where.revokedAt === undefined || sessionState.revokedAt === where.revokedAt;

            if (!matchesAdminUser || !matchesRevokedAt) {
                return { count: 0 };
            }

            sessionState = buildSession({
                ...sessionState,
                ...data,
                updatedAt: new Date(),
            });

            return { count: 1 };
        });

        mockPrisma.$transaction.mockImplementation(async (callback: (tx: typeof mockPrisma) => Promise<unknown>) => callback(mockPrisma));
    });

    afterEach(() => {
        vi.useRealTimers();
        delete process.env.ADMIN_SESSION_HMAC_SECRET;
    });

    it('stores only the HMAC refresh-token hash and sets 30m idle / 8h absolute expiry', async () => {
        const now = new Date('2026-07-15T09:00:00.000Z');

        const { session, refreshToken } = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
            userAgent: 'Mozilla/5.0',
            ipAddress: '203.0.113.10',
            now,
        });

        expect(refreshToken).toMatch(/^[a-f0-9]{64}$/);
        expect(session.refreshTokenHash).not.toBe(refreshToken);
        expect(session.refreshTokenHash).not.toContain(refreshToken);
        expect(session.ipHash).not.toContain('203.0.113.10');
        expect(session.idleExpiresAt.getTime()).toBe(now.getTime() + ADMIN_SESSION_IDLE_TIMEOUT_MS);
        expect(session.absoluteExpiresAt.getTime()).toBe(now.getTime() + ADMIN_SESSION_ABSOLUTE_TIMEOUT_MS);
    });

    it('rotates the current refresh token, then detects old-token reuse and revokes the session', async () => {
        const created = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
            now: new Date('2026-07-15T09:00:00.000Z'),
        });

        vi.setSystemTime(new Date('2026-07-15T09:05:00.000Z'));

        const rotated = await rotateRefreshToken(created.session.id, created.refreshToken, {
            userAgent: 'Browser/2.0',
            ipAddress: '198.51.100.9',
            now: new Date(),
        });

        expect(rotated.rotated).toBe(true);
        if (!rotated.rotated) {
            throw new Error('Expected token rotation to succeed');
        }

        const reuseAttempt = await rotateRefreshToken(created.session.id, created.refreshToken, {
            now: new Date('2026-07-15T09:06:00.000Z'),
        });

        expect(reuseAttempt).toMatchObject({ reused: true, rotated: false, reason: 'refresh_token_reuse_detected' });
        expect(reuseAttempt.session?.revokedAt).toEqual(new Date('2026-07-15T09:06:00.000Z'));
        expect(reuseAttempt.session?.refreshReuseDetectedAt).toEqual(new Date('2026-07-15T09:06:00.000Z'));
        expect(reuseAttempt.session?.revokeReason).toBe('refresh_token_reuse_detected');

        const logPayload = JSON.stringify(mockLogger.warn.mock.calls);
        expect(logPayload).not.toContain(created.refreshToken);
        expect(logPayload).not.toContain(rotated.refreshToken);
    });

    it('returns a retryable conflict without revoking when two independent clients refresh the same cookie concurrently', async () => {
        const created = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
            now: new Date('2026-07-15T09:00:00.000Z'),
        });
        const now = new Date('2026-07-15T09:01:00.000Z');
        let transactionQueue = Promise.resolve<unknown>(undefined);
        const createTransactionHost = () => ({
            $transaction: vi.fn((callback: (tx: typeof mockPrisma) => Promise<unknown>) => {
                const run = transactionQueue.then(() => callback(mockPrisma));
                transactionQueue = run.then(() => undefined, () => undefined);
                return run;
            }),
        });
        const firstClient = createTransactionHost();
        const secondClient = createTransactionHost();

        const [first, second] = await Promise.all([
            rotateRefreshToken(created.session.id, created.refreshToken, { now }, firstClient as never),
            rotateRefreshToken(created.session.id, created.refreshToken, { now }, secondClient as never),
        ]);

        expect(first).toMatchObject({ rotated: true, reused: false });
        expect(second).toMatchObject({
            rotated: false,
            reused: false,
            reason: 'concurrent_refresh',
        });
        expect(second.session?.revokedAt).toBeNull();
        expect(sessionState?.revokedAt).toBeNull();
        expect(firstClient.$transaction).toHaveBeenCalledOnce();
        expect(secondClient.$transaction).toHaveBeenCalledOnce();
    });

    it('retries one serializable P2034 conflict before applying the DB-state rotation decision', async () => {
        const created = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        const transactionHost = {
            $transaction: vi.fn()
                .mockRejectedValueOnce({ code: 'P2034' })
                .mockImplementationOnce((callback: (tx: typeof mockPrisma) => Promise<unknown>) => callback(mockPrisma)),
        };

        const result = await rotateRefreshToken(
            created.session.id,
            created.refreshToken,
            { now: new Date('2026-07-15T09:01:00.000Z') },
            transactionHost as never,
        );

        expect(result).toMatchObject({ rotated: true, reused: false });
        expect(transactionHost.$transaction).toHaveBeenCalledTimes(2);
        expect(sessionState?.revokedAt).toBeNull();
    });

    it('persists refresh audit in the rotation transaction and fails closed on audit failure', async () => {
        const adminUserId = '11111111-1111-4111-8111-111111111111';
        const requestId = '22222222-2222-4222-8222-222222222222';
        const created = await createAdminSession({
            adminUserId,
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });

        const rotated = await rotateRefreshToken(created.session.id, created.refreshToken, {
            now: new Date('2026-07-15T09:01:00.000Z'),
            audit: { requestId, requestMethod: 'POST' },
        });
        expect(rotated.rotated).toBe(true);
        if (!rotated.rotated) throw new Error('Expected token rotation');
        expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                adminUserId,
                action: 'ADMIN_SESSION_REFRESHED',
                requestId,
            }),
        }));
        expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls[0])).not.toContain(created.refreshToken);

        mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        await expect(rotateRefreshToken(created.session.id, rotated.refreshToken, {
            now: new Date('2026-07-15T09:02:00.000Z'),
            audit: { requestId, requestMethod: 'POST' },
        })).rejects.toThrow('audit unavailable');
    });

    it('revokes the entire session when a token from two rotations ago is replayed', async () => {
        const created = await createAdminSession({ adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN });
        const firstRotation = await rotateRefreshToken(created.session.id, created.refreshToken, { now: new Date('2026-07-15T09:01:00.000Z') });
        expect(firstRotation.rotated).toBe(true);
        if (!firstRotation.rotated) throw new Error('Expected first rotation');
        const secondRotation = await rotateRefreshToken(created.session.id, firstRotation.refreshToken, { now: new Date('2026-07-15T09:02:00.000Z') });
        expect(secondRotation.rotated).toBe(true);
        if (!secondRotation.rotated) throw new Error('Expected second rotation');

        const replay = await rotateRefreshToken(created.session.id, created.refreshToken, { now: new Date('2026-07-15T09:03:00.000Z') });
        expect(replay).toMatchObject({ reused: true, reason: 'refresh_token_reuse_detected' });
        expect(await isSessionActive(created.session.id, new Date('2026-07-15T09:03:00.000Z'))).toBe(false);
    });

    it('treats idle-expired and absolute-expired sessions as inactive', async () => {
        const created = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_TOTP,
            now: new Date('2026-07-15T09:00:00.000Z'),
        });

        expect(await isSessionActive(created.session.id, new Date('2026-07-15T09:29:59.999Z'))).toBe(true);
        expect(await isSessionActive(created.session.id, new Date('2026-07-15T09:30:00.000Z'))).toBe(false);
        expect(await isSessionActive(created.session.id, new Date('2026-07-15T17:00:00.000Z'))).toBe(false);
    });

    it('returns false for revoked sessions', async () => {
        const created = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.RECOVERY,
        });

        await revokeSession(created.session.id, 'manual_revocation', new Date('2026-07-15T09:10:00.000Z'));

        expect(await isSessionActive(created.session.id, new Date('2026-07-15T09:10:00.000Z'))).toBe(false);
    });

    it('rejects malformed or short refresh tokens safely before any transaction work', async () => {
        const created = await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });

        const result = await rotateRefreshToken(created.session.id, 'too-short');

        expect(result).toMatchObject({ rotated: false, reused: false, reason: 'invalid_token', session: null });
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('fails closed when ADMIN_SESSION_HMAC_SECRET is missing', async () => {
        delete process.env.ADMIN_SESSION_HMAC_SECRET;

        await expect(createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        })).rejects.toThrow('ADMIN_SESSION_HMAC_SECRET is required for admin session hashing.');

        expect(mockPrisma.adminSession.create).not.toHaveBeenCalled();
    });

    it('fails closed when ADMIN_SESSION_HMAC_SECRET matches JWT_SECRET', async () => {
        process.env.ADMIN_SESSION_HMAC_SECRET = 'tenant-jwt-secret-that-is-definitely-separate';

        await expect(createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        })).rejects.toThrow('ADMIN_SESSION_HMAC_SECRET must be separate from JWT_SECRET.');

        expect(mockPrisma.adminSession.create).not.toHaveBeenCalled();
    });

    it('can revoke all active admin sessions for a user', async () => {
        await createAdminSession({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });

        const result = await revokeAllAdminSessions('admin-1', 'password_changed', new Date('2026-07-15T09:20:00.000Z'));

        expect(result).toEqual({ count: 1 });
        expect(sessionState?.revokedAt).toEqual(new Date('2026-07-15T09:20:00.000Z'));
        expect(sessionState?.revokeReason).toBe('password_changed');
    });
});
