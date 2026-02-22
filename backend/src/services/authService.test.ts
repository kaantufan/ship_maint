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
        'loginAttempt',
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

vi.mock('jsonwebtoken', () => ({
    default: {
        sign: vi.fn().mockReturnValue('mock-jwt-access-token'),
        verify: vi.fn(),
    },
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-minimum-16-chars!!',
        jwtAccessExpiresIn: '15m',
        jwtRefreshExpiresIn: '7d',
    },
}));

// Import AFTER mocks are set up
import { AuthService, authService } from './authService';
import jwt from 'jsonwebtoken';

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

        service = new AuthService();
    });

    // ═══════════════════════════════════════════════════════════════════════
    // generateTokenPair
    // ═══════════════════════════════════════════════════════════════════════

    describe('generateTokenPair', () => {
        it('should return an access token and a refresh token', async () => {
            const result = await service.generateTokenPair(
                'user-1', 'test@test.com', 'SYSTEM_ADMIN' as any, 'company-1'
            );

            expect(result).toHaveProperty('accessToken');
            expect(result).toHaveProperty('refreshToken');
            expect(result.accessToken).toBe('mock-jwt-access-token');
            // The refresh token is a hex string from crypto.randomBytes(64)
            expect(result.refreshToken).toMatch(/^[0-9a-f]{128}$/);
        });

        it('should sign the JWT with correct payload and secret', async () => {
            await service.generateTokenPair(
                'user-1', 'admin@ship.com', 'SYSTEM_ADMIN' as any, 'company-1'
            );

            expect(jwt.sign).toHaveBeenCalledWith(
                {
                    userId: 'user-1',
                    email: 'admin@ship.com',
                    role: 'SYSTEM_ADMIN',
                    companyId: 'company-1',
                    type: 'user',
                },
                'test-secret-minimum-16-chars!!',
                { expiresIn: '15m' }
            );
        });

        it('should store the hashed refresh token in the database', async () => {
            const result = await service.generateTokenPair(
                'user-1', 'test@test.com', 'SYSTEM_ADMIN' as any, 'company-1'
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
                'user-1', 'test@test.com', 'SYSTEM_ADMIN' as any, 'company-1', req
            );

            const createArgs = mockPrisma.refreshToken.create.mock.calls[0][0];
            expect(createArgs.data.userAgent).toBe('Mozilla/5.0 Test');
            expect(createArgs.data.ipAddress).toBe('192.168.1.100');
        });

        it('should store null user-agent and IP when request is not provided', async () => {
            await service.generateTokenPair(
                'user-1', 'test@test.com', 'PERSONNEL' as any, 'company-1'
            );

            const createArgs = mockPrisma.refreshToken.create.mock.calls[0][0];
            expect(createArgs.data.userAgent).toBeNull();
            expect(createArgs.data.ipAddress).toBeNull();
        });

        it('should set refresh token expiry to approximately 7 days from now', async () => {
            await service.generateTokenPair(
                'user-1', 'test@test.com', 'SYSTEM_ADMIN' as any, 'company-1'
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
        it('should return null when the refresh token does not exist', async () => {
            mockPrisma.refreshToken.findUnique.mockResolvedValue(null);

            const result = await service.refreshTokens('nonexistent-token');
            expect(result).toBeNull();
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
                where: { userId: 'user-1', revokedAt: null },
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

            const result = await service.refreshTokens('expired-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.update).toHaveBeenCalledWith({
                where: { id: 'token-1' },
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

            const result = await service.refreshTokens('some-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', revokedAt: null },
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

            const result = await service.refreshTokens('some-token');

            expect(result).toBeNull();
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('should issue a new token pair and revoke the old token on success', async () => {
            const user = buildUser({
                id: 'user-42',
                email: 'captain@ship.com',
                role: 'SYSTEM_ADMIN',
                companyId: 'company-7',
                isActive: true,
                deletedAt: null,
            });
            const storedToken = buildRefreshToken({
                id: 'old-token-id',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86400000),
                user,
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);
            mockPrisma.refreshToken.create.mockResolvedValue({});

            const result = await service.refreshTokens('valid-refresh-token');

            expect(result).not.toBeNull();
            expect(result!.accessToken).toBe('mock-jwt-access-token');
            expect(result!.refreshToken).toMatch(/^[0-9a-f]{128}$/);

            // The old token should be revoked and linked to replacement
            expect(mockPrisma.refreshToken.update).toHaveBeenCalledWith({
                where: { id: 'old-token-id' },
                data: {
                    revokedAt: expect.any(Date),
                    replacedBy: hashToken(result!.refreshToken),
                },
            });
        });

        it('should create a new refresh token in the database on successful rotation', async () => {
            const user = buildUser({
                id: 'user-42', isActive: true, deletedAt: null, companyId: 'c-1',
            });
            const storedToken = buildRefreshToken({
                id: 'old-token-id',
                revokedAt: null,
                expiresAt: new Date(Date.now() + 86400000),
                user,
            });
            mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken);

            await service.refreshTokens('valid-refresh-token');

            // generateTokenPair is called internally, which calls create
            expect(mockPrisma.refreshToken.create).toHaveBeenCalledTimes(1);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // revokeToken
    // ═══════════════════════════════════════════════════════════════════════

    describe('revokeToken', () => {
        it('should return true when a token is successfully revoked', async () => {
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

            const result = await service.revokeToken('some-refresh-token');
            expect(result).toBe(true);

            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { token: hashToken('some-refresh-token'), revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('should return false when token does not exist or is already revoked', async () => {
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

            const result = await service.revokeToken('nonexistent-token');
            expect(result).toBe(false);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // revokeAllUserTokens
    // ═══════════════════════════════════════════════════════════════════════

    describe('revokeAllUserTokens', () => {
        it('should revoke all active tokens for a user', async () => {
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 5 });

            await service.revokeAllUserTokens('user-1');

            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
        });

        it('should not throw when user has no active tokens', async () => {
            mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

            await expect(service.revokeAllUserTokens('user-no-tokens')).resolves.not.toThrow();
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
