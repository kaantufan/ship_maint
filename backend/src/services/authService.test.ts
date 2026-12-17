import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { UserRole } from '@prisma/client';
import crypto from 'crypto';
import { createMockPrisma, MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { buildUser, buildRefreshToken, resetFactoryCounters } from '../__tests__/helpers/factories';

// ─── Mocks ──────────────────────────────────────────────────────────────────

// vi.hoisted ensures mockPrisma is available when vi.mock factories run (they are hoisted).
// The `vi` object is available as a parameter inside the hoisted callback.
const { mockPrisma } = vi.hoisted(() => {
    // We must inline mock creation here since createMockPrisma can't be imported
    // in a hoisted context.
    // Note: inside vi.hoisted, vi is NOT in scope but we can use globalThis.__vitest_mocker__
    // or simply build plain objects — mock functions will be re-wrapped by vitest.
    // Actually, the simplest approach: return a marker and populate later.
    return { mockPrisma: {} as any };
});
const mockBcryptCompare = vi.hoisted(() => vi.fn());
const {
    mockJwtDecode,
    mockRedisSetRevokedToken,
    mockRedisIsRevokedToken,
    mockRedisIsRevokedTokenStrict,
    mockRedisFindRevokedTokens,
} = vi.hoisted(() => ({
    mockJwtDecode: vi.fn(),
    mockRedisSetRevokedToken: vi.fn(),
    mockRedisIsRevokedToken: vi.fn(),
    mockRedisIsRevokedTokenStrict: vi.fn(),
    mockRedisFindRevokedTokens: vi.fn(),
}));

// Populate mockPrisma with mock models BEFORE vi.mock references it.
// Because vi.hoisted runs first and vi.mock factory captures the reference,
// we mutate the object in-place.
(function populateMockPrisma() {
    function makeMockModel() {
        return {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            createMany: vi.fn().mockResolvedValue({ count: 0 }),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            delete: vi.fn().mockResolvedValue({}),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
            count: vi.fn().mockResolvedValue(0),
            aggregate: vi.fn().mockResolvedValue({}),
            groupBy: vi.fn().mockResolvedValue([]),
        };
    }

    const models = [
        'user', 'company', 'facility', 'system', 'part',
        'maintenanceRecord', 'inventoryItem', 'stockMovement',
        'workOrder', 'workOrderChecklist', 'notification',
        'refreshToken', 'adminUser', 'rank', 'supplier',
        'facilityAssignment', 'partAssignment', 'tenantDomain',
        'auditLog', 'document', 'facilityType', 'maintenanceType',
        'loginAttempt', 'deviceSession', 'notificationOutbox', 'mobileDevice',
    ];

    for (const m of models) {
        mockPrisma[m] = makeMockModel();
    }
    mockPrisma.$queryRaw = vi.fn().mockResolvedValue([]);
    mockPrisma.$queryRawUnsafe = vi.fn().mockResolvedValue([]);
    mockPrisma.$executeRaw = vi.fn().mockResolvedValue(0);
    mockPrisma.$executeRawUnsafe = vi.fn().mockResolvedValue(0);
    mockPrisma.$transaction = vi.fn().mockImplementation((fn: any) => {
        if (typeof fn === 'function') return fn(mockPrisma);
        return Promise.all(fn);
    });
    mockPrisma.$connect = vi.fn().mockResolvedValue(undefined);
    mockPrisma.$disconnect = vi.fn().mockResolvedValue(undefined);
})();

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

vi.mock('jsonwebtoken', () => ({
    default: {
        sign: vi.fn().mockReturnValue('mock-jwt-access-token'),
        verify: vi.fn(),
        decode: mockJwtDecode,
    },
}));

vi.mock('./cacheInvalidator', () => ({
    redisSetRevokedToken: mockRedisSetRevokedToken,
    redisIsRevokedToken: mockRedisIsRevokedToken,
    redisIsRevokedTokenStrict: mockRedisIsRevokedTokenStrict,
    redisFindRevokedTokens: mockRedisFindRevokedTokens,
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-minimum-16-chars!!',
        jwtAccessExpiresIn: '15m',
        jwtRefreshExpiresIn: '7d',
    },
}));

vi.mock('bcryptjs', () => ({
    default: { compare: mockBcryptCompare },
}));

// Import AFTER mocks are set up
import {
    AuthService,
    authService,
    DeviceLimitReachedError,
    LOGIN_LOCKOUT_POLICY,
    loginSourceNetworkKey,
    RefreshAlreadyRotatedError,
    REFRESH_ROTATION_RETRY_GRACE_MS,
} from './authService';
import jwt from 'jsonwebtoken';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';

// ─── Helpers ────────────────────────────────────────────────────────────────

function hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function resetLoginAttemptMocks() {
    const la = (mockPrisma as any).loginAttempt;
    for (const method of Object.keys(la)) {
        if (typeof la[method]?.mockReset === 'function') {
            la[method].mockReset();
            la[method].mockResolvedValue(
                method === 'findMany' || method === 'groupBy' ? [] : method === 'count' ? 0 : null
            );
        }
    }
}

