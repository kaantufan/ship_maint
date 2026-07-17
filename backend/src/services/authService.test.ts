import { describe, it, expect, vi, beforeEach } from 'vitest';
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
const mockLoggerError = vi.hoisted(() => vi.fn());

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
        'loginAttempt', 'deviceSession', 'activityLog',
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
        decode: vi.fn(),
    },
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-minimum-16-chars!!',
        jwtAccessExpiresIn: '15m',
        jwtRefreshExpiresIn: '7d',
    },
}));

vi.mock('../config/logger', () => ({
    default: { error: mockLoggerError },
}));

vi.mock('bcryptjs', () => ({
    default: { compare: mockBcryptCompare },
}));

// Import AFTER mocks are set up
import {
    AuthService,
    authService,
    DeviceLimitReachedError,
    RefreshAlreadyRotatedError,
    REFRESH_ROTATION_RETRY_GRACE_MS,
} from './authService';
import jwt from 'jsonwebtoken';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    _resetCacheInvalidatorForTesting,
    _setCacheInvalidatorClientsForTesting,
} from './cacheInvalidator';

// ─── Helpers ────────────────────────────────────────────────────────────────

function hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function userRefreshToken(companyId = 'company-1', entropy = 'a'): string {
    return `${companyId}.${entropy.repeat(128)}`;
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
        emailVerified: true,
        deletedAt: null,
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
        _resetCacheInvalidatorForTesting();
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
        mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState());
        mockBcryptCompare.mockResolvedValue(true);

        service = new AuthService();
    });

    describe('strict access-token revocation', () => {
        it('keeps the local denylist but rejects when the real Redis SET fails', async () => {
            const expiresAt = Math.floor(Date.now() / 1000) + 900;
            vi.mocked(jwt.decode).mockReturnValue({ exp: expiresAt });
            const set = vi.fn().mockRejectedValue(new Error('redis unavailable'));
            _setCacheInvalidatorClientsForTesting({ status: 'ready', set } as any, null);

            await expect(service.revokeAccessTokenStrict('access-token'))
                .rejects.toMatchObject({ code: 'REVOCATION_STORE_UNAVAILABLE' });
            await expect(service.isAccessTokenRevoked('access-token')).resolves.toBe(true);
            expect(set).toHaveBeenCalledOnce();
        });
    });

    describe('generateLoginSession', () => {
        const request = {
            ip: '10.0.0.5',
            headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' },
        };

        it('creates the refresh token and linked device in one transaction', async () => {
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.findMany.mockResolvedValue([]);

            const result = await service.generateLoginSession(
                'user-1', 'company-1', 'password123', request,
            );

            expect(result).toEqual(expect.objectContaining({
                accessToken: 'mock-jwt-access-token',
                refreshToken: expect.stringMatching(/^company-1\.[0-9a-f]{128}$/),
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

        it('rejects a new device at the limit without silently evicting an active session', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                role: 'TECHNICIAN',
            }));
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'refresh-new' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.deviceSession.findMany.mockResolvedValue([
                { id: 'device-1', userAgent: 'Firefox/120 (Linux)', refreshTokenId: 'rt-1', lastActiveAt: new Date('2026-07-03') },
                { id: 'device-2', userAgent: 'Safari/17 (Macintosh)', refreshTokenId: 'rt-2', lastActiveAt: new Date('2026-07-02') },
                { id: 'device-old', userAgent: 'Edg/120 (Linux)', refreshTokenId: 'rt-old', lastActiveAt: new Date('2026-07-01') },
            ]);

            await expect(service.generateLoginSession(
                'user-1', 'company-1', 'password123', request,
            )).rejects.toEqual(expect.objectContaining({
                name: 'DeviceLimitReachedError',
                code: 'DEVICE_LIMIT_REACHED',
                maxDevices: 3,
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
            expect(result.refreshToken).toMatch(/^company-1\.[0-9a-f]{128}$/);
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
                    authzVersion: expect.stringMatching(/^[0-9a-f]{64}$/),
                },
                'test-secret-minimum-16-chars!!',
                {
                    algorithm: 'HS256',
                    issuer: 'neryth-user',
                    audience: 'neryth-api',
                    expiresIn: '15m',
                }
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
    });

    // ═══════════════════════════════════════════════════════════════════════
    // refreshTokens
    // ═══════════════════════════════════════════════════════════════════════

    describe('refreshTokens', () => {
        it('rejects a cross-tenant global token match before starting a tenant transaction', async () => {
            const rawToken = userRefreshToken('company-a');
            const tenantDb = {
                refreshToken: { findUnique: vi.fn().mockResolvedValue(null) },
                $transaction: vi.fn(),
            };
            vi.mocked(getTenantPrisma).mockReturnValueOnce(tenantDb as any);
            mockPrisma.refreshToken.findUnique.mockResolvedValue(buildRefreshToken({
                companyId: 'company-b',
                userId: 'user-b',
            }));

            const result = await service.refreshTokens(rawToken);

            expect(result).toBeNull();
            expect(getTenantPrisma).toHaveBeenCalledWith('company-a');
            expect(tenantDb.refreshToken.findUnique).toHaveBeenCalledWith({
                where: { token: hashToken(rawToken), companyId: 'company-a' },
                select: { id: true, userId: true, companyId: true },
            });
            expect(tenantDb.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
        });

        it.each([
            ['legacy tenantless token', 'a'.repeat(128)],
            ['empty tenant', `.${'a'.repeat(128)}`],
            ['invalid tenant characters', `company id.${'a'.repeat(128)}`],
            ['short secret', 'company-1.abc'],
            ['multiple separators', `company-1.extra.${'a'.repeat(128)}`],
            ['oversized tenant', `${'a'.repeat(129)}.${'b'.repeat(128)}`],
        ])('rejects malformed refresh format (%s) without querying token storage', async (_case, rawToken) => {
            const result = await service.refreshTokens(rawToken);

            expect(result).toBeNull();
            expect(getTenantPrisma).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
        });

        it('should return null when the refresh token does not exist', async () => {
            mockPrisma.refreshToken.findUnique.mockResolvedValue(null);

            const result = await service.refreshTokens(userRefreshToken());
            expect(result).toBeNull();
        });

        it('should detect replay attack and revoke all user tokens when token was already revoked', async () => {
            const storedToken = buildRefreshToken({
                revokedAt: new Date(), // already revoked
                user: buildUser({ id: 'user-1' }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            const result = await service.refreshTokens(userRefreshToken(storedToken.companyId));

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

            await expect(service.refreshTokens(userRefreshToken(storedToken.companyId)))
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

            const result = await service.refreshTokens(userRefreshToken(storedToken.companyId));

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

        it('should return null and revoke token when it is expired', async () => {
            const storedToken = buildRefreshToken({
                id: 'token-1',
                expiresAt: new Date(Date.now() - 1000), // expired 1 second ago
                revokedAt: null,
                user: buildUser({ id: 'user-1', isActive: true, deletedAt: null }),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            const result = await service.refreshTokens(userRefreshToken(storedToken.companyId));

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

            const result = await service.refreshTokens(userRefreshToken(storedToken.companyId));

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

            const result = await service.refreshTokens(userRefreshToken(storedToken.companyId));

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

            const rawToken = userRefreshToken(storedToken.companyId);
            const result = await service.refreshTokens(rawToken);

            expect(result).not.toBeNull();
            expect(result!.accessToken).toBe('mock-jwt-access-token');
            expect(result!.refreshToken).toMatch(/^company-7\.[0-9a-f]{128}$/);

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
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    userId: 'user-42',
                    companyId: 'company-7',
                    entityId: 'device-1',
                    eventCode: 'USER_SESSION_REFRESHED',
                }),
            }));
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain(rawToken);
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain(result!.refreshToken);
        });

        it('fails closed when a successful rotation cannot persist its activity audit', async () => {
            const storedToken = buildRefreshToken({
                id: 'old-token-id',
                userId: 'user-42',
                companyId: 'company-7',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86_400_000),
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.create.mockResolvedValue({ id: 'new-token-id' });
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ id: 'user-42', companyId: 'company-7' }));
            mockPrisma.deviceSession.findFirst.mockResolvedValue({ id: 'device-1' });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));

            await expect(service.refreshTokens(userRefreshToken(storedToken.companyId)))
                .rejects.toThrow('audit unavailable');

            expect(mockPrisma.activityLog.create).toHaveBeenCalledOnce();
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

            await service.refreshTokens(userRefreshToken(storedToken.companyId));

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

            const result = await service.refreshTokens(userRefreshToken(storedToken.companyId));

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
        it('does not revoke a global token record from a different tenant envelope', async () => {
            const rawToken = userRefreshToken('company-a');
            const tenantDb = {
                refreshToken: { findUnique: vi.fn().mockResolvedValue(null) },
                $transaction: vi.fn(),
            };
            vi.mocked(getTenantPrisma).mockReturnValueOnce(tenantDb as any);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({
                id: 'company-b-token',
                token: hashToken(rawToken),
                userId: 'user-b',
                companyId: 'company-b',
                revokedAt: null,
                replacedBy: null,
            });

            const result = await service.revokeToken(rawToken);

            expect(result).toBe(false);
            expect(getTenantPrisma).toHaveBeenCalledWith('company-a');
            expect(tenantDb.refreshToken.findUnique).toHaveBeenCalledWith({
                where: { token: hashToken(rawToken), companyId: 'company-a' },
                select: { id: true, userId: true, companyId: true },
            });
            expect(tenantDb.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
        });

        it('keeps replacement-chain traversal inside the envelope tenant', async () => {
            const rawToken = userRefreshToken('company-a');
            const storedToken = {
                id: 'company-a-token',
                token: hashToken(rawToken),
                userId: 'user-a',
                companyId: 'company-a',
                revokedAt: new Date(),
                replacedBy: 'shared-replacement-hash',
            };
            const crossTenantReplacement = {
                id: 'company-b-token',
                token: 'shared-replacement-hash',
                userId: 'user-b',
                companyId: 'company-b',
                revokedAt: null,
                replacedBy: null,
            };
            mockPrisma.refreshToken.findUnique.mockImplementation(({ where }: any) => {
                if (where.token === hashToken(rawToken)) return Promise.resolve(storedToken);
                if (where.token === 'shared-replacement-hash' && !where.companyId) {
                    return Promise.resolve(crossTenantReplacement);
                }
                return Promise.resolve(null);
            });
            mockPrisma.refreshToken.findFirst.mockImplementation(({ where }: any) => {
                if (!where.companyId) return Promise.resolve(crossTenantReplacement);
                return Promise.resolve(null);
            });
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.revokeToken(rawToken);

            expect(result).toBe(true);
            expect(mockPrisma.refreshToken.findFirst).toHaveBeenCalledWith({
                where: {
                    token: 'shared-replacement-hash',
                    userId: 'user-a',
                    companyId: 'company-a',
                },
            });
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: {
                    id: { in: ['company-a-token'] },
                    userId: 'user-a',
                    companyId: 'company-a',
                    revokedAt: null,
                },
                data: { revokedAt: expect.any(Date) },
            });
            expect(JSON.stringify(mockPrisma.refreshToken.updateMany.mock.calls))
                .not.toContain('company-b-token');
        });

        it('should return true when a token is successfully revoked', async () => {
            const rawToken = userRefreshToken();
            const storedToken = {
                id: 'token-id',
                token: hashToken(rawToken),
                userId: 'user-1',
                companyId: 'company-1',
                revokedAt: null,
                replacedBy: null,
            };
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.revokeToken(rawToken);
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
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    userId: 'user-1',
                    companyId: 'company-1',
                    eventCode: 'USER_SESSION_REVOKED',
                    metadata: { securityEvent: true, revokedSessionCount: 1 },
                }),
            }));
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain(rawToken);
        });

        it('fails the logout transaction when its atomic audit cannot be persisted', async () => {
            const rawToken = userRefreshToken();
            const storedToken = {
                id: 'token-id', token: hashToken(rawToken), userId: 'user-1', companyId: 'company-1', revokedAt: null, replacedBy: null,
            };
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));

            await expect(service.revokeToken(rawToken)).rejects.toThrow('audit unavailable');

            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledOnce();
            expect(mockPrisma.activityLog.create).toHaveBeenCalledOnce();
            expect(mockLoggerError).not.toHaveBeenCalled();
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain(rawToken);
        });

        it('should return false when token does not exist or is already revoked', async () => {
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

            const result = await service.revokeToken('nonexistent-token');
            expect(result).toBe(false);
        });
    });

    describe('device session removal', () => {
        beforeEach(() => {
            _setCacheInvalidatorClientsForTesting({
                status: 'ready',
                eval: vi.fn().mockResolvedValue(1),
            } as any, null);
        });

        it('preserves the no-op result without a barrier, mutation, or audit', async () => {
            mockPrisma.deviceSession.findFirst.mockResolvedValue(null);

            const result = await service.removeDeviceSession(
                'company-1', 'user-1', 'missing-device',
            );

            expect(result).toBe(false);
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
        });

        it('locks the owner and revokes the current linked token before force removal', async () => {
            mockPrisma.deviceSession.findFirst.mockResolvedValue({
                id: 'device-1',
                refreshTokenId: 'refresh-current',
            });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            const ownerUpdatedAt = new Date('2026-07-14T00:00:00.123Z');
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({ updatedAt: ownerUpdatedAt }));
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
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    userId: 'user-1',
                    companyId: 'company-1',
                    entityId: 'device-1',
                    eventCode: 'DEVICE_SESSION_FORCE_REMOVED',
                    outcome: 'SUCCESS',
                    metadata: {
                        securityEvent: true,
                        actorUserId: 'user-1',
                        targetUserId: 'user-1',
                        deviceSessionId: 'device-1',
                        removalSource: 'FORCE',
                    },
                }),
            });
            expect(mockPrisma.user.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
                mockPrisma.activityLog.create.mock.invocationCallOrder[0],
            );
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
                });
            mockPrisma.deviceSession.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.user.findFirst.mockResolvedValue(buildAuthorizationState({
                updatedAt: new Date('2026-07-14T00:00:00.123Z'),
            }));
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
                    deleteConfirmToken: 'confirm-token',
                    deleteConfirmExpires: { gt: expect.any(Date) },
                    isActive: true,
                },
                select: { id: true, refreshTokenId: true },
            });
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    userId: 'user-1',
                    companyId: 'company-1',
                    entityId: 'device-1',
                    eventCode: 'DEVICE_SESSION_CONFIRMATION_REMOVED',
                    outcome: 'SUCCESS',
                    metadata: {
                        securityEvent: true,
                        targetUserId: 'user-1',
                        deviceSessionId: 'device-1',
                        removalSource: 'CONFIRMATION',
                    },
                }),
            });
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls)).not.toContain('confirm-token');
            expect(mockPrisma.user.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
                mockPrisma.activityLog.create.mock.invocationCallOrder[0],
            );
        });

        it('rolls back a staged force removal when the final durable audit fails', async () => {
            let durableActive = true;
            let committed = false;
            const ownerUpdatedAt = new Date('2026-07-14T00:00:00.123Z');
            const tx = {
                ...mockPrisma,
                deviceSession: {
                    ...mockPrisma.deviceSession,
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'device-rollback',
                        refreshTokenId: 'refresh-current',
                    }),
                    updateMany: vi.fn().mockImplementation(async () => {
                        durableActive = false;
                        return { count: 1 };
                    }),
                },
                user: {
                    ...mockPrisma.user,
                    findFirst: vi.fn().mockResolvedValue(buildAuthorizationState({ updatedAt: ownerUpdatedAt })),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                activityLog: {
                    ...mockPrisma.activityLog,
                    create: vi.fn().mockRejectedValue(new Error('audit unavailable')),
                },
            };
            mockPrisma.$transaction.mockImplementationOnce(async (callback: any) => {
                const before = durableActive;
                try {
                    const result = await callback(tx);
                    committed = true;
                    return result;
                } catch (error) {
                    durableActive = before;
                    throw error;
                }
            });

            await expect(service.removeDeviceSession(
                'company-1',
                'user-1',
                'device-rollback',
                { actorUserId: 'user-1', requestId: 'request-1', ipAddress: '10.0.0.5' },
            )).rejects.toBeDefined();

            expect(tx.deviceSession.updateMany).toHaveBeenCalledOnce();
            expect(tx.activityLog.create).toHaveBeenCalledOnce();
            expect(committed).toBe(false);
            expect(durableActive).toBe(true);
            expect(JSON.stringify(tx.activityLog.create.mock.calls)).not.toContain('refresh-current');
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
                'attacker@evil.com', '192.168.1.1', false, undefined, undefined
            );

            expect((mockPrisma as any).loginAttempt.create).toHaveBeenCalledWith({
                data: {
                    email: 'attacker@evil.com',
                    ipAddress: '192.168.1.1',
                    success: false,
                    companyId: undefined,
                    userAgent: undefined,
                },
            });
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // checkAccountLock
    // ═══════════════════════════════════════════════════════════════════════

    describe('checkAccountLock', () => {
        it('should return unlocked when there are no recent failures', async () => {
            (mockPrisma as any).loginAttempt.count.mockResolvedValue(0);

            const result = await service.checkAccountLock('user@test.com', '10.0.0.1');
            expect(result).toEqual({ locked: false });
        });

        it('should return unlocked when failures are below threshold (4 failures)', async () => {
            (mockPrisma as any).loginAttempt.count.mockResolvedValue(4);

            const result = await service.checkAccountLock('user@test.com', '10.0.0.1');
            expect(result).toEqual({ locked: false });
        });

        it('should lock for 15 minutes after 5 failures in 15 minutes', async () => {
            (mockPrisma as any).loginAttempt.count.mockResolvedValue(5);

            const result = await service.checkAccountLock('user@test.com', '10.0.0.1');
            expect(result).toEqual({
                locked: true,
                retryAfterMs: 15 * 60 * 1000,
            });
        });

        it('should lock for 15 minutes when 9 failures in 15 minutes (below second tier)', async () => {
            (mockPrisma as any).loginAttempt.count.mockResolvedValue(9);

            const result = await service.checkAccountLock('user@test.com', '10.0.0.1');
            expect(result).toEqual({
                locked: true,
                retryAfterMs: 15 * 60 * 1000,
            });
        });

        it('should lock for 1 hour after 10+ failures in 15 min when 1hr count is also >= 10', async () => {
            // First count call (15-min window) returns 10
            // Second count call (1-hour window) returns 10
            (mockPrisma as any).loginAttempt.count
                .mockResolvedValueOnce(10) // recentFailures (15 min)
                .mockResolvedValueOnce(10); // hourFailures (1 hour)

            const result = await service.checkAccountLock('user@test.com', '10.0.0.1');
            expect(result).toEqual({
                locked: true,
                retryAfterMs: 60 * 60 * 1000,
            });
        });

        it('should still lock for 15 minutes when 10+ in 15min but hourly count is < 10', async () => {
            // First count (15 min) = 10, second count (1 hour) = 8
            (mockPrisma as any).loginAttempt.count
                .mockResolvedValueOnce(10)
                .mockResolvedValueOnce(8);

            const result = await service.checkAccountLock('user@test.com', '10.0.0.1');
            expect(result).toEqual({
                locked: true,
                retryAfterMs: 15 * 60 * 1000,
            });
        });

        it('should lock for exactly the boundary value of 5 failures', async () => {
            (mockPrisma as any).loginAttempt.count.mockResolvedValue(5);

            const result = await service.checkAccountLock('another@test.com', '10.0.0.2');
            expect(result.locked).toBe(true);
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