function buildAuthorizationState(overrides: Record<string, unknown> = {}) {
    return {
        id: 'user-1',
        companyId: 'company-1',
        email: 'test@test.com',
        username: 'test-user',
        name: 'Test User',
        passwordHash: 'hashed-password',
        role: 'ADMIN',
        invitedById: null,
        rankId: null,
        rank: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-14T00:00:00.123Z'),
        company: {
            id: 'company-1',
            name: 'Test Company',
            terminology: {},
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        },
        ...overrides,
    };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('AuthService', () => {
    let service: AuthService;

    beforeEach(() => {
        vi.clearAllMocks();
        resetFactoryCounters();
        resetLoginAttemptMocks();

        // Reset refreshToken mock defaults
        mockPrisma.refreshToken.create.mockResolvedValue({});
        mockPrisma.refreshToken.findUnique.mockResolvedValue(null);
        mockPrisma.refreshToken.update.mockResolvedValue({});
        mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });
        mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
        mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 0 });
        mockPrisma.deviceSession.findFirst.mockResolvedValue(null);
        mockPrisma.deviceSession.findMany.mockResolvedValue([]);
        mockPrisma.deviceSession.create.mockResolvedValue({});
        mockPrisma.mobileDevice.count.mockResolvedValue(0);
        mockPrisma.notificationOutbox.create.mockResolvedValue({ id: 'security-outbox-1' });
        mockPrisma.notificationOutbox.findMany.mockResolvedValue([]);
        mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState());
        mockBcryptCompare.mockResolvedValue(true);
        mockJwtDecode.mockReturnValue({ exp: Math.ceil(Date.now() / 1000) + 900 });
        mockRedisSetRevokedToken.mockResolvedValue(undefined);
        mockRedisIsRevokedToken.mockResolvedValue(false);
        mockRedisIsRevokedTokenStrict.mockResolvedValue(false);
        mockRedisFindRevokedTokens.mockResolvedValue(new Set());

        service = new AuthService();
    });

    describe('access-token revocation', () => {
        it('acknowledges revocation only after the durable Redis write completes', async () => {
            let releaseWrite: (() => void) | undefined;
            mockRedisSetRevokedToken.mockImplementationOnce(() => new Promise<void>((resolve) => {
                releaseWrite = resolve;
            }));
            let completed = false;

            const revocation = service.revokeAccessToken('valid-access-token').then(() => {
                completed = true;
            });
            await Promise.resolve();

            expect(completed).toBe(false);
            expect(mockRedisSetRevokedToken).toHaveBeenCalledWith(
                hashToken('valid-access-token'),
                expect.any(Number),
            );
            releaseWrite?.();
            await revocation;
            expect(completed).toBe(true);
            await expect(service.isAccessTokenRevoked('valid-access-token')).resolves.toBe(true);
        });

        it('propagates a durable Redis write failure to the logout boundary', async () => {
            mockRedisSetRevokedToken.mockRejectedValueOnce(new Error('redis unavailable'));

            await expect(service.revokeAccessToken('valid-access-token')).rejects.toThrow(
                'redis unavailable',
            );
            await expect(service.isAccessTokenRevoked('valid-access-token')).resolves.toBe(true);
        });
    });

    describe('generateLoginSession', () => {
        const request = {
            ip: '10.0.0.5',
            headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' },
        };
        const liveToken = { expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null };
        const longAgo = new Date(Date.now() - 8 * 86_400_000);

        it('retires long-dead sessions before counting without touching the authorization version', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ role: 'TECHNICIAN' }));
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 3 });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-live', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-live', lastActiveAt: new Date(), refreshToken: liveToken },
                { id: 'device-expired', userAgent: 'Safari/17 (Macintosh)', refreshTokenId: 'rt-expired', lastActiveAt: longAgo, refreshToken: { expiresAt: new Date(Date.now() - 1000), revokedAt: null } },
                { id: 'device-revoked', userAgent: 'Edg/120 (Linux)', refreshTokenId: 'rt-revoked', lastActiveAt: longAgo, refreshToken: { expiresAt: new Date(Date.now() + 1000), revokedAt: new Date() } },
                { id: 'device-purged', userAgent: 'Opera/100 (Linux)', refreshTokenId: null, lastActiveAt: longAgo, refreshToken: null },
            ]);

            const result = await service.generateLoginSession('user-1', 'company-1', 'password123', request);

            expect(result).toEqual(expect.objectContaining({ isNewDevice: true, staleDeviceAccessRevoked: false }));
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { id: { in: ['rt-expired', 'rt-revoked'] }, userId: 'user-1', companyId: 'company-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: { id: { in: ['device-expired', 'device-revoked', 'device-purged'] }, userId: 'user-1', companyId: 'company-1', isActive: true },
                data: { isActive: false, deleteConfirmToken: null, deleteConfirmExpires: null },
            });
            // No live access token can come from them, and a bump would also void the user's mobile session.
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).toHaveBeenCalledOnce();
        });

        it('invalidates every access token when a retired session was active within the access-token lifetime', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ role: 'TECHNICIAN' }));
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 2 });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-old', userAgent: 'Safari/17 (Macintosh)', refreshTokenId: null, lastActiveAt: longAgo, refreshToken: null },
                // Refreshed ten minutes ago, then its token was revoked: that access token may still be valid.
                { id: 'device-just-revoked', userAgent: 'Edg/120 (Linux)', refreshTokenId: 'rt-revoked', lastActiveAt: new Date(Date.now() - 10 * 60_000), refreshToken: { expiresAt: new Date(Date.now() + 86_400_000), revokedAt: new Date() } },
            ]);

            const result = await service.generateLoginSession('user-1', 'company-1', 'password123', request);

            expect(result).toEqual(expect.objectContaining({ staleDeviceAccessRevoked: true }));
            const previousUpdatedAt = buildAuthorizationState().updatedAt;
            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
                where: { id: 'user-1', updatedAt: previousUpdatedAt },
                data: { updatedAt: expect.any(Date) },
            });
            // The new access token carries the bumped authorization version, not the one just invalidated.
            const bumped = mockPrisma.user.updateMany.mock.calls[0][0].data.updatedAt as Date;
            expect(bumped.getTime()).toBeGreaterThan(previousUpdatedAt.getTime());
            expect(mockPrisma.deviceSession.create).toHaveBeenCalledOnce();
        });

        it('keeps refusing a new device while the limit is reached by sessions that can still refresh', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ role: 'TECHNICIAN' }));
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-1', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-1', refreshToken: liveToken },
                { id: 'device-2', userAgent: 'Safari/17 (Macintosh)', refreshTokenId: 'rt-2', refreshToken: liveToken },
                { id: 'device-dead', userAgent: 'Opera/100 (Linux)', refreshTokenId: null, lastActiveAt: longAgo, refreshToken: null },
            ]);

            await expect(service.generateLoginSession('user-1', 'company-1', 'password123', request))
                .rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED', maxDevices: 2 });
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
        });

        it('counts live mobile installations against the same two-device limit', async () => {
            const state = buildAuthorizationState();
            mockPrisma.user.findFirst.mockResolvedValue(state);
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-1', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-1', lastActiveAt: new Date(), refreshToken: liveToken },
            ]);
            mockPrisma.mobileDevice.count.mockResolvedValue(1);

            await expect(service.generateLoginSession('user-1', 'company-1', 'password123', request))
                .rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED', maxDevices: 2 });
            expect(mockPrisma.mobileDevice.count).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    companyId: 'company-1', userId: 'user-1', isActive: true, revokedAt: null,
                    refreshExpiresAt: { gt: expect.any(Date) },
                    authzFingerprint: buildUserAuthorizationVersion(state as never),
                }),
            });
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
        });

        describe('mobile installations by authorization fingerprint', () => {
            // Mobile refresh revokes a device whose fingerprint is not current, so only a current one is live.
            const loginWithMobileFingerprint = (fingerprint: (current: string) => string) => {
                const state = buildAuthorizationState();
                mockPrisma.user.findFirst.mockResolvedValue(state);
                mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
                mockPrisma.deviceSession.findMany.mockResolvedValue([
                    { id: 'device-1', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-1', lastActiveAt: new Date(), refreshToken: liveToken },
                ]);
                const device = { authzFingerprint: fingerprint(buildUserAuthorizationVersion(state as never)) };
                mockPrisma.mobileDevice.count.mockImplementation(async ({ where }: { where: { authzFingerprint: string } }) => (
                    device.authzFingerprint === where.authzFingerprint ? 1 : 0
                ));
                return service.generateLoginSession('user-1', 'company-1', 'password123', request);
            };

            it('does not count an installation whose fingerprint is stale', async () => {
                await expect(loginWithMobileFingerprint(() => `v2:${'0'.repeat(64)}`)).resolves.toBeTruthy();
                expect(mockPrisma.deviceSession.create).toHaveBeenCalledOnce();
            });

            it('counts an installation whose fingerprint is current', async () => {
                await expect(loginWithMobileFingerprint((current) => current))
                    .rejects.toMatchObject({ code: 'DEVICE_LIMIT_REACHED', maxDevices: 2 });
                expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
            });
        });

        it('admits a new browser when one web session and no mobile device are live', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-1', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-1', lastActiveAt: new Date(), refreshToken: liveToken },
            ]);

            await expect(service.generateLoginSession('user-1', 'company-1', 'password123', request)).resolves.toBeTruthy();
            expect(mockPrisma.deviceSession.create).toHaveBeenCalledOnce();
        });

        it('lets the same browser sign in again while two devices are live', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-1', userAgent: request.headers['user-agent'], refreshTokenId: 'rt-1', lastActiveAt: new Date(), refreshToken: liveToken },
                { id: 'device-2', userAgent: 'Safari/17 (Macintosh)', refreshTokenId: 'rt-2', lastActiveAt: new Date(), refreshToken: liveToken },
            ]);
            mockPrisma.mobileDevice.count.mockResolvedValue(1);

            const result = await service.generateLoginSession('user-1', 'company-1', 'password123', request);

            expect(result).toEqual(expect.objectContaining({ isNewDevice: false }));
            expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
        });

        it('relinks the same browser even when its own token expired, without retiring it', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([{
                id: 'device-1',
                userAgent: request.headers['user-agent'],
                refreshTokenId: null,
                refreshToken: null,
            }]);

            const result = await service.generateLoginSession('user-1', 'company-1', 'password123', request);

            expect(result).toEqual(expect.objectContaining({ isNewDevice: false, staleDeviceAccessRevoked: false }));
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledTimes(1);
        });

        it('creates the refresh token and linked device in one transaction', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.findMany.mockResolvedValue([]);

            const result = await service.generateLoginSession(
                'user-1', 'company-1', 'password123', request,
            );

            expect(result).toEqual(expect.objectContaining({
                accessToken: 'mock-jwt-access-token',
                refreshToken: expect.stringMatching(/^[0-9a-f]{128}$/),
                isNewDevice: true,
                user: expect.objectContaining({
                    id: 'user-1',
                    email: 'test@test.com',
                    role: 'ADMIN',
                    companyId: 'company-1',
                }),
            }));
            expect(mockBcryptCompare).toHaveBeenCalledWith('password123', 'hashed-password');
            expect(mockPrisma.deviceSession.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    userId: 'user-1',
                    companyId: 'company-1',
                    refreshTokenId: 'refresh-new',
                    ipAddress: '10.0.0.5',
                }),
            });
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    eventType: 'SECURITY_NEW_DEVICE_LOGIN',
                    recipientId: 'user-1',
                    recipientEmailSnapshot: null,
                    payload: expect.objectContaining({
                        browser: 'Chrome 120',
                        os: 'Windows',
                        ipAddress: '10.0.0.5',
                    }),
                }),
            }));
        });

        describe('new-device mail after a logout', () => {
            const newDeviceMails = () => mockPrisma.notificationOutbox.create.mock.calls
                .filter((args: unknown[]) => (args[0] as { data: { eventType: string } }).data.eventType === 'SECURITY_NEW_DEVICE_LOGIN');
            type History = { userAgent: string; ipAddress: string; lastIpAddress: string; lastActiveAt?: Date };
            const loginWithHistory = async (history: History[]) => {
                mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
                // First read: active sessions (none, the user logged out). Second: switched-off ones, filtered
                // by the query's lastActiveAt bounds as the database would.
                mockPrisma.deviceSession.findMany.mockResolvedValueOnce([]).mockImplementationOnce(async (
                    args: { where: { lastActiveAt: { gte: Date; gt: Date } } },
                ) => history
                    .map((session) => ({ ...session, lastActiveAt: session.lastActiveAt ?? new Date(Date.now() - 3_600_000) }))
                    .filter((session) => session.lastActiveAt >= args.where.lastActiveAt.gte
                        && session.lastActiveAt > args.where.lastActiveAt.gt));
                return service.generateLoginSession('user-1', 'company-1', 'password123', request);
            };
            const sameBrowser = 'Mozilla/5.0 (Windows NT 10.0) Chrome/121.0';
            const sameDevice = { userAgent: sameBrowser, ipAddress: '10.0.0.77', lastIpAddress: '10.0.0.77' };

            it('does not mail after a plain logout and re-login on the same browser and network', async () => {
                const result = await loginWithHistory([sameDevice]);

                expect(result?.isNewDevice).toBe(true);
                expect(mockPrisma.deviceSession.create).toHaveBeenCalledOnce();
                expect(newDeviceMails()).toHaveLength(0);
                expect(mockPrisma.deviceSession.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
                    where: {
                        userId: 'user-1',
                        companyId: 'company-1',
                        isActive: false,
                        lastActiveAt: { gte: expect.any(Date), gt: buildAuthorizationState().updatedAt },
                    },
                }));
                const since = mockPrisma.deviceSession.findMany.mock.calls.at(-1)?.[0].where.lastActiveAt.gte as Date;
                expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(30 * 86_400_000 - 5_000);
                expect(Date.now() - since.getTime()).toBeLessThanOrEqual(30 * 86_400_000 + 5_000);
            });

            it('mails again once the same device was last seen more than 30 days ago', async () => {
                await loginWithHistory([{ ...sameDevice, lastActiveAt: new Date(Date.now() - 31 * 86_400_000) }]);

                expect(newDeviceMails()).toHaveLength(1);
            });

            // Each of these moves the user row's updatedAt past the old session's last activity (they are
            // pinned below and in routes/auth.test.ts); a plain logout does not.
            it.each(['a device removal', 'log out everywhere', 'a password change', 'refresh-token reuse detection'])(
                'mails for the same browser and network after %s', async () => {
                    mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ updatedAt: new Date(Date.now() - 600_000) }));

                    await loginWithHistory([sameDevice]);

                    expect(newDeviceMails()).toHaveLength(1);
                },
            );

            it('also recognises the network the old session was last active on', async () => {
                await loginWithHistory([{ userAgent: sameBrowser, ipAddress: '192.0.2.4', lastIpAddress: '10.0.0.200' }]);

                expect(newDeviceMails()).toHaveLength(0);
            });

            it.each([
                ['the same browser on another network', { userAgent: sameBrowser, ipAddress: '10.0.1.5', lastIpAddress: '10.0.1.5' }],
                ['another browser on the same network', { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/121.0', ipAddress: '10.0.0.5', lastIpAddress: '10.0.0.5' }],
                ['the same browser on another OS on the same network', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/121.0', ipAddress: '10.0.0.5', lastIpAddress: '10.0.0.5' }],
            ])('still mails for %s', async (_label, history) => {
                await loginWithHistory([history]);

                expect(newDeviceMails()).toHaveLength(1);
            });

            it('still mails a first login and a login whose address is not an IP', async () => {
                await loginWithHistory([]);
                expect(newDeviceMails()).toHaveLength(1);

                mockPrisma.notificationOutbox.create.mockClear();
                mockPrisma.deviceSession.findMany.mockClear();
                mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
                mockPrisma.deviceSession.findMany.mockResolvedValue([]);
                await service.generateLoginSession('user-1', 'company-1', 'password123', { headers: request.headers });
                expect(newDeviceMails()).toHaveLength(1);
                // No network to compare, so the history is not even read.
                expect(mockPrisma.deviceSession.findMany).toHaveBeenCalledTimes(1);
            });
        });

        it('revokes the previous same-device token before relinking the device', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([{
                id: 'device-1',
                userAgent: request.headers['user-agent'],
                refreshTokenId: 'refresh-old',
                lastActiveAt: new Date(),
            }]);

            const result = await service.generateLoginSession(
                'user-1', 'company-1', 'password123', request,
            );

            expect(result?.isNewDevice).toBe(false);
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'refresh-old',
                    userId: 'user-1',
                    companyId: 'company-1',
                    revokedAt: null,
                },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'device-1',
                    userId: 'user-1',
                    companyId: 'company-1',
                    isActive: true,
                },
                data: expect.objectContaining({ refreshTokenId: 'refresh-new' }),
            });
        });

        it('rejects a third device at the limit, also for an admin, without silently evicting an active session', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                role: 'ADMIN',
            }));
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-1', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-1', lastActiveAt: new Date('2026-07-03'), refreshToken: liveToken },
                { id: 'device-2', userAgent: 'Safari/17 (Macintosh)', refreshTokenId: 'rt-2', lastActiveAt: new Date('2026-07-02'), refreshToken: liveToken },
            ]);

            await expect(service.generateLoginSession(
                'user-1', 'company-1', 'password123', request,
            )).rejects.toEqual(expect.objectContaining({
                name: 'DeviceLimitReachedError',
                code: 'DEVICE_LIMIT_REACHED',
                maxDevices: 2,
            } satisfies Partial<DeviceLimitReachedError>));

            expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
        });

        it('returns null before writes when the password changed while login waited', async () => {
            mockBcryptCompare.mockResolvedValue(false);

            const result = await service.generateLoginSession(
                'user-1', 'company-1', 'stale-password', request,
            );

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
        });

        it('rejects overlong credentials before opening the tenant transaction', async () => {
            const result = await service.generateLoginSession(
                'user-1', 'company-1', `Aa1${'x'.repeat(70)}`, request,
            );

            expect(result).toBeNull();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockBcryptCompare).not.toHaveBeenCalled();
        });
    });

    describe('generateWorkspaceSelectionLoginSession', () => {
        const request = {
            ip: '10.0.0.5',
            headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' },
        };

        it('uses the verified password-hash snapshot under the user lock without a plaintext bcrypt comparison', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.findMany.mockResolvedValue([]);

            const result = await service.generateWorkspaceSelectionLoginSession(
                'user-1', 'company-1', hashToken('hashed-password'), request,
            );

            expect(result).toEqual(expect.objectContaining({ accessToken: 'mock-jwt-access-token' }));
            expect(mockBcryptCompare).not.toHaveBeenCalled();
            expect(mockPrisma.$queryRaw).toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).toHaveBeenCalledOnce();
        });

        it('refuses session issuance when a password changed after workspace selection', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ passwordHash: 'changed-hash' }));

            await expect(service.generateWorkspaceSelectionLoginSession(
                'user-1', 'company-1', hashToken('hashed-password'), request,
            )).resolves.toBeNull();
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
        });
    });

    describe('deletion-pending web login', () => {
        const request = {
            ip: '10.0.0.5',
            headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' },
        };

        it('denies a deletion-pending account before creating or relinking a web session', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                mobileDeletionRequestedAt: new Date('2026-08-05T03:00:00.000Z'),
            }));

            await expect(service.generateLoginSession(
                'user-1', 'company-1', 'password123', request,
            )).resolves.toBeNull();
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.create).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // generateTokenPair
    // ═══════════════════════════════════════════════════════════════════════

    describe('generateTokenPair', () => {
        it('should return an access token and a refresh token', async () => {
            const result = await service.generateTokenPair(
                'user-1', 'test@test.com', 'ADMIN' as any, 'company-1'
            );

            expect(result).toHaveProperty('accessToken');
            expect(result).toHaveProperty('refreshToken');
            expect(result.accessToken).toBe('mock-jwt-access-token');
            // The refresh token is a hex string from crypto.randomBytes(64)
            expect(result.refreshToken).toMatch(/^[0-9a-f]{128}$/);
        });

        it('should sign the JWT with correct payload and secret', async () => {
            await service.generateTokenPair(
                'user-1', 'admin@ship.com', 'ADMIN' as any, 'company-1'
            );

            expect(jwt.sign).toHaveBeenCalledWith(
                {
                    userId: 'user-1',
                    email: 'test@test.com',
                    role: 'ADMIN',
                    companyId: 'company-1',
                    type: 'user',
                    authzVersion: expect.stringMatching(/^v2:[0-9a-f]{64}$/),
                    securityVersion: 1,
                },
                'test-secret-minimum-16-chars!!',
                { algorithm: 'HS256', expiresIn: '15m' }
            );
        });

        it('should store the hashed refresh token in the database', async () => {
            const result = await service.generateTokenPair(
                'user-1', 'test@test.com', 'ADMIN' as any, 'company-1'
            );

            expect(mockPrisma.refreshToken.create).toHaveBeenCalledTimes(1);
            const createArgs = mockPrisma.refreshToken.create.mock.calls[0][0];
            // The stored token should be the SHA-256 hash of the raw refresh token
            expect(createArgs.data.token).toBe(hashToken(result.refreshToken));
            expect(createArgs.data.userId).toBe('user-1');
            expect(createArgs.data.companyId).toBe('company-1');
            expect(createArgs.data.expiresAt).toBeInstanceOf(Date);
        });

        it('should store user-agent and IP when request object is provided', async () => {
            const req = {
                ip: '192.168.1.100',
                headers: { 'user-agent': 'Mozilla/5.0 Test' },
            };

            await service.generateTokenPair(
                'user-1', 'test@test.com', 'ADMIN' as any, 'company-1', req
            );

            const createArgs = mockPrisma.refreshToken.create.mock.calls[0][0];
            expect(createArgs.data.userAgent).toBe('Mozilla/5.0 Test');
            expect(createArgs.data.ipAddress).toBe('192.168.1.100');
        });

        it('should store null user-agent and IP when request is not provided', async () => {
            await service.generateTokenPair(
                'user-1', 'test@test.com', 'TECHNICIAN' as any, 'company-1'
            );

            const createArgs = mockPrisma.refreshToken.create.mock.calls[0][0];
            expect(createArgs.data.userAgent).toBeNull();
            expect(createArgs.data.ipAddress).toBeNull();
        });

        it('should set refresh token expiry to approximately 7 days from now', async () => {
            await service.generateTokenPair(
                'user-1', 'test@test.com', 'ADMIN' as any, 'company-1'
            );

            const createArgs = mockPrisma.refreshToken.create.mock.calls[0][0];
            const expiresAt = createArgs.data.expiresAt as Date;
            const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
            const diff = expiresAt.getTime() - Date.now();
            // Allow 5 seconds tolerance
            expect(diff).toBeGreaterThan(sevenDaysMs - 5000);
            expect(diff).toBeLessThan(sevenDaysMs + 5000);
        });

        it('denies direct access and refresh token issuance for a deletion-pending account', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                mobileDeletionRequestedAt: new Date('2026-08-05T03:00:00.000Z'),
            }));

            await expect(service.generateTokenPair(
                'user-1', 'test@test.com', UserRole.ADMIN, 'company-1',
            )).rejects.toThrow('User authorization changed before token issuance');
            expect(jwt.sign).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // refreshTokens
    // ═══════════════════════════════════════════════════════════════════════

    describe('refreshTokens', () => {
        it('should return null when the refresh token does not exist', async () => {
            mockPrisma.refreshToken.findUnique.mockResolvedValue(null);

            const result = await service.refreshTokens('nonexistent-token');
            expect(result).toBeNull();
        });

        it('revokes rather than rotates a refresh token after a deletion request', async () => {
            const storedToken = buildRefreshToken({
                id: 'deletion-pending-refresh',
                userId: 'user-1',
                companyId: 'company-1',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86_400_000),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                mobileDeletionRequestedAt: new Date('2026-08-05T03:00:00.000Z'),
            }));

            await expect(service.refreshTokens('deletion-pending-token')).resolves.toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: 'company-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
        });

        it('should detect replay attack and revoke all user tokens when token was already revoked', async () => {
            const storedToken = buildRefreshToken({
                revokedAt: new Date(), // already revoked
                user: buildUser({ id: 'user-1' }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            const result = await service.refreshTokens('stolen-token');

            expect(result).toBeNull();
            // Should revoke all tokens for this user (replay attack detection)
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: storedToken.companyId, revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('signals a safe retry when a concurrent rotation already created an active replacement', async () => {
            const storedToken = buildRefreshToken({
                id: 'rotated-token',
                revokedAt: new Date(),
                replacedBy: 'replacement-hash',
                user: buildUser({ id: 'user-1' }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.findFirst.mockResolvedValue({ id: 'replacement-id' });

            await expect(service.refreshTokens('concurrent-old-token'))
                .rejects.toBeInstanceOf(RefreshAlreadyRotatedError);

            expect(mockPrisma.refreshToken.findFirst).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    token: 'replacement-hash',
                    userId: storedToken.userId,
                    companyId: storedToken.companyId,
                    revokedAt: null,
                    deviceSession: { is: { isActive: true } },
                }),
                select: { id: true },
            });
            expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
        });

        it('revokes the token family when a rotated token is replayed after the retry grace', async () => {
            const storedToken = buildRefreshToken({
                id: 'old-rotated-token',
                revokedAt: new Date(Date.now() - REFRESH_ROTATION_RETRY_GRACE_MS - 1),
                replacedBy: 'replacement-hash',
                user: buildUser({ id: 'user-1' }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            const result = await service.refreshTokens('replayed-old-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.findFirst).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    userId: storedToken.userId,
                    companyId: storedToken.companyId,
                    revokedAt: null,
                },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('on reuse also moves the authorization version and switches the sessions off, so the next login mails', async () => {
            const storedToken = buildRefreshToken({
                id: 'old-rotated-token',
                revokedAt: new Date(Date.now() - REFRESH_ROTATION_RETRY_GRACE_MS - 1),
                replacedBy: 'replacement-hash',
                user: buildUser({ id: 'user-1' }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            const previous = new Date('2026-11-01T00:00:00.000Z');
            mockPrisma.user.findFirst.mockResolvedValue({ updatedAt: previous });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

            await expect(service.refreshTokens('replayed-old-token')).resolves.toBeNull();

            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
                where: { id: storedToken.userId, companyId: storedToken.companyId, updatedAt: previous },
                data: { updatedAt: expect.any(Date) },
            });
            expect((mockPrisma.user.updateMany.mock.calls[0][0].data.updatedAt as Date).getTime()).toBeGreaterThan(previous.getTime());
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: { userId: storedToken.userId, companyId: storedToken.companyId, isActive: true },
                data: { isActive: false },
            });
        });

        it('a token revoked without a successor (stale tab after logout or device removal) does not sign the user out everywhere', async () => {
            const storedToken = buildRefreshToken({
                id: 'logged-out-token',
                revokedAt: new Date(Date.now() - 60_000),
                replacedBy: null,
                user: buildUser({ id: 'user-1' }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            await expect(service.refreshTokens('stale-tab-token')).resolves.toBeNull();

            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
        });

        it('should return null and revoke token when it is expired', async () => {
            const storedToken = buildRefreshToken({
                id: 'token-1',
                expiresAt: new Date(Date.now() - 1000), // expired 1 second ago
                revokedAt: null,
                user: buildUser({ id: 'user-1', isActive: true, deletedAt: null }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            const result = await service.refreshTokens('expired-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { id: 'token-1', companyId: storedToken.companyId, revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('should return null and revoke all tokens when user is inactive', async () => {
            const storedToken = buildRefreshToken({
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86400000),
                user: buildUser({ id: 'user-1', isActive: false, deletedAt: null }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                id: 'user-1',
                companyId: storedToken.companyId,
                isActive: false,
            }));

            const result = await service.refreshTokens('some-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: storedToken.companyId, revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('should return null and revoke all tokens when user is soft-deleted', async () => {
            const storedToken = buildRefreshToken({
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86400000),
                user: buildUser({ id: 'user-1', isActive: true, deletedAt: new Date() }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                id: 'user-1',
                companyId: storedToken.companyId,
                deletedAt: new Date(),
            }));

            const result = await service.refreshTokens('some-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: storedToken.companyId, revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('should issue a new token pair and revoke the old token on success', async () => {
            const user = buildUser({
                id: 'user-42',
                email: 'captain@ship.com',
                role: 'ADMIN',
                companyId: 'company-7',
                isActive: true,
                deletedAt: null,
            });
            const storedToken = buildRefreshToken({
                id: 'old-token-id',
                userId: 'user-42',
                companyId: 'company-7',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86400000),
                user,
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'new-token-id' });
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                id: 'user-42', companyId: 'company-7', email: 'captain@ship.com',
            }));
            mockPrisma.deviceSession.findFirst.mockResolvedValue({ id: 'device-1' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.refreshTokens('valid-refresh-token');

            expect(result).not.toBeNull();
            expect(result!.accessToken).toBe('mock-jwt-access-token');
            expect(result!.refreshToken).toMatch(/^[0-9a-f]{128}$/);

            // The old token should be revoked and linked to replacement
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'old-token-id',
                    userId: 'user-42',
                    companyId: 'company-7',
                    revokedAt: null,
                },
                data: {
                    revokedAt: expect.any(Date),
                    replacedBy: hashToken(result!.refreshToken),
                },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: { companyId: 'company-7', refreshTokenId: 'old-token-id' },
                data: { refreshTokenId: 'new-token-id', lastActiveAt: expect.any(Date) },
            });
        });

        it('should create a new refresh token in the database on successful rotation', async () => {
            const user = buildUser({
                id: 'user-42', isActive: true, deletedAt: null, companyId: 'c-1',
            });
            const storedToken = buildRefreshToken({
                id: 'old-token-id',
                userId: 'user-42',
                companyId: 'c-1',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86400000),
                user,
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'replacement-id' });
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                id: 'user-42', companyId: 'c-1', email: user.email, role: user.role,
            }));
            mockPrisma.deviceSession.findFirst.mockResolvedValue({ id: 'device-1' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });

            await service.refreshTokens('valid-refresh-token');

            // generateTokenPair is called internally, which calls create
            expect(mockPrisma.refreshToken.create).toHaveBeenCalledTimes(1);
        });

        it('fails closed and revokes a refresh token that has no linked active device session', async () => {
            const storedToken = buildRefreshToken({
                id: 'orphan-token',
                userId: 'user-42',
                companyId: 'company-7',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86_400_000),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                id: 'user-42', companyId: 'company-7',
            }));
            mockPrisma.deviceSession.findFirst.mockResolvedValue(null);
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.refreshTokens('orphan-refresh-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'orphan-token',
                    userId: 'user-42',
                    companyId: 'company-7',
                    revokedAt: null,
                },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.refreshToken.create).not.toHaveBeenCalled();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // revokeToken
    // ═══════════════════════════════════════════════════════════════════════

    describe('revokeToken', () => {
        it('should return true when a token is successfully revoked', async () => {
            const storedToken = {
                id: 'token-id',
                token: hashToken('some-refresh-token'),
                userId: 'user-1',
                companyId: 'company-1',
                revokedAt: null,
                replacedBy: null,
            };
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.revokeToken('some-refresh-token');
            expect(result).toBe(true);

            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    id: { in: ['token-id'] },
                    userId: 'user-1',
                    companyId: 'company-1',
                    revokedAt: null,
                },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: {
                    companyId: 'company-1',
                    refreshTokenId: { in: ['token-id'] },
                    isActive: true,
                },
                data: { isActive: false },
            });
            // A plain logout leaves the user row alone, so the same device stays known for the new-device mail.
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('should return false when token does not exist or is already revoked', async () => {
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

            const result = await service.revokeToken('nonexistent-token');
            expect(result).toBe(false);
        });
    });

    describe('device session removal', () => {
        it('queues a digest-only deletion confirmation and supersedes only the same device', async () => {
            mockPrisma.user.findFirst.mockResolvedValue({
                id: 'user-1', isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
            });
            mockPrisma.deviceSession.findFirst.mockResolvedValue({
                id: 'device-1', deleteConfirmToken: null, deleteConfirmExpires: null,
            });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.notificationOutbox.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.notificationOutbox.findMany.mockResolvedValue([
                { id: 'same-old', invitationId: 'old-intent', invitationExpiresAt: new Date(), payload: { sessionId: 'device-1' } },
                { id: 'other-live', invitationId: 'other-intent', invitationExpiresAt: new Date(), payload: { sessionId: 'device-2' } },
            ]);

            await expect(service.requestDeviceSessionRemoval(
                'company-1', 'user-1', 'device-1',
            )).resolves.toBe(true);

            const tokenWrite = mockPrisma.deviceSession.updateMany.mock.calls[0][0].data;
            expect(tokenWrite.deleteConfirmToken).toMatch(/^[0-9a-f]{64}$/);
            expect(mockPrisma.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ id: { in: ['same-old'] } }),
            }));
            expect(JSON.stringify(mockPrisma.notificationOutbox.updateMany.mock.calls)).not.toContain('other-live');
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    eventType: 'SECURITY_DEVICE_DELETION_CONFIRMATION',
                    recipientEmailSnapshot: null,
                    payload: { sessionId: 'device-1' },
                }),
            }));
        });

        it('rejects complaint suppression before device or outbox mutation', async () => {
            mockPrisma.user.findFirst.mockResolvedValue({
                id: 'user-1', isActive: true, deletedAt: null,
                emailDeliveryComplaintAt: new Date(),
            });

            await expect(service.requestDeviceSessionRemoval(
                'company-1', 'user-1', 'device-1',
            )).rejects.toMatchObject({ code: 'SECURITY_EMAIL_COMPLAINT_SUPPRESSED' });

            expect(mockPrisma.deviceSession.findFirst).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.notificationOutbox.create).not.toHaveBeenCalled();
        });

        it('propagates outbox creation failure through the producer transaction', async () => {
            mockPrisma.user.findFirst.mockResolvedValue({
                id: 'user-1', isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
            });
            mockPrisma.deviceSession.findFirst.mockResolvedValue({
                id: 'device-1', deleteConfirmToken: null, deleteConfirmExpires: null,
            });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.notificationOutbox.findMany.mockResolvedValue([]);
            mockPrisma.notificationOutbox.create.mockRejectedValueOnce(new Error('outbox unavailable'));

            await expect(service.requestDeviceSessionRemoval(
                'company-1', 'user-1', 'device-1',
            )).rejects.toThrow('outbox unavailable');
        });

        it('locks the owner and revokes the current linked token before force removal', async () => {
            mockPrisma.deviceSession.findFirst.mockResolvedValue({
                id: 'device-1',
                refreshTokenId: 'refresh-current',
            });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            const ownerUpdatedAt = new Date('2026-07-14T00:00:00.123Z');
            mockPrisma.user.findFirst.mockResolvedValue({ updatedAt: ownerUpdatedAt });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.removeDeviceSession(
                'company-1', 'user-1', 'device-1',
            );

            expect(result).toBe(true);
            expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'refresh-current',
                    userId: 'user-1',
                    companyId: 'company-1',
                    revokedAt: null,
                },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 'device-1',
                    userId: 'user-1',
                    companyId: 'company-1',
                    isActive: true,
                },
                data: {
                    isActive: false,
                    deleteConfirmToken: null,
                    deleteConfirmExpires: null,
                },
            });
            expect(mockPrisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
                mockPrisma.deviceSession.findFirst.mock.invocationCallOrder[0],
            );
            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
                where: { id: 'user-1', updatedAt: ownerUpdatedAt },
                data: { updatedAt: expect.any(Date) },
            });
            expect(
                mockPrisma.user.updateMany.mock.calls[0][0].data.updatedAt.getTime(),
            ).toBeGreaterThan(ownerUpdatedAt.getTime());
        });

        it('re-reads and consumes a confirmation token under the owner lock', async () => {
            mockPrisma.deviceSession.findFirst
                .mockResolvedValueOnce({
                    id: 'device-1',
                    userId: 'user-1',
                    companyId: 'company-1',
                })
                .mockResolvedValueOnce({
                    id: 'device-1',
                    refreshTokenId: 'refresh-current',
                    deleteConfirmToken: 'confirm-token',
                    deleteConfirmExpires: new Date(Date.now() + 60_000),
                });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.user.findFirst.mockResolvedValue({
                updatedAt: new Date('2026-07-14T00:00:00.123Z'),
            });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.confirmDeviceSessionRemoval('confirm-token');

            expect(result).toEqual({
                sessionId: 'device-1',
                userId: 'user-1',
                companyId: 'company-1',
            });
            expect(mockPrisma.deviceSession.findFirst).toHaveBeenNthCalledWith(2, {
                where: {
                    id: 'device-1',
                    userId: 'user-1',
                    companyId: 'company-1',
                    deleteConfirmExpires: { gt: expect.any(Date) },
                    isActive: true,
                },
                select: {
                    id: true,
                    refreshTokenId: true,
                    deleteConfirmToken: true,
                    deleteConfirmExpires: true,
                },
            });
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // recordLoginAttempt
    // ═══════════════════════════════════════════════════════════════════════

    describe('recordLoginAttempt', () => {
        it('should store a successful login attempt', async () => {
            await service.recordLoginAttempt(
                'user@test.com', '10.0.0.1', true, 'company-1', 'Chrome/99'
            );

            expect((mockPrisma as any).loginAttempt.create).toHaveBeenCalledWith({
                data: {
                    email: 'user@test.com',
                    ipAddress: '10.0.0.1',
                    success: true,
                    companyId: 'company-1',
                    userAgent: 'Chrome/99',
                },
            });
        });

        it('should store a failed login attempt', async () => {
            await service.recordLoginAttempt(
                'attacker@evil.com', '192.168.1.1', false, 'company-1', undefined
            );

            expect((mockPrisma as any).loginAttempt.create).toHaveBeenCalledWith({
                data: {
                    email: 'attacker@evil.com',
                    ipAddress: '192.168.1.1',
                    success: false,
                    companyId: 'company-1',
                    userAgent: undefined,
                },
            });
        });

        it('stores a shared-host attempt with a null company (AUTHN-01)', async () => {
            await service.recordLoginAttempt('shared:User@Test.com', '10.0.0.1', false, null, 'Chrome/99');

            expect(mockPrisma.loginAttempt.create).toHaveBeenCalledWith({
                data: {
                    email: 'shared:user@test.com',
                    ipAddress: '10.0.0.1',
                    success: false,
                    companyId: null,
                    userAgent: 'Chrome/99',
                },
            });
        });

        it('normalizes identifiers before storing tenant-scoped attempts', async () => {
            await service.recordLoginAttempt(
                '  User@Test.COM  ', '192.168.1.1', false, 'company-2', 'Firefox/120'
            );

            expect(mockPrisma.loginAttempt.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    email: 'user@test.com',
                    companyId: 'company-2',
                }),
            });
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // checkAccountLock
    // ═══════════════════════════════════════════════════════════════════════

    describe('checkAccountLock', () => {
        const NOW = new Date('2026-10-28T12:00:00.000Z').getTime();
        const MIN = 60 * 1000;
        const ATTACKER = '203.0.113.7';
        const VICTIM = '198.51.100.20';

        /** Builds newest-first failure rows as the DB query returns them. */
        function failures(...groups: Array<{ ip: string; count: number; ageMs?: number; spacingMs?: number }>) {
            const rows = groups.flatMap(({ ip, count, ageMs = MIN, spacingMs = 1000 }) => (
                Array.from({ length: count }, (_, i) => ({
                    ipAddress: ip,
                    createdAt: new Date(NOW - ageMs - i * spacingMs),
                }))
            ));
            return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        }

        /** Emulates the bounded, newest-first, 24h-window query. */
        function seed(rows: Array<{ ipAddress: string; createdAt: Date }>) {
            type FailureWindowQuery = { where: { createdAt: { gte: Date } }; take: number };
            mockPrisma.loginAttempt.findMany.mockImplementation(async (args: FailureWindowQuery) => (
                rows
                    .filter((row) => row.createdAt >= args.where.createdAt.gte)
                    .slice(0, args.take)
            ));
        }

        beforeEach(() => {
            vi.useFakeTimers();
            vi.setSystemTime(NOW);
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('returns unlocked when there are no recent failures', async () => {
            seed([]);
            await expect(service.checkAccountLock('user@test.com', 'company-1', VICTIM))
                .resolves.toEqual({ locked: false });
        });

        it('reads a bounded, newest-first, tenant-scoped failure window for the normalized identifier', async () => {
            seed([]);
            await service.checkAccountLock('  User@Test.COM  ', 'company-2', VICTIM);

            expect(mockPrisma.loginAttempt.findMany).toHaveBeenCalledWith({
                where: {
                    email: 'user@test.com',
                    companyId: 'company-2',
                    success: false,
                    createdAt: { gte: new Date(NOW - 24 * 60 * MIN) },
                },
                select: { ipAddress: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 100,
            });
        });

        it('selects the pre-tenant shared namespace with companyId IS NULL (AUTHN-01)', async () => {
            seed(failures({ ip: ATTACKER, count: 5 }));

            await expect(service.checkAccountLock('shared:user@test.com', null, ATTACKER))
                .resolves.toMatchObject({ locked: true, scope: 'source' });
            expect(mockPrisma.loginAttempt.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    email: 'shared:user@test.com',
                    companyId: null,
                    success: false,
                }),
            }));
            await expect(service.checkAccountLock('shared:user@test.com', null, VICTIM))
                .resolves.toEqual({ locked: false });
        });

        it('N-4: five failures from one network do not lock the real user on another network', async () => {
            seed(failures({ ip: ATTACKER, count: 5 }));

            await expect(service.checkAccountLock('user@test.com', 'company-1', VICTIM))
                .resolves.toEqual({ locked: false });
            const attacker = await service.checkAccountLock('user@test.com', 'company-1', ATTACKER);
            expect(attacker).toMatchObject({ locked: true, scope: 'source' });
        });

        it('keeps the per-source progressive limit: 4 failures pass, the 5th in 15 minutes locks', async () => {
            seed(failures({ ip: ATTACKER, count: 4 }));
            await expect(service.checkAccountLock('user@test.com', 'company-1', ATTACKER))
                .resolves.toEqual({ locked: false });

            seed(failures({ ip: ATTACKER, count: 5, ageMs: MIN, spacingMs: 0 }));
            await expect(service.checkAccountLock('user@test.com', 'company-1', ATTACKER))
                .resolves.toEqual({ locked: true, retryAfterMs: 14 * MIN, scope: 'source' });
        });

        it('escalates the per-source lock to one hour at 10 failures in an hour', async () => {
            // Spread over 50 minutes, so the 15-minute tier is not tripped.
            seed(failures({ ip: ATTACKER, count: 10, ageMs: 5 * MIN, spacingMs: 5 * MIN }));
            const result = await service.checkAccountLock('user@test.com', 'company-1', ATTACKER);
            // The 10th newest failure is 50 minutes old -> 10 minutes left.
            expect(result).toEqual({ locked: true, retryAfterMs: 10 * MIN, scope: 'source' });
        });

        it('caps a single network at 20 failures per day so it cannot exhaust the account budget', async () => {
            seed(failures({ ip: ATTACKER, count: 20, ageMs: 2 * 60 * MIN, spacingMs: 30 * MIN }));
            const result = await service.checkAccountLock('user@test.com', 'company-1', ATTACKER);
            expect(result).toMatchObject({ locked: true, scope: 'source' });
            await expect(service.checkAccountLock('user@test.com', 'company-1', VICTIM))
                .resolves.toEqual({ locked: false });
        });

        it('groups an IPv4 /24 so rotating addresses inside one allocation shares one budget', async () => {
            seed(Array.from({ length: 5 }, (_, i) => ({
                ipAddress: `203.0.113.${10 + i}`,
                createdAt: new Date(NOW - MIN - i * 1000),
            })));
            await expect(service.checkAccountLock('user@test.com', 'company-1', '203.0.113.200'))
                .resolves.toMatchObject({ locked: true, scope: 'source' });
            await expect(service.checkAccountLock('user@test.com', 'company-1', '203.0.114.1'))
                .resolves.toEqual({ locked: false });
        });

        it('groups an IPv6 /64 regardless of textual form', async () => {
            seed(failures({ ip: '2001:db8:1:2::a', count: 5 }));
            await expect(service.checkAccountLock('user@test.com', 'company-1', '2001:0db8:0001:0002:ffff::1'))
                .resolves.toMatchObject({ locked: true, scope: 'source' });
            await expect(service.checkAccountLock('user@test.com', 'company-1', '2001:db8:1:3::a'))
                .resolves.toEqual({ locked: false });
        });

        it('lets the real user in from a new network under a distributed attack below the global ceiling', async () => {
            // 29 failures in the last hour spread over many networks: every
            // attacker network may be locked, but the account is not.
            const rows = Array.from({ length: 29 }, (_, i) => ({
                ipAddress: `10.${i}.0.1`,
                createdAt: new Date(NOW - MIN - i * MIN),
            }));
            seed(rows);
            await expect(service.checkAccountLock('user@test.com', 'company-1', VICTIM))
                .resolves.toEqual({ locked: false });
        });

        it('locks every source once the hourly account-wide ceiling is reached', async () => {
            const rows = Array.from({ length: 30 }, (_, i) => ({
                ipAddress: `10.${i}.0.1`,
                createdAt: new Date(NOW - MIN - i * MIN),
            }));
            seed(rows);
            const result = await service.checkAccountLock('user@test.com', 'company-1', VICTIM);
            // 30th newest failure is 30 minutes old -> 30 minutes remain.
            expect(result).toEqual({ locked: true, retryAfterMs: 30 * MIN, scope: 'account' });
        });

        it('locks every source once the daily account-wide ceiling is reached', async () => {
            // 100 failures over ~25 networks spread across 23 hours: no
            // hourly or per-source tier trips, only the daily account cap.
            const rows = Array.from({ length: 100 }, (_, i) => ({
                ipAddress: `10.${i % 25}.0.1`,
                createdAt: new Date(NOW - MIN - i * 13 * MIN),
            }));
            seed(rows);
            const result = await service.checkAccountLock('user@test.com', 'company-1', VICTIM);
            expect(result).toMatchObject({ locked: true, scope: 'account' });
            expect(result.retryAfterMs).toBeGreaterThan(0);
        });

        it('falls back to strict account-wide counting when the caller has no client address', async () => {
            seed(failures({ ip: ATTACKER, count: 5 }));
            await expect(service.checkAccountLock('user@test.com', 'company-1'))
                .resolves.toMatchObject({ locked: true, scope: 'source' });
            await expect(service.checkAccountLock('user@test.com', 'company-1', 'unknown'))
                .resolves.toMatchObject({ locked: true, scope: 'source' });
        });

        it('unlocks once the triggering failures age out of their window', async () => {
            seed(failures({ ip: ATTACKER, count: 5, ageMs: 16 * MIN, spacingMs: 0 }));
            await expect(service.checkAccountLock('user@test.com', 'company-1', ATTACKER))
                .resolves.toEqual({ locked: false });
        });

        it('keeps the account-wide ceiling well above the per-source limits', () => {
            const source = Object.fromEntries(LOGIN_LOCKOUT_POLICY.source.map((r) => [r.windowMs, r.maxFailures]));
            for (const rule of LOGIN_LOCKOUT_POLICY.account) {
                expect(rule.maxFailures).toBeGreaterThanOrEqual(2 * (source[rule.windowMs] ?? 0));
            }
            // Brute-force budget per account per day must not exceed the old
            // account-wide policy (~10 per hour).
            const daily = LOGIN_LOCKOUT_POLICY.account.find((r) => r.windowMs === 24 * 60 * MIN);
            expect(daily?.maxFailures).toBeLessThanOrEqual(240);
        });
    });

    describe('loginSourceNetworkKey', () => {
        it.each([
            ['203.0.113.7', 'v4:203.0.113'],
            ['::ffff:203.0.113.7', 'v4:203.0.113'],
            ['::ffff:cb00:7107', 'v4:203.0.113'],
            ['2001:db8::1', 'v6:2001:0db8:0000:0000'],
            ['2001:0DB8:0000:0000:ffff::1', 'v6:2001:0db8:0000:0000'],
            ['[2001:db8:1:2::5]', 'v6:2001:0db8:0001:0002'],
            ['fe80::1%eth0', 'v6:fe80:0000:0000:0000'],
            ['64:ff9b::203.0.113.7', 'v6:0064:ff9b:0000:0000'],
            ['::1', 'v6:0000:0000:0000:0000'],
            ['garbage', 'raw:garbage'],
        ])('%s -> %s', (input, expected) => {
            expect(loginSourceNetworkKey(input)).toBe(expected);
        });

        it.each([undefined, null, '', '  ', 'unknown'])('returns null for %j', (input) => {
            expect(loginSourceNetworkKey(input)).toBeNull();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // cleanupExpiredTokens
    // ═══════════════════════════════════════════════════════════════════════

    describe('cleanupExpiredTokens', () => {
        it('should delete expired and revoked tokens and return count', async () => {
            mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 42 });

            const count = await service.cleanupExpiredTokens();

            expect(count).toBe(42);
            expect(mockPrisma.refreshToken.deleteMany).toHaveBeenCalledWith({
                where: {
                    OR: [
                        { expiresAt: { lt: expect.any(Date) } },
                        { revokedAt: { not: null } },
                    ],
                },
            });
        });

        it('should return 0 when there are no expired tokens', async () => {
            mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 0 });

            const count = await service.cleanupExpiredTokens();
            expect(count).toBe(0);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // cleanupOldLoginAttempts
    // ═══════════════════════════════════════════════════════════════════════

    describe('cleanupOldLoginAttempts', () => {
        it('should delete login attempts older than 30 days', async () => {
            (mockPrisma as any).loginAttempt.deleteMany.mockResolvedValue({ count: 150 });

            const count = await service.cleanupOldLoginAttempts();

            expect(count).toBe(150);
            expect((mockPrisma as any).loginAttempt.deleteMany).toHaveBeenCalledWith({
                where: {
                    createdAt: { lt: expect.any(Date) },
                },
            });
        });

        it('should return 0 when there are no old attempts', async () => {
            (mockPrisma as any).loginAttempt.deleteMany.mockResolvedValue({ count: 0 });

            const count = await service.cleanupOldLoginAttempts();
            expect(count).toBe(0);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // singleton export
    // ═══════════════════════════════════════════════════════════════════════

    describe('singleton export', () => {
        it('should export a singleton instance of AuthService', () => {
            expect(authService).toBeInstanceOf(AuthService);
        });
    });
});
