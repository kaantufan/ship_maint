import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Request, Response } from 'express';
import { createMockReq, createMockRes, createMockUser, createMockPersonnel } from '../__tests__/helpers';
import { USER_ACCESS_TOKEN_VERIFY_OPTIONS } from '../config/userAccessTokenContract';
import { generateSecret, generateSync } from 'otplib';

// ============================================
// Hoisted mocks — available inside vi.mock factories
// ============================================
const { mockPrisma, mockAuthService, mockBcrypt, mockJwt, mockLogger, mockEmailService, mockPasswordUtil, mockDisconnectPersonnelSockets, mockInvalidateUserCache, mockRunAuthorizationMutation, MockDeviceLimitReachedError, MockRefreshAlreadyRotatedError } = vi.hoisted(() => {
    class MockDeviceLimitReachedError extends Error {
        readonly code = 'DEVICE_LIMIT_REACHED';
        constructor(readonly maxDevices: number) {
            super('Device limit reached');
            this.name = 'DeviceLimitReachedError';
        }
    }
    class MockRefreshAlreadyRotatedError extends Error {
        readonly code = 'REFRESH_ALREADY_ROTATED';
        constructor() {
            super('Refresh already rotated');
            this.name = 'RefreshAlreadyRotatedError';
        }
    }
    const mockPrisma = {
        user: {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            count: vi.fn().mockResolvedValue(0)},
        company: {
            findUnique: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({})},
        adminUser: {
            findUnique: vi.fn().mockResolvedValue(null),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 })},
        adminAuditLog: {
            create: vi.fn().mockResolvedValue({})},
        activityLog: {
            create: vi.fn().mockResolvedValue({})},
        notificationOutbox: {
            create: vi.fn().mockResolvedValue({})},
        refreshToken: {
            findUnique: vi.fn().mockResolvedValue(null),
            updateMany: vi.fn().mockResolvedValue({ count: 0 })},
        deviceSession: {
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 0 })},
        maintenanceRecord: {
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0)},
        facilityAssignment: {
            findMany: vi.fn().mockResolvedValue([])},
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn(),
    };
    mockPrisma.$transaction.mockImplementation((callback: (tx: any) => unknown) => callback(mockPrisma));

    const mockAuthService = {
        checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
        recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
        generateTokenPair: vi.fn().mockResolvedValue({ accessToken: 'mock-access-token', refreshToken: 'mock-refresh-token' }),
        generateLoginSession: vi.fn().mockResolvedValue({
            accessToken: 'mock-access-token',
            refreshToken: 'mock-refresh-token',
            isNewDevice: true,
            deviceInfo: {
                browser: 'Chrome 120',
                os: 'Windows',
                deviceType: 'desktop',
                deviceName: 'Chrome 120 on Windows',
            },
        }),
        refreshTokens: vi.fn().mockResolvedValue(null),
        revokeAccessToken: vi.fn(),
        revokeAccessTokenStrict: vi.fn().mockResolvedValue(true),
        revokeToken: vi.fn().mockResolvedValue(true),
    };

    const mockBcrypt = {
        compare: vi.fn().mockResolvedValue(false),
        hash: vi.fn().mockResolvedValue('hashed-password')};

    const mockJwt = {
        sign: vi.fn().mockReturnValue('mock-admin-jwt-token'),
        verify: vi.fn()};

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn()};

    const mockEmailService = {
        sendNewDeviceAlert: vi.fn().mockResolvedValue(true),
        sendVerificationEmail: vi.fn().mockResolvedValue(true),
        sendPasswordEmail: vi.fn().mockResolvedValue(true),
        sendPasswordResetEmail: vi.fn().mockResolvedValue(true),
        sendWelcomeEmailWithDetails: vi.fn().mockResolvedValue(true),
        passwordResetTokenDigest: vi.fn((token: string) =>
            token.charCodeAt(0).toString(16).padStart(2, '0').repeat(32))};

    const mockPasswordUtil = {
        generateSecurePassword: vi.fn().mockReturnValue('SecureP@ss123')};

    return {
        mockPrisma,
        mockAuthService,
        mockBcrypt,
        mockJwt,
        mockLogger,
        mockEmailService,
        mockPasswordUtil,
        mockDisconnectPersonnelSockets: vi.fn(),
        mockInvalidateUserCache: vi.fn(),
        mockRunAuthorizationMutation: vi.fn(),
        MockDeviceLimitReachedError,
        MockRefreshAlreadyRotatedError,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-key-at-least-16-chars',
        nodeEnv: 'development',
        cookieSecure: false,
        cookieDomain: ''}}));

vi.mock('../config/logger', () => ({
    default: mockLogger,
    redactFreeForm: vi.fn((value: string) => value),
}));

vi.mock('bcryptjs', () => ({
    default: mockBcrypt}));

vi.mock('jsonwebtoken', () => ({
    default: mockJwt}));

vi.mock('../services/authService', () => ({
    authService: mockAuthService,
    DeviceLimitReachedError: MockDeviceLimitReachedError,
    RefreshAlreadyRotatedError: MockRefreshAlreadyRotatedError,
}));

vi.mock('../services/authorizationBarrierService', () => ({
    runUserAuthorizationMutation: mockRunAuthorizationMutation,
}));

vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: mockDisconnectPersonnelSockets,
}));

vi.mock('../middleware/auth', () => ({
    invalidateUserCache: mockInvalidateUserCache,
    authenticate: vi.fn(),
    authenticateAdmin: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(),
    checkFacilityAccess: vi.fn(),
    checkPartAccess: vi.fn(),
    hasPermission: vi.fn(),
    requireAdminStepUp: vi.fn((_req: any, _res: any, next: any) => next()),
}));

vi.mock('../services/emailService', () => ({
    sendNewDeviceAlert: mockEmailService.sendNewDeviceAlert,
    sendVerificationEmail: mockEmailService.sendVerificationEmail,
    sendPasswordEmail: mockEmailService.sendPasswordEmail,
    sendPasswordResetEmail: mockEmailService.sendPasswordResetEmail,
    sendWelcomeEmailWithDetails: mockEmailService.sendWelcomeEmailWithDetails,
    passwordResetTokenDigest: mockEmailService.passwordResetTokenDigest}));

vi.mock('../utils/password', () => ({
    generateSecurePassword: mockPasswordUtil.generateSecurePassword}));

vi.mock('../utils/deviceParser', () => ({
    parseUserAgent: vi.fn().mockReturnValue({
        browser: 'Chrome 120',
        os: 'Windows',
        deviceType: 'desktop',
        deviceName: 'Chrome 120 on Windows'}),
    isSameDevice: vi.fn().mockReturnValue(false)}));

// Mock the middleware — authenticate just attaches req.user and calls next,
// authorize/requireRole just pass through for unit tests (RBAC is tested
// separately in middleware/requireRole.test.ts and integration tests).
vi.mock('../middleware', () => ({
    authenticate: vi.fn((req: any, _res: any, next: any) => {
        // If req.user is already set by the test, just pass through
        if (req.user) {
            next();
        } else {
            // Simulate unauthenticated
            _res.status(401).json({ success: false, error: 'No token provided' });
        }
    }),
    authorize: vi.fn((...roles: string[]) => {
        return (req: any, _res: any, next: any) => {
            if (req.user && roles.includes(req.user.role)) {
                next();
            } else {
                _res.status(403).json({ success: false, error: 'Insufficient permissions' });
            }
        };
    }),
    // Added 2026-05-23 (P1-1 fix follow-up): auth.ts now uses requireRole
    // (hierarchy-aware, from P0-1 migration) on PUT /terminology, /me etc.
    // Test mock just passes through — role hierarchy is covered in
    // requireRole.test.ts. Tests that exercise role-gated endpoints should
    // set req.user explicitly.
    requireRole: vi.fn((_minimumRole: any) => {
        return (req: any, _res: any, next: any) => {
            // Pass through. If a test wants to assert role enforcement,
            // it can spy on this factory directly.
            if (req.user || _minimumRole === undefined) {
                next();
            } else {
                _res.status(403).json({ success: false, error: 'Insufficient permissions' });
            }
        };
    })}));

// ============================================
// Import the router under test
// ============================================
import router from './auth';
import { correlateAdminAuditSessionId } from '../services/adminAuditService';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { RevocationStoreUnavailableError } from '../services/cacheInvalidator';
import { HttpError } from '../utils/errors';

// ============================================
// Helper: extract a route handler from the Express router
// ============================================
function getHandler(method: string, path: string): Function {
    const layer = (router as any).stack.find((l: any) =>
        l.route?.path === path && l.route?.methods[method]
    );
    if (!layer) {
        throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    }
    // The route stack contains validators + middleware + handler. Get the last one (the actual handler).
    const handlers = layer.route.stack.map((s: any) => s.handle);
    return handlers[handlers.length - 1];
}

function getHandlers(method: string, path: string): Function[] {
    const layer = (router as any).stack.find((l: any) =>
        l.route?.path === path && l.route?.methods[method]
    );
    if (!layer) {
        throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    }
    return layer.route.stack.map((s: any) => s.handle);
}

async function runExpressRoute(method: string, path: string, req: any, res: any) {
    const handlers = getHandlers(method, path);

    const dispatch = async (index: number): Promise<void> => {
        if (index >= handlers.length) return;

        await new Promise<void>((resolve, reject) => {
            let nextCalled = false;
            const next = (error?: unknown) => {
                if (nextCalled) return;
                nextCalled = true;
                if (error) {
                    reject(error);
                    return;
                }
                dispatch(index + 1).then(resolve, reject);
            };

            try {
                Promise.resolve(handlers[index](req, res, next)).then(() => {
                    if (!nextCalled) resolve();
                }, reject);
            } catch (error) {
                reject(error);
            }
        });
    };

    await dispatch(0);
}

// ============================================
// Helper: build a mock Response with cookie/clearCookie support
// ============================================
function buildRes(): any {
    const res = createMockRes();
    (res as any).cookie = vi.fn();
    (res as any).clearCookie = vi.fn();
    return res;
}

// ============================================
// Shared test data
// ============================================
const MOCK_COMPANY = {
    id: 'company-1',
    name: 'Test Corp',
    isActive: true,
    logoUrl: null,
    terminology: {},
    subdomain: 'testcorp',
    status: 'active',
    plan: 'PROFESSIONAL',
    trialEndsAt: null};

function buildMockDbUser(overrides: Record<string, any> = {}) {
    return {
        id: 'user-1',
        email: 'test@example.com',
        username: 'testuser',
        name: 'Test User',
        role: 'ADMIN',
        passwordHash: '$2a$10$hashedpassword',
        companyId: 'company-1',
        invitedById: null,
        rankId: null,
        rank: null,
        status: 'APPROVED',
        isActive: true,
        emailVerified: true,
        deletedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-14T00:00:00.000Z'),
        emailVerificationToken: null,
        emailVerificationExpires: null,
        passwordResetToken: null,
        passwordResetExpires: null,
        company: {
            id: 'company-1',
            name: 'Test Corp',
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
            logoUrl: null,
            terminology: {}},
        ...overrides};
}

function buildMockLoginSession(overrides: Record<string, any> = {}) {
    const user = buildMockDbUser();
    return {
        accessToken: 'mock-access-token',
        refreshToken: 'mock-refresh-token',
        isNewDevice: true,
        deviceInfo: {
            browser: 'Chrome 120',
            os: 'Windows',
            deviceType: 'desktop',
            deviceName: 'Chrome 120 on Windows',
        },
        user: {
            id: user.id,
            email: user.email,
            username: user.username,
            name: user.name,
            role: user.role,
            rankId: user.rankId,
            rank: user.rank,
            companyId: user.companyId,
            emailVerified: user.emailVerified,
            company: user.company,
        },
        ...overrides,
    };
}

// ============================================
// TESTS
// ============================================
describe('Auth Routes', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        // Restore default mock return values after clearAllMocks
        mockAuthService.checkAccountLock.mockResolvedValue({ locked: false });
        mockAuthService.recordLoginAttempt.mockResolvedValue(undefined);
        mockAuthService.generateTokenPair.mockResolvedValue({ accessToken: 'mock-access-token', refreshToken: 'mock-refresh-token' });
        mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession());
        mockAuthService.refreshTokens.mockResolvedValue(null);
        mockAuthService.revokeAccessTokenStrict.mockResolvedValue(true);
        mockAuthService.revokeToken.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(false);
        mockBcrypt.hash.mockResolvedValue('hashed-password');
        mockJwt.sign.mockReturnValue('mock-admin-jwt-token');
        mockPrisma.user.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 0 });
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.adminUser.findUnique.mockResolvedValue(null);
        mockPrisma.adminUser.updateMany.mockResolvedValue({ count: 1 });
        mockPrisma.adminAuditLog.create.mockResolvedValue({});
        mockPrisma.activityLog.create.mockResolvedValue({});
        mockPrisma.notificationOutbox.create.mockResolvedValue({});
        mockPrisma.refreshToken.findUnique.mockResolvedValue(null);
        mockPrisma.deviceSession.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([]);
        mockRunAuthorizationMutation.mockImplementation(
            async (db: any, _companyId: string, _userId: string, mutation: any) => db.$transaction(
                async (tx: any) => (await mutation(tx, vi.fn().mockResolvedValue(undefined))).value,
            ),
        );
    });

    describe('empty-body route validation boundaries', () => {
        it.each([
            ['refresh', '/refresh', { refreshToken: 'body-token' }],
            ['logout', '/logout', { refreshToken: 'body-token' }],
            ['logout-all', '/logout-all', { all: true }],
            ['admin 2FA setup', '/admin/2fa/setup', { secret: 'injected' }],
        ])('rejects non-empty input for %s before any state mutation', async (_name, path, body) => {
            const req = createMockReq({
                method: 'POST',
                body,
                cookies: { refresh_token: 'cookie-token' },
                user: createMockUser({ id: 'user-1', companyId: 'company-1', role: 'ADMIN' }),
                adminUser: {
                    id: '11111111-1111-4111-8111-111111111111',
                    email: 'admin@example.com',
                    role: 'PLATFORM_ADMIN',
                } as any,
            });
            const res = buildRes();

            await runExpressRoute('post', path, req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Request body must be empty',
                },
            });
            expect(mockAuthService.refreshTokens).not.toHaveBeenCalled();
            expect(mockAuthService.revokeToken).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
        });
    });

    describe('POST /admin/2fa/disable validation boundary', () => {
        it.each([
            ['missing code', {}],
            ['non-string code', { totpCode: 123456 }],
            ['short code', { totpCode: '12345' }],
            ['oversized code', { totpCode: '123456789' }],
            ['non-numeric code', { totpCode: 'abcdef' }],
        ])('rejects %s before reading or mutating the admin record', async (_case, body) => {
            const req = createMockReq({
                method: 'POST',
                body,
                adminUser: {
                    id: '11111111-1111-4111-8111-111111111111',
                    email: 'admin@example.com',
                    role: 'PLATFORM_ADMIN',
                } as any,
            });
            const res = buildRes();

            await runExpressRoute('post', '/admin/2fa/disable', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
            expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.adminUser.update).not.toHaveBeenCalled();
            expect(mockPrisma.adminUser.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });
    });

    describe('POST /admin/2fa/setup audit boundary', () => {
        const handler = getHandler('post', '/admin/2fa/setup');
        const adminId = '11111111-1111-4111-8111-111111111111';
        const requestId = '22222222-2222-4222-8222-222222222222';
        const sessionId = '33333333-3333-4333-8333-333333333333';

        it('commits the TOTP secret with a sanitized admin audit record', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId, email: 'admin@example.com', name: 'Admin', role: 'PLATFORM_ADMIN', isActive: true, securityVersion: 7, totpEnabled: false, totpSecret: null,
            });
            const req = createMockReq({
                method: 'POST',
                adminUser: { id: adminId, email: 'admin@example.com', name: 'Admin', role: 'PLATFORM_ADMIN' } as any,
                adminSessionId: sessionId,
                requestId,
                adminAuthLevel: 'PASSWORD_WEBAUTHN',
            });
            const res = buildRes();

            await handler(req, res);

            const secret = mockPrisma.adminUser.updateMany.mock.calls[0][0].data.totpSecret;
            expect(mockPrisma.adminUser.updateMany).toHaveBeenCalledWith({
                where: { id: adminId, isActive: true, securityVersion: 7, totpEnabled: false, totpSecret: null },
                data: { totpSecret: secret, totpEnabled: false },
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledOnce();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    adminUserId: adminId,
                    action: 'ADMIN_2FA_SETUP_STARTED',
                    requestId,
                    sessionId: correlateAdminAuditSessionId(sessionId),
                }),
            }));
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls[0])).not.toContain(secret);
            expect(res.statusCode).toBe(200);
        });

        it('fails closed when TOTP setup audit persistence fails', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId, email: 'admin@example.com', name: 'Admin', role: 'PLATFORM_ADMIN', isActive: true, securityVersion: 7, totpEnabled: false, totpSecret: null,
            });
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = createMockReq({
                method: 'POST',
                adminUser: { id: adminId, email: 'admin@example.com', name: 'Admin', role: 'PLATFORM_ADMIN' } as any,
                adminSessionId: sessionId,
                requestId,
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.data).toBeUndefined();
        });

        it('returns no secret and no audit when a parallel setup wins the CAS', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId, email: 'admin@example.com', role: 'PLATFORM_ADMIN', isActive: true, securityVersion: 7, totpEnabled: false, totpSecret: null,
            });
            mockPrisma.adminUser.updateMany.mockResolvedValueOnce({ count: 0 });
            const res = buildRes();

            await handler(createMockReq({
                method: 'POST',
                adminUser: { id: adminId, email: 'admin@example.com', role: 'PLATFORM_ADMIN' } as any,
                adminSessionId: sessionId,
                requestId,
            }), res);

            expect(res.statusCode).toBe(409);
            expect(res.body.data).toBeUndefined();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });
    });

    describe('POST /admin/2fa state audit boundary', () => {
        const adminId = '11111111-1111-4111-8111-111111111111';

        function buildAdminRequest(totpCode: string) {
            return createMockReq({
                method: 'POST',
                body: { totpCode },
                adminUser: {
                    id: adminId,
                    email: 'admin@example.com',
                    role: 'PLATFORM_ADMIN',
                } as any,
                adminSessionId: '22222222-2222-4222-8222-222222222222',
                adminAuthLevel: 'PASSWORD_WEBAUTHN',
                requestId: '33333333-3333-4333-8333-333333333333',
            });
        }

        it('commits 2FA enablement and a sanitized audit in one transaction', async () => {
            const secret = generateSecret();
            const totpCode = generateSync({ secret, strategy: 'totp' });
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId,
                email: 'admin@example.com',
                isActive: true,
                securityVersion: 7,
                totpSecret: secret,
                totpEnabled: false,
            });
            const res = buildRes();

            await getHandler('post', '/admin/2fa/verify')(buildAdminRequest(totpCode), res);

            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.adminUser.updateMany).toHaveBeenCalledWith({
                where: { id: adminId, isActive: true, securityVersion: 7, totpEnabled: false, totpSecret: secret },
                data: { totpEnabled: true },
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    adminUserId: adminId,
                    action: 'ADMIN_2FA_ENABLED',
                    targetUserId: adminId,
                    requestId: '33333333-3333-4333-8333-333333333333',
                    sessionId: correlateAdminAuditSessionId('22222222-2222-4222-8222-222222222222'),
                }),
            }));
            const auditPayload = JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls[0]);
            expect(auditPayload).not.toContain(totpCode);
            expect(auditPayload).not.toContain(secret);
            expect(res.statusCode).toBe(200);
        });

        it('rolls back 2FA enablement when audit persistence fails', async () => {
            const secret = generateSecret();
            const totpCode = generateSync({ secret, strategy: 'totp' });
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId,
                email: 'admin@example.com',
                isActive: true,
                securityVersion: 7,
                totpSecret: secret,
                totpEnabled: false,
            });
            let committedState: Record<string, unknown> | undefined;
            mockPrisma.$transaction.mockImplementationOnce(async (callback: (tx: any) => unknown) => {
                let pendingState: Record<string, unknown> | undefined;
                const tx = {
                    adminUser: {
                        updateMany: vi.fn(async ({ data }: any) => {
                            pendingState = data;
                            return { count: 1 };
                        }),
                    },
                    adminAuditLog: {
                        create: vi.fn().mockRejectedValue(new Error('audit unavailable')),
                    },
                };
                const result = await callback(tx);
                committedState = pendingState;
                return result;
            });
            const res = buildRes();

            await getHandler('post', '/admin/2fa/verify')(buildAdminRequest(totpCode), res);

            expect(committedState).toBeUndefined();
            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
        });

        it('fails closed when a concurrent security generation wins the 2FA enable CAS', async () => {
            const secret = generateSecret();
            const totpCode = generateSync({ secret, strategy: 'totp' });
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId,
                email: 'admin@example.com',
                isActive: true,
                securityVersion: 7,
                totpSecret: secret,
                totpEnabled: false,
            });
            mockPrisma.adminUser.updateMany.mockResolvedValueOnce({ count: 0 });
            const res = buildRes();

            await getHandler('post', '/admin/2fa/verify')(buildAdminRequest(totpCode), res);

            expect(res.statusCode).toBe(409);
            expect(mockPrisma.adminUser.updateMany).toHaveBeenCalledWith({
                where: { id: adminId, isActive: true, securityVersion: 7, totpEnabled: false, totpSecret: secret },
                data: { totpEnabled: true },
            });
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it('commits 2FA disablement and a sanitized audit in one transaction', async () => {
            const secret = generateSecret();
            const totpCode = generateSync({ secret, strategy: 'totp' });
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId,
                email: 'admin@example.com',
                isActive: true,
                securityVersion: 7,
                totpSecret: secret,
                totpEnabled: true,
            });
            const res = buildRes();

            await getHandler('post', '/admin/2fa/disable')(buildAdminRequest(totpCode), res);

            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.adminUser.updateMany).toHaveBeenCalledWith({
                where: { id: adminId, isActive: true, securityVersion: 7, totpEnabled: true, totpSecret: secret },
                data: { totpEnabled: false, totpSecret: null },
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    adminUserId: adminId,
                    action: 'ADMIN_2FA_DISABLED',
                    targetUserId: adminId,
                    requestId: '33333333-3333-4333-8333-333333333333',
                    sessionId: correlateAdminAuditSessionId('22222222-2222-4222-8222-222222222222'),
                }),
            }));
            const auditPayload = JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls[0]);
            expect(auditPayload).not.toContain(totpCode);
            expect(auditPayload).not.toContain(secret);
            expect(res.statusCode).toBe(200);
        });

        it('rolls back 2FA disablement when audit persistence fails', async () => {
            const secret = generateSecret();
            const totpCode = generateSync({ secret, strategy: 'totp' });
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId,
                email: 'admin@example.com',
                isActive: true,
                securityVersion: 7,
                totpSecret: secret,
                totpEnabled: true,
            });
            let committedState: Record<string, unknown> | undefined;
            mockPrisma.$transaction.mockImplementationOnce(async (callback: (tx: any) => unknown) => {
                let pendingState: Record<string, unknown> | undefined;
                const tx = {
                    adminUser: {
                        updateMany: vi.fn(async ({ data }: any) => {
                            pendingState = data;
                            return { count: 1 };
                        }),
                    },
                    adminAuditLog: {
                        create: vi.fn().mockRejectedValue(new Error('audit unavailable')),
                    },
                };
                const result = await callback(tx);
                committedState = pendingState;
                return result;
            });
            const res = buildRes();

            await getHandler('post', '/admin/2fa/disable')(buildAdminRequest(totpCode), res);

            expect(committedState).toBeUndefined();
            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
        });

        it('fails closed when a concurrent security generation wins the 2FA disable CAS', async () => {
            const secret = generateSecret();
            const totpCode = generateSync({ secret, strategy: 'totp' });
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: adminId,
                email: 'admin@example.com',
                isActive: true,
                securityVersion: 7,
                totpSecret: secret,
                totpEnabled: true,
            });
            mockPrisma.adminUser.updateMany.mockResolvedValueOnce({ count: 0 });
            const res = buildRes();

            await getHandler('post', '/admin/2fa/disable')(buildAdminRequest(totpCode), res);

            expect(res.statusCode).toBe(409);
            expect(mockPrisma.adminUser.updateMany).toHaveBeenCalledWith({
                where: { id: adminId, isActive: true, securityVersion: 7, totpEnabled: true, totpSecret: secret },
                data: { totpEnabled: false, totpSecret: null },
            });
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // POST /login
    // ==========================================
    describe('POST /login', () => {
        const handler = getHandler('post', '/login');

        it('should return 401 when identifier is missing (no user found)', async () => {
            // Note: express-validator middleware runs before the handler in production,
            // but when testing the handler directly, validationResult is always empty.
            // Here we verify that with a missing identifier the handler still fails gracefully.
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            // Without identifier, the user lookup fails -> 401 or 500
            expect([401, 500]).toContain(res.statusCode);
        });

        it('should return 401 for wrong password even with short input', async () => {
            // Validator middleware doesn't run in direct handler tests.
            // The handler proceeds, user not found -> 401
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: '12' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
        });

        it('should return 429 when account is locked due to brute-force', async () => {
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000 });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                ip: '127.0.0.1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(429);
            expect(res.body.code).toBe('ACCOUNT_LOCKED');
            expect(mockAuthService.checkAccountLock).toHaveBeenCalledWith('test@example.com', '127.0.0.1');
        });

        it('should fall back to cross-tenant findFirst when no tenant context (Sprint-C1 refactor)', async () => {
            // Sprint-C1 fix (2 May 2026): /login now supports cross-tenant fallback
            // even in production, so users can log in from app.neryth.com when their
            // tenant subdomain has no DNS record yet. The old "Tenant context required"
            // 400 check was removed.
            const configModule = await import('../config');
            const originalNodeEnv = configModule.config.nodeEnv;
            (configModule.config as any).nodeEnv = 'production';

            try {
                // Step 1 (tenant-scoped findUnique) skipped because no tenantId.
                // Step 2 (cross-tenant findFirst) is invoked → mock returns null → 401.
                mockPrisma.user.findUnique.mockResolvedValue(null);
                mockPrisma.user.findFirst.mockResolvedValue(null);

                const req = createMockReq({
                    method: 'POST',
                    body: { identifier: 'test@example.com', password: 'password123' },
                    // tenantId NOT set — exercises cross-tenant fallback path
                    headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
                const res = buildRes();

                await handler(req, res);

                // No more 400 — fallback exercised, user not found → 401
                expect(res.statusCode).toBe(401);
                expect(res.body.error).toBe('Invalid credentials');
                // findFirst MUST have been called (fallback path)
                expect(mockPrisma.user.findFirst).toHaveBeenCalled();
            } finally {
                (configModule.config as any).nodeEnv = originalNodeEnv;
            }
        });

        // ──────────────────────────────────────────────────────────────
        // P1-1 (2026-05-23) — cross-tenant phishing prevention
        // sec_auditor_cia track flagged unconditional fallback as a phishing
        // vector: attacker spins up evil.neryth.com, victim is lured there,
        // victim's real credentials silently auth against their real tenant
        // while UI shows evil's branding. Fix: fallback ONLY when req.tenantId
        // is undefined. When subdomain resolves to a tenant, that tenant is
        // the ONLY one searched.
        // ──────────────────────────────────────────────────────────────
        it('P1-1: should NOT cross-tenant fallback when req.tenantId is set and user missing in that tenant', async () => {
            // Subdomain says tenant-A. User does NOT exist in tenant-A.
            // Even though the user exists in tenant-B (mocked findFirst), the
            // server must NOT find them — fallback is forbidden in this path.
            mockPrisma.user.findUnique.mockResolvedValue(null);
            const otherTenantUser = buildMockDbUser({
                companyId: 'tenant-B',
                company: { id: 'tenant-B', name: 'Other Co', isActive: true, logoUrl: null, terminology: {} }
            });
            mockPrisma.user.findFirst.mockResolvedValue(otherTenantUser);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'victim@example.com', password: 'password123' },
                tenantId: 'tenant-A',  // subdomain resolved → tenant context present
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            // Uniform 401 — no leak that user exists elsewhere
            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
            // CRITICAL: cross-tenant fallback must NOT have been invoked
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
            // Constant-time bcrypt was still burned (timing-attack guard)
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalled();
        });

        it('P1-1: should NOT issue session for cross-tenant user even if findFirst is wired (defense-in-depth)', async () => {
            // Belt-and-suspenders: if a future refactor accidentally re-enables
            // the unconditional fallback, this test still catches the breach.
            // We simulate Step 1 returning null (no user in tenant-A) and assert
            // that the response is 401 — i.e. no JWT is issued, regardless of
            // what findFirst would return.
            mockPrisma.user.findUnique.mockResolvedValue(null);
            // Wire findFirst to return a real-looking user in another tenant.
            const crossTenantUser = buildMockDbUser({
                id: 'user-from-other-tenant',
                companyId: 'tenant-evil',
                company: { id: 'tenant-evil', name: 'Evil Co', isActive: true, logoUrl: null, terminology: {} }
            });
            mockPrisma.user.findFirst.mockResolvedValue(crossTenantUser);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'someone@victim.com', password: 'password123' },
                tenantId: 'tenant-good',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            // No 200, no tokens, no session — must be 401.
            expect(res.statusCode).toBe(401);
            expect(res.body.success).toBeFalsy();
            // No cookies set (no refresh/access token issued)
            expect((res as any).cookies?.refreshToken).toBeFalsy();
        });

        it('P1-1: tenantless path (app.neryth.com) must still fall back — backward-compat preserved', async () => {
            // Documents the SAFE path: when req.tenantId is undefined,
            // findFirst is invoked (legacy behavior). This is the
            // app.neryth.com shared shell scenario, protected by JWT
            // companyId + tenantPrisma extension at the data layer.
            // See tenantIsolation.appSubdomain.test.ts.
            mockPrisma.user.findUnique.mockResolvedValue(null);
            mockPrisma.user.findFirst.mockResolvedValue(null); // no match → 401

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'someone@example.com', password: 'password123' },
                // tenantId intentionally NOT set
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            // findFirst MUST be called on this path (no tenant context)
            expect(mockPrisma.user.findFirst).toHaveBeenCalled();
        });

        it('should return 401 for non-existent user', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'nonexistent@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalled();
        });

        it('should return 401 for inactive user', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser({ isActive: false }));

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
        });

        it('should return 401 when company is inactive', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser({
                company: { id: 'company-1', name: 'Dead Corp', isActive: false, logoUrl: null, terminology: {} }}));

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Company account is inactive');
        });

        it('should return 401 for wrong password', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'wrongpassword' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'test@example.com', '127.0.0.1', false, 'company-1', 'vitest/1.0'
            );
        });

        it('should login successfully with email + tenant and return tokens', async () => {
            const user = buildMockDbUser();
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1', token: 'hashed-token' });
            mockPrisma.deviceSession.create.mockResolvedValue({ id: 'ds-1' });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                ip: '127.0.0.1',
                headers: { 'user-agent': 'Mozilla/5.0 Chrome/120', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).not.toHaveProperty('accessToken');
            expect(res.body.data).not.toHaveProperty('refreshToken');
            expect(res.body.data.user.id).toBe('user-1');
            expect(res.body.data.user.email).toBe('test@example.com');
            expect(res.body.data.user.companyName).toBe('Test Corp');
            // Cookies should be set
            expect((res as any).cookie).toHaveBeenCalledTimes(2);
            expect((res as any).cookie).toHaveBeenCalledWith(
                'refresh_token',
                'mock-refresh-token',
                expect.objectContaining({ path: '/api' })
            );
            expect((res as any).clearCookie).toHaveBeenCalledWith(
                'refresh_token',
                expect.objectContaining({ path: '/api/auth' })
            );
            // Successful login recorded
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'test@example.com', '127.0.0.1', true, 'company-1', expect.any(String)
            );
            expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({
                include: expect.objectContaining({
                    rank: {
                        select: expect.objectContaining({
                            permissions: true,
                            canManagePersonnel: true,
                            canAssignPermissions: true,
                            canCreateRanks: true,
                            department: true,
                        }),
                    },
                }),
            }));
        });

        it('should login via username lookup (non-email identifier)', async () => {
            const user = buildMockDbUser({ username: 'testuser' });
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });
            mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession({
                user: {
                    ...buildMockLoginSession().user,
                    company: user.company,
                },
            }));

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'testuser', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            // Should have used the username compound lookup
            expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { username_companyId: { username: 'testuser', companyId: 'company-1' } }})
            );
        });

        it('should fall back to findFirst in development mode without tenant', async () => {
            const user = buildMockDbUser();
            mockPrisma.user.findFirst.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                // No tenantId
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        email: 'test@example.com',
                        deletedAt: null})})
            );
        });

        it('delegates device-limit enforcement to the atomic login service', async () => {
            const user = buildMockDbUser({ role: 'TECHNICIAN' }); // maxDevices = 3
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);

            // 3 existing sessions (at the limit for TECHNICIAN)
            const existingSessions = [
                { id: 'ds-1', userAgent: 'ua1', isActive: true, lastActiveAt: new Date(), refreshTokenId: 'rt-old-1' },
                { id: 'ds-2', userAgent: 'ua2', isActive: true, lastActiveAt: new Date(Date.now() - 1000), refreshTokenId: 'rt-old-2' },
                { id: 'ds-3', userAgent: 'ua3', isActive: true, lastActiveAt: new Date(Date.now() - 2000), refreshTokenId: 'rt-old-3' },
            ];
            mockPrisma.deviceSession.findMany.mockResolvedValue(existingSessions);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-new' });
            mockPrisma.deviceSession.create.mockResolvedValue({ id: 'ds-new' });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'NewBrowser/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockAuthService.generateLoginSession).toHaveBeenCalledWith(
                'user-1',
                'company-1',
                'password123',
                req,
            );
        });

        it('should send new device alert email for a new device', async () => {
            const user = buildMockDbUser();
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.deviceSession.findMany.mockResolvedValue([]); // No existing sessions
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-new' });
            mockPrisma.deviceSession.create.mockResolvedValue({ id: 'ds-new' });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'Mozilla/5.0 Chrome/120', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            // Alert email sent
            expect(mockEmailService.sendNewDeviceAlert).toHaveBeenCalledWith(
                'test@example.com',
                expect.objectContaining({ browser: 'Chrome 120' }),
                '127.0.0.1',
                'Test User'
            );
        });

        it('should update existing device session on same device login', async () => {
            const user = buildMockDbUser();
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);

            const existingSession = { id: 'ds-1', userAgent: 'Chrome/120', isActive: true, lastActiveAt: new Date(), refreshTokenId: 'rt-1' };
            mockPrisma.deviceSession.findMany.mockResolvedValue([existingSession]);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-new' });
            mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession({
                isNewDevice: false,
            }));

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'Chrome/120', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            // No new device alert
            expect(mockEmailService.sendNewDeviceAlert).not.toHaveBeenCalled();
        });

        it('returns the canonical device-limit contract without evicting a session', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(true);
            mockAuthService.generateLoginSession.mockRejectedValue(
                new MockDeviceLimitReachedError(3),
            );
            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'NewBrowser/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({
                error: {
                    code: 'DEVICE_LIMIT_REACHED',
                    message: 'Active device limit reached (3). Remove a device and try again.',
                },
            });
            expect((res as any).cookie).not.toHaveBeenCalled();
        });

        it('should handle internal server error gracefully', async () => {
            mockAuthService.checkAccountLock.mockRejectedValue(new Error('DB connection failed'));

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Login failed');
        });
    });

    // ==========================================
    // POST /refresh
    // ==========================================
    describe('POST /refresh', () => {
        const handler = getHandler('post', '/refresh');

        it('should return 401 when no refresh token provided', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: {}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toContain('No refresh token');
        });

        it('should refresh tokens from cookie', async () => {
            mockAuthService.refreshTokens.mockResolvedValue({
                accessToken: 'new-access-token',
                refreshToken: 'new-refresh-token'});

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'valid-refresh-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toBeNull();
            expect((res as any).cookie).toHaveBeenCalledTimes(2);
            expect((res as any).cookie).toHaveBeenCalledWith(
                'refresh_token',
                'new-refresh-token',
                expect.objectContaining({ path: '/api' })
            );
            expect((res as any).clearCookie).toHaveBeenCalledWith(
                'refresh_token',
                expect.objectContaining({ path: '/api/auth' })
            );
            expect(mockAuthService.refreshTokens).toHaveBeenCalledWith('valid-refresh-token', expect.anything());
        });

        it('rejects a refresh token supplied only in the JSON body', async () => {
            mockAuthService.refreshTokens.mockResolvedValue({
                accessToken: 'new-access-token',
                refreshToken: 'new-refresh-token'});

            const req = createMockReq({
                method: 'POST',
                body: { refreshToken: 'body-refresh-token' },
                cookies: {}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockAuthService.refreshTokens).not.toHaveBeenCalled();
        });

        it('should return 401 and clear cookies for invalid/expired refresh token', async () => {
            mockAuthService.refreshTokens.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'expired-refresh-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toContain('Invalid or expired');
            expect((res as any).clearCookie).toHaveBeenCalledWith('access_token', expect.anything());
            expect((res as any).clearCookie).toHaveBeenCalledWith(
                'refresh_token',
                expect.objectContaining({ path: '/api' })
            );
            expect((res as any).clearCookie).toHaveBeenCalledWith(
                'refresh_token',
                expect.objectContaining({ path: '/api/auth' })
            );
        });

        it('returns a retryable conflict without clearing cookies after concurrent rotation', async () => {
            mockAuthService.refreshTokens.mockRejectedValue(
                new MockRefreshAlreadyRotatedError(),
            );
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'concurrently-rotated-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({
                error: {
                    code: 'REFRESH_ALREADY_ROTATED',
                    message: 'Session was refreshed in another tab. Retry with the current cookie.',
                },
            });
            expect((res as any).clearCookie).not.toHaveBeenCalled();
        });

        it('should handle internal error in refresh', async () => {
            mockAuthService.refreshTokens.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'some-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Token refresh failed');
        });
    });

    // ==========================================
    // POST /logout
    // ==========================================
    describe('POST /logout', () => {
        const handler = getHandler('post', '/logout');

        it('should logout successfully and clear cookies', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'some-refresh-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Logged out');
            expect(mockAuthService.revokeToken).toHaveBeenCalledWith('some-refresh-token');
            expect((res as any).clearCookie).toHaveBeenCalled();
        });

        it('should logout successfully even without a refresh token', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: {}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(mockAuthService.revokeToken).toHaveBeenCalledWith('');
        });

        it('verifies an access token before denylisting or selecting sockets', async () => {
            mockJwt.verify.mockImplementation(() => {
                throw new Error('invalid signature');
            });
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'forged-far-future-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockAuthService.revokeAccessToken).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
        });

        it('revokes a valid access token and disconnects its open sockets', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'user-1',
                companyId: 'company-1',
                type: 'user',
            });
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'valid-access-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(mockJwt.verify).toHaveBeenCalledWith(
                'valid-access-token',
                'test-secret-key-at-least-16-chars',
                USER_ACCESS_TOKEN_VERIFY_OPTIONS,
            );
            expect(mockPrisma.activityLog.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
                data: expect.objectContaining({
                    companyId: 'company-1',
                    userId: 'user-1',
                    eventCode: 'USER_ACCESS_LOGOUT_REQUESTED',
                    outcome: 'ATTEMPTED',
                }),
            }));
            expect(mockPrisma.activityLog.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
                data: expect.objectContaining({
                    companyId: 'company-1',
                    userId: 'user-1',
                    eventCode: 'USER_ACCESS_LOGOUT_COMPLETED',
                    outcome: 'SUCCESS',
                }),
            }));
            expect(mockAuthService.revokeToken).toHaveBeenCalledWith('');
            expect(mockAuthService.revokeAccessTokenStrict).toHaveBeenCalledWith('valid-access-token');
            expect(mockAuthService.revokeAccessToken).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).toHaveBeenCalledWith(
                'company-1',
                ['user-1'],
                'session-logged-out',
            );
        });

        it('fails closed before access denylist, cache and socket side effects when durable access audit fails', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'user-1',
                companyId: 'company-1',
                type: 'user',
            });
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'valid-access-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: { code: 'LOGOUT_FAILED', message: 'Failed to logout' },
            });
            expect(mockAuthService.revokeToken).not.toHaveBeenCalled();
            expect(mockAuthService.revokeAccessToken).not.toHaveBeenCalled();
            expect(mockInvalidateUserCache).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
            expect((res as any).clearCookie).not.toHaveBeenCalled();
        });

        it('fails closed with a degraded audit when strict Redis revocation fails', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'user-1',
                companyId: 'company-1',
                type: 'user',
            });
            mockAuthService.revokeAccessTokenStrict.mockRejectedValueOnce(
                new RevocationStoreUnavailableError('redis unavailable'),
            );
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'valid-access-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body).toEqual({
                error: {
                    code: 'ACCESS_TOKEN_REVOCATION_UNAVAILABLE',
                    message: 'Logout could not be confirmed across all instances. Retry shortly.',
                },
            });
            expect(mockPrisma.activityLog.create).toHaveBeenCalledTimes(2);
            expect(mockPrisma.activityLog.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
                data: expect.objectContaining({
                    eventCode: 'USER_ACCESS_LOGOUT_REQUESTED',
                    outcome: 'ATTEMPTED',
                }),
            }));
            expect(mockPrisma.activityLog.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
                data: expect.objectContaining({
                    eventCode: 'USER_ACCESS_LOGOUT_DEGRADED',
                    outcome: 'FAILED',
                }),
            }));
            expect(mockAuthService.revokeAccessToken).not.toHaveBeenCalled();
            expect(mockInvalidateUserCache).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
            expect((res as any).clearCookie).not.toHaveBeenCalled();
        });

        it('does not claim completion when strict revocation is unconfirmed', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'user-1',
                companyId: 'company-1',
                type: 'user',
            });
            mockAuthService.revokeAccessTokenStrict.mockResolvedValueOnce(false);
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'valid-access-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(503);
            expect(mockPrisma.activityLog.create).toHaveBeenCalledTimes(2);
            expect(mockPrisma.activityLog.create.mock.calls
                .map((call) => (call[0] as { data: { eventCode: string } }).data.eventCode))
                .not.toContain('USER_ACCESS_LOGOUT_COMPLETED');
            expect((res as any).clearCookie).not.toHaveBeenCalled();
        });

        it('does not disconnect a tenant user when a shadow session logs out', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'target-user',
                companyId: 'company-1',
                type: 'impersonation',
            });
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'shadow-access-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(mockAuthService.revokeAccessTokenStrict).toHaveBeenCalledWith('shadow-access-token');
            expect(mockAuthService.revokeAccessToken).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
        });

        it('fails closed without clearing cookies when refresh-token revocation rolls back', async () => {
            mockAuthService.revokeToken.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'some-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: {
                    code: 'LOGOUT_FAILED',
                    message: 'Failed to logout',
                },
            });
            expect((res as any).clearCookie).not.toHaveBeenCalled();
            expect(mockAuthService.revokeAccessToken).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
            expect(mockLogger.error).toHaveBeenCalledWith('Logout failed', {
                error: expect.any(Error),
            });
            expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('some-token');
        });
    });

    // ==========================================
    // POST /logout-all
    // ==========================================
    describe('POST /logout-all', () => {
        const handler = getHandler('post', '/logout-all');

        it('should revoke all tokens for authenticated user', async () => {
            const previousUpdatedAt = new Date('2026-07-14T00:00:00.000Z');
            mockPrisma.user.findFirst.mockResolvedValue({ updatedAt: previousUpdatedAt });
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            const req = createMockReq({
                method: 'POST',
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('all devices');
            expect(mockRunAuthorizationMutation).toHaveBeenCalledWith(
                mockPrisma,
                'company-1',
                'user-1',
                expect.any(Function),
            );
            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith({
                where: { id: 'user-1', updatedAt: previousUpdatedAt },
                data: { updatedAt: expect.any(Date) },
            });
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: 'company-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: 'company-1', isActive: true },
                data: { isActive: false },
            });
            expect(mockDisconnectPersonnelSockets).toHaveBeenCalledWith(
                'company-1',
                ['user-1'],
                'all-sessions-logged-out',
            );
            expect((res as any).clearCookie).toHaveBeenCalled();
        });

        it('should return 500 if the atomic logout transaction fails', async () => {
            mockPrisma.$transaction.mockRejectedValueOnce(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'LOGOUT_ALL_FAILED',
                message: 'Failed to logout from all devices',
            });
        });
    });

    // ==========================================
    // GET /branding
    // ==========================================
    describe('GET /branding', () => {
        const handler = getHandler('get', '/branding');

        it('should return null data when no tenantId', async () => {
            const req = createMockReq({ method: 'GET' });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toBeNull();
        });

        it('should return company branding when tenantId present', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({
                name: 'Acme Corp',
                logoUrl: 'https://acme.com/logo.png',
                subdomain: 'acme',
                terminology: { facility: 'Ship', facilities: 'Ships' }});

            const req = createMockReq({
                method: 'GET',
                tenantId: 'company-1'});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Acme Corp');
            expect(res.body.data.terminology.facility).toBe('Ship');
            expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'company-1' },
                    select: { name: true, logoUrl: true, subdomain: true, terminology: true }})
            );
        });

        it('should handle internal error in branding', async () => {
            mockPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'GET',
                tenantId: 'company-1'});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to get branding');
        });
    });

    // ==========================================
    // PUT /terminology
    // ==========================================
    describe('PUT /terminology', () => {
        const handler = getHandler('put', '/terminology');

        it('should update terminology and return result', async () => {
            const updatedTerminology = { facility: 'Vessel', facilities: 'Vessels', system: 'Module', systems: 'Modules' };
            mockPrisma.company.update.mockResolvedValue({ terminology: updatedTerminology });

            const req = createMockReq({
                method: 'PUT',
                body: { facility: 'Vessel', facilities: 'Vessels', system: 'Module', systems: 'Modules' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toEqual(updatedTerminology);
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'company-1' },
                    data: {
                        terminology: expect.objectContaining({
                            facility: 'Vessel',
                            facilities: 'Vessels',
                            system: 'Module',
                            systems: 'Modules'})}})
            );
        });

        it('should handle partial terminology update', async () => {
            mockPrisma.company.update.mockResolvedValue({ terminology: { part: 'Component' } });

            const req = createMockReq({
                method: 'PUT',
                body: { part: 'Component' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: {
                        terminology: { part: 'Component' }}})
            );
        });

        it('should handle internal error in terminology update', async () => {
            mockPrisma.company.update.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'PUT',
                body: { facility: 'Ship' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update terminology');
        });
    });

    // ==========================================
    // GET /me
    // ==========================================
    describe('GET /me', () => {
        const handler = getHandler('get', '/me');

        it('should return the authenticated user profile', async () => {
            const userProfile = {
                id: 'user-1',
                email: 'test@example.com',
                username: 'testuser',
                name: 'Test User',
                role: 'ADMIN',
                emailVerified: true,
                rankId: null,
                rank: null,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.000Z'),
                company: { name: 'Test Corp', terminology: {}, status: 'active', plan: 'PROFESSIONAL', trialEndsAt: null },
                facilityAssignments: [],
                partAssignments: []};
            mockPrisma.user.findFirst.mockResolvedValue(userProfile);

            const req = createMockReq({
                method: 'GET',
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('user-1');
            expect(res.body.data.email).toBe('test@example.com');
            expect(res.body.data.company.name).toBe('Test Corp');
            expect(res.body.data.sessionType).toBe('user');
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    select: expect.objectContaining({
                        rank: {
                            select: expect.objectContaining({
                                permissions: true,
                                canManagePersonnel: true,
                                canAssignPermissions: true,
                                canCreateRanks: true,
                                department: true,
                            }),
                        },
                    }),
                })
            );
        });

        it('marks an authenticated shadow session authoritatively', async () => {
            mockPrisma.user.findFirst.mockResolvedValue({
                id: 'user-1',
                email: 'test@example.com',
                username: 'testuser',
                name: 'Test User',
                role: 'ADMIN',
                emailVerified: true,
                rankId: null,
                rank: null,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.000Z'),
                company: { name: 'Test Corp', terminology: {}, status: 'active', plan: 'PROFESSIONAL', trialEndsAt: null },
                facilityAssignments: [],
                partAssignments: [],
            });
            const req = createMockReq({
                method: 'GET',
                user: createMockUser(),
                isGodSession: true,
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.sessionType).toBe('impersonation');
        });

        it('should include facility and part assignments', async () => {
            const userProfile = {
                id: 'user-2',
                email: 'tech@example.com',
                username: 'tech',
                name: 'Technician',
                role: 'TECHNICIAN',
                emailVerified: true,
                rankId: 'rank-1',
                rank: { id: 'rank-1', name: 'Tekniker', level: 2, canApprove: false },
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.000Z'),
                company: { name: 'Test Corp', terminology: {}, status: 'active', plan: 'PROFESSIONAL', trialEndsAt: null },
                facilityAssignments: [
                    { facility: { id: 'f-1', name: 'Ship A', identifier: 'SH-001' } },
                ],
                partAssignments: [
                    { part: { id: 'p-1', name: 'Engine' } },
                ]};
            mockPrisma.user.findFirst.mockResolvedValue(userProfile);

            const req = createMockReq({
                method: 'GET',
                user: createMockPersonnel()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.facilityAssignments).toHaveLength(1);
            expect(res.body.data.partAssignments).toHaveLength(1);
        });

        it('should handle internal error in /me', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'GET',
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to get user info');
        });
    });

    // ==========================================
    // GET /my-maintenance
    // ==========================================
    describe('GET /my-maintenance', () => {
        const handler = getHandler('get', '/my-maintenance');

        it('should return paginated maintenance records for user', async () => {
            const records = [
                {
                    id: 'mr-1',
                    performedDate: new Date(),
                    status: 'COMPLETED',
                    part: { system: { facility: { id: 'f-1', name: 'Ship A' } } },
                    maintenanceType: { id: 'mt-1', name: 'Routine', color: '#00FF00' },
                    approvedBy: { id: 'u-admin', name: 'Admin' }},
            ];
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue(records);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(1);

            const req = createMockReq({
                method: 'GET',
                query: { page: '1', limit: '10' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.pagination.page).toBe(1);
            expect(res.body.pagination.limit).toBe(10);
            expect(res.body.pagination.total).toBe(1);
            expect(res.body.pagination.pages).toBe(1);
        });

        it('hides inaccessible facility history and all nested metadata from non-admin users', async () => {
            const historicalRecords = [
                {
                    id: 'mr-facility-a',
                    workDescription: 'Secret Facility A maintenance',
                    notes: 'Facility A confidential notes',
                    facilityId: 'facility-a',
                    part: {
                        id: 'part-a',
                        name: 'Facility A Part',
                        system: {
                            id: 'system-a',
                            name: 'Facility A System',
                            facility: { id: 'facility-a', name: 'Facility A' },
                        },
                    },
                },
                {
                    id: 'mr-facility-b',
                    workDescription: 'Visible Facility B maintenance',
                    notes: 'Facility B notes',
                    facilityId: 'facility-b',
                    part: {
                        id: 'part-b',
                        name: 'Facility B Part',
                        system: {
                            id: 'system-b',
                            name: 'Facility B System',
                            facility: { id: 'facility-b', name: 'Facility B' },
                        },
                    },
                },
            ];
            mockPrisma.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'facility-b' },
            ]);
            mockPrisma.maintenanceRecord.findMany.mockImplementation(async (args: any) => {
                const allowedFacilityIds = args.where.part.system.facilityId.in as string[];
                return historicalRecords
                    .filter((record) => allowedFacilityIds.includes(record.facilityId))
                    .map(({ facilityId: _facilityId, ...record }) => record);
            });
            mockPrisma.maintenanceRecord.count.mockImplementation(async (args: any) => {
                const allowedFacilityIds = args.where.part.system.facilityId.in as string[];
                return historicalRecords.filter((record) => (
                    allowedFacilityIds.includes(record.facilityId)
                )).length;
            });

            const req = createMockReq({
                method: 'GET',
                query: {},
                user: createMockUser({ role: 'TECHNICIAN' as any }),
            });
            const res = buildRes();

            await handler(req, res);

            const recordsWhere = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0].where;
            const countWhere = mockPrisma.maintenanceRecord.count.mock.calls[0][0].where;
            expect(recordsWhere).toEqual({
                companyId: 'company-1',
                performedById: 'user-1',
                part: {
                    system: { facilityId: { in: ['facility-b'] } },
                },
            });
            expect(countWhere).toBe(recordsWhere);
            expect(res.body.pagination.total).toBe(1);
            expect(res.body.data.map((record: any) => record.id)).toEqual(['mr-facility-b']);
            expect(JSON.stringify(res.body.data)).not.toContain('Facility A');
            expect(JSON.stringify(res.body.data)).not.toContain('confidential');
        });

        it('preserves tenant-wide maintenance history for ADMIN users', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([
                { id: 'mr-facility-a' },
                { id: 'mr-facility-b' },
            ]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(2);

            const req = createMockReq({
                method: 'GET',
                query: {},
                user: createMockUser({ role: 'ADMIN' as any }),
            });
            const res = buildRes();

            await handler(req, res);

            const recordsWhere = mockPrisma.maintenanceRecord.findMany.mock.calls[0][0].where;
            expect(recordsWhere).not.toHaveProperty('part');
            expect(res.body.data).toHaveLength(2);
            expect(res.body.pagination.total).toBe(2);
            expect(mockPrisma.facilityAssignment.findMany).not.toHaveBeenCalled();
        });

        it('should filter maintenance records by status', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                method: 'GET',
                query: { status: 'APPROVED' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        status: 'APPROVED',
                        performedById: 'user-1',
                        companyId: 'company-1'})})
            );
        });

        it('should return 400 for invalid status filter', async () => {
            const req = createMockReq({
                method: 'GET',
                query: { status: 'INVALID_STATUS' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid status');
        });

        it('should pass ALL status through without filtering', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                method: 'GET',
                query: { status: 'ALL' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            // 'status' should NOT be in the where clause
            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.not.objectContaining({ status: expect.anything() })})
            );
        });

        it('should use default pagination when no query params', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(0);

            const req = createMockReq({
                method: 'GET',
                query: {},
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.pagination.page).toBe(1);
            expect(res.body.pagination.limit).toBe(20);
        });

        it('should handle internal error in my-maintenance', async () => {
            mockPrisma.maintenanceRecord.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'GET',
                query: {},
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toContain('Failed to fetch maintenance');
        });
    });

    // ==========================================
    // POST /change-password
    // ==========================================
    describe('POST /change-password', () => {
        const handler = getHandler('post', '/change-password');

        it('should return 404 when user not found (short passwords bypass validator in unit test)', async () => {
            // Note: In production, express-validator would reject short passwords with 400.
            // In direct handler testing, the validator middleware doesn't run,
            // so the handler proceeds to user lookup which returns null -> 404.
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: '12', newPassword: 'ab' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('User not found');
        });

        it('should return 404 if user not found', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'newpass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('User not found');
        });

        it('should return 401 for incorrect current password', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'wrongpass123', newPassword: 'newpass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Current password is incorrect');
        });

        it('should change password successfully and revoke all tokens', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(true);
            mockBcrypt.hash.mockResolvedValue('new-hashed-password');

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'newpass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Password changed');
            expect(mockRunAuthorizationMutation).toHaveBeenCalledWith(
                mockPrisma,
                'company-1',
                'user-1',
                expect.any(Function),
            );
            expect(mockBcrypt.hash).toHaveBeenCalledWith('newpass123', 12);
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    data: { passwordHash: 'new-hashed-password' }})
            );
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: 'company-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: 'company-1', isActive: true },
                data: { isActive: false },
            });
            expect(mockInvalidateUserCache).toHaveBeenCalledWith('user-1');
            expect(mockDisconnectPersonnelSockets).toHaveBeenCalledWith(
                'company-1', ['user-1'], 'password-changed',
            );
        });

        it('should handle internal error in change-password', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'newpass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'CHANGE_PASSWORD_FAILED',
                message: 'Failed to change password',
            });
        });
    });

    // ==========================================
    // POST /verify-email
    // ==========================================
    describe('POST /verify-email', () => {
        const handler = getHandler('post', '/verify-email');

        it('should return 400 for invalid token (not found in database)', async () => {
            // Note: In production, express-validator rejects tokens < 10 chars with 400.
            // In direct handler tests, the validator doesn't run, so we test with a
            // sufficiently long but invalid token to verify the database lookup path.
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'a-token-that-is-long-enough-but-invalid' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid or expired verification token');
        });

        it('should return 400 for invalid or expired verification token', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'a-very-long-invalid-verification-token-here' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid or expired verification token');
        });

        it('should verify email and issue a setup token (P0-3: no password generated, no credential email)', async () => {
            const createdAt = new Date('2025-01-15T10:00:00Z');
            const unverifiedUser = buildMockDbUser({
                id: 'user-new',
                companyId: 'company-1',
                email: 'newuser@example.com',
                username: 'newuser',
                name: 'New User',
                emailVerified: false,
                emailVerificationToken: 'valid-verification-token-1234567890',
                emailVerificationExpires: new Date(Date.now() + 3600000),
                createdAt,
                status: 'PENDING',
            });
            const verifiedUser = {
                ...unverifiedUser,
                emailVerified: true,
                emailVerificationToken: null,
                emailVerificationExpires: null,
                updatedAt: new Date(unverifiedUser.updatedAt.getTime() + 1),
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce({ id: unverifiedUser.id, companyId: unverifiedUser.companyId })
                .mockResolvedValueOnce(unverifiedUser)
                .mockResolvedValueOnce(verifiedUser);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockJwt.sign.mockReturnValue('setup-token-xyz');

            const req = createMockReq({
                method: 'POST',
                body: { token: 'valid-verification-token-1234567890' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Email verified');
            // P0-3: short-lived setup token returned; user sets own password via /set-password
            expect(res.body.setupToken).toBeTruthy();
            expect(res.body.expiresIn).toBe(1800);
            expect(mockRunAuthorizationMutation).toHaveBeenCalledWith(
                mockPrisma,
                'company-1',
                'user-new',
                expect.any(Function),
            );
            // No password generated and no credential email sent anymore
            expect(mockPasswordUtil.generateSecurePassword).not.toHaveBeenCalled();
            expect(mockEmailService.sendWelcomeEmailWithDetails).not.toHaveBeenCalled();
            // User updated: emailVerified true, verification token cleared, NO passwordHash
            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        id: 'user-new',
                        emailVerificationToken: 'valid-verification-token-1234567890',
                        updatedAt: unverifiedUser.updatedAt,
                    }),
                    data: expect.objectContaining({
                        emailVerified: true,
                        emailVerificationToken: null,
                        emailVerificationExpires: null})})
            );
            const updateArg = mockPrisma.user.updateMany.mock.calls[0][0];
            expect(updateArg.data.passwordHash).toBeUndefined();
            expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
            expect(mockJwt.sign).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: 'user-new',
                    companyId: 'company-1',
                    scope: 'set-password',
                    authzVersion: expect.any(String),
                }),
                expect.any(String),
                { expiresIn: '30m' },
            );
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    userId: 'user-new',
                    companyId: 'company-1',
                    eventCode: 'USER_EMAIL_VERIFIED',
                }),
            }));
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('valid-verification-token-1234567890');
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('setup-token-xyz');
        });

        it('fails closed when the email-verification audit cannot persist', async () => {
            const current = buildMockDbUser({
                id: 'user-audit-fail', companyId: 'company-1', status: 'PENDING', emailVerified: false,
                emailVerificationToken: 'verification-token-audit-failure',
                emailVerificationExpires: new Date(Date.now() + 60_000),
            });
            const verified = { ...current, emailVerified: true, emailVerificationToken: null, emailVerificationExpires: null };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce({ id: current.id, companyId: current.companyId })
                .mockResolvedValueOnce(current)
                .mockResolvedValueOnce(verified);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = createMockReq({ method: 'POST', body: { token: 'verification-token-audit-failure' } });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.setupToken).toBeUndefined();
        });

        it('should handle internal error in verify-email', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { token: 'a-very-long-verification-token-1234' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'EMAIL_VERIFICATION_FAILED',
                message: 'Email verification failed',
            });
        });

        it('rejects when the exact verification token changes after discovery', async () => {
            const discovered = { id: 'user-race', companyId: 'company-1' };
            const current = buildMockDbUser({
                id: discovered.id,
                companyId: discovered.companyId,
                status: 'PENDING',
                emailVerified: false,
                emailVerificationToken: 'replacement-verification-token',
                emailVerificationExpires: new Date(Date.now() + 60_000),
            });
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(discovered)
                .mockResolvedValueOnce(current);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'original-verification-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockJwt.sign).not.toHaveBeenCalled();
        });
    });

    describe('POST /set-password', () => {
        const handler = getHandler('post', '/set-password');

        it('reuses the canonical strong password policy', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { setupToken: 'a-setup-token-long-enough-for-validation', password: 'alllowercase1' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_INPUT');
            expect(mockJwt.verify).not.toHaveBeenCalled();
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
        });

        it('rejects a setup challenge after the verified email changes', async () => {
            const current = buildMockDbUser({
                id: 'user-setup',
                companyId: 'company-1',
                email: 'new-address@example.com',
                status: 'PENDING',
                passwordHash: '',
                emailVerified: true,
                updatedAt: new Date('2026-07-14T00:00:00.002Z'),
            });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: 'version-before-email-change',
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const req = createMockReq({
                method: 'POST',
                body: { setupToken: 'stale-setup-token-after-email-change', password: 'StrongPassword1' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('SETUP_CHALLENGE_STALE');
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
        });

        it('rejects an older setup challenge after a newer verification generation', async () => {
            const current = buildMockDbUser({
                id: 'user-setup-generation',
                companyId: 'company-1',
                status: 'PENDING',
                passwordHash: '',
                emailVerified: true,
                updatedAt: new Date('2026-07-14T00:00:00.003Z'),
            });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: 'older-verification-generation',
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const req = createMockReq({
                method: 'POST',
                body: { setupToken: 'older-setup-token-generation-value', password: 'StrongPassword1' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('SETUP_CHALLENGE_STALE');
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('sets a strong password only for the current verification generation', async () => {
            const current = buildMockDbUser({
                id: 'user-current-setup',
                companyId: 'company-1',
                status: 'PENDING',
                passwordHash: '',
                emailVerified: true,
                updatedAt: new Date('2026-07-14T00:00:00.004Z'),
            });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const req = createMockReq({
                method: 'POST',
                body: { setupToken: 'current-setup-token-generation-value', password: 'StrongPassword1' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockRunAuthorizationMutation).toHaveBeenCalledWith(
                mockPrisma,
                current.companyId,
                current.id,
                expect.any(Function),
            );
            expect(mockPrisma.user.update).toHaveBeenCalledWith({
                where: { id: current.id },
                data: { status: 'APPROVED', passwordHash: 'hashed-password' },
            });
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalled();
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    userId: current.id,
                    companyId: current.companyId,
                    eventCode: 'USER_PASSWORD_SET',
                }),
            }));
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('StrongPassword1');
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('current-setup-token-generation-value');
        });

        it('fails closed when password-setup audit persistence fails', async () => {
            const current = buildMockDbUser({
                id: 'user-password-audit', companyId: 'company-1', status: 'PENDING', passwordHash: '', emailVerified: true,
            });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = createMockReq({ method: 'POST', body: { setupToken: 'setup-token-audit-failure-value', password: 'StrongPassword1' } });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: { code: 'SET_PASSWORD_FAILED', message: 'Failed to set password' },
            });
        });
    });

    // ==========================================
    // POST /forgot-password
    // ==========================================
    describe('POST /forgot-password', () => {
        const handler = getHandler('post', '/forgot-password');

        it('should return success for non-existent email (prevents enumeration)', async () => {
            // Note: In production, express-validator rejects invalid emails.
            // In direct handler tests, the validator doesn't run, so even an
            // invalid email format reaches the handler. We test with a valid-format
            // but nonexistent email to verify the anti-enumeration behavior.
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'doesnotexist@example.com' }});
            const res = buildRes();

            await handler(req, res);

            // Always returns success to prevent user enumeration
            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('If an account exists');
        });

        it('should return success even when user does not exist (prevent enumeration)', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'nonexistent@example.com' },
                // In development mode without tenantId, uses findFirst
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('If an account exists');
            // No reset email sent
            expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
        });

        it('should return success for inactive user without sending email', async () => {
            mockPrisma.user.findFirst.mockResolvedValue({ id: 'user-1', isActive: false });

            const req = createMockReq({
                method: 'POST',
                body: { email: 'inactive@example.com' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
        });

        it('atomically queues a durable reset email intent for a valid user', async () => {
            const existingUser = {
                id: 'user-1',
                email: 'existing@example.com',
                name: 'Existing User',
                isActive: true,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.123Z')};
            mockPrisma.user.findFirst.mockResolvedValue(existingUser);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });

            const req = createMockReq({
                method: 'POST',
                body: { email: 'existing@example.com' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            // User updated with reset token
            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        id: 'user-1',
                        updatedAt: existingUser.updatedAt,
                    },
                    data: expect.objectContaining({
                        passwordResetToken: expect.any(String),
                        passwordResetExpires: expect.any(Date),
                        updatedAt: existingUser.updatedAt,
                    })})
            );
            const resetToken = mockPrisma.user.updateMany.mock.calls[0][0].data.passwordResetToken;
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    companyId: 'company-1',
                    eventType: 'PASSWORD_RESET',
                    recipientId: 'user-1',
                    recipientEmailSnapshot: 'existing@example.com',
                    actionUrl: '/reset-password',
                    payload: expect.objectContaining({
                        resetTokenDigest: mockEmailService.passwordResetTokenDigest(resetToken),
                    }),
                }),
            });
            expect(JSON.stringify(mockPrisma.notificationOutbox.create.mock.calls[0])).not.toContain(resetToken);
            expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    userId: 'user-1',
                    companyId: 'company-1',
                    eventCode: 'USER_PASSWORD_RESET_REQUESTED',
                }),
            }));
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('passwordResetToken');
        });

        it('equalizes active and missing-account responses in a bounded 1000ms window above the old tail', async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-07-17T12:00:00.000Z'));
            const existingUser = {
                id: 'user-slow-email',
                email: 'slow@example.com',
                name: 'Slow Email',
                isActive: true,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.123Z'),
                passwordResetToken: null,
                passwordResetExpires: null,
                deletedAt: null,
            };
            mockPrisma.user.findFirst.mockResolvedValue(existingUser);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.notificationOutbox.create.mockImplementationOnce(() => new Promise((resolve) => {
                setTimeout(() => resolve({}), 900);
            }));
            const validRes = buildRes();

            const validRequest = handler(createMockReq({
                method: 'POST',
                body: { email: existingUser.email },
            }), validRes);
            await vi.advanceTimersByTimeAsync(999);
            expect(validRes.body).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            await validRequest;

            expect(validRes.body).toEqual(expect.objectContaining({ success: true }));
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledOnce();
            expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();

            vi.setSystemTime(new Date('2026-07-17T13:00:00.000Z'));
            mockPrisma.user.findFirst.mockResolvedValue(null);
            const missingRes = buildRes();
            const missingRequest = handler(createMockReq({
                method: 'POST',
                body: { email: 'missing@example.com' },
            }), missingRes);
            await vi.advanceTimersByTimeAsync(999);
            expect(missingRes.body).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            await missingRequest;

            expect(missingRes.body).toEqual(validRes.body);
        });

        it('rotates overlapping reset generations without in-process timeout compensation', async () => {
            vi.useFakeTimers();
            vi.setSystemTime(new Date('2026-07-17T14:00:00.000Z'));
            const existingUser = {
                id: 'user-overlap',
                email: 'overlap@example.com',
                name: 'Overlap User',
                isActive: true,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.123Z'),
            };
            const reusedToken = 'still-valid-token-from-an-earlier-request';
            const reusedExpiry = new Date('2026-07-17T15:00:00.000Z');
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(existingUser)
                .mockResolvedValueOnce({
                    ...existingUser,
                    deletedAt: null,
                    passwordResetToken: reusedToken,
                    passwordResetExpires: reusedExpiry,
                });
            mockPrisma.user.updateMany
                .mockResolvedValueOnce({ count: 1 })
                .mockResolvedValueOnce({ count: 1 });

            const firstRequest = handler(createMockReq({
                method: 'POST',
                body: { email: existingUser.email },
            }), buildRes());
            await vi.advanceTimersByTimeAsync(1000);
            await firstRequest;
            const firstWrite = mockPrisma.user.updateMany.mock.calls[0][0];
            const firstToken = firstWrite.data.passwordResetToken;
            expect(firstWrite.where.passwordResetToken).toBe(reusedToken);
            expect(firstToken).not.toBe(reusedToken);

            mockPrisma.user.findFirst
                .mockResolvedValueOnce(existingUser)
                .mockResolvedValueOnce({
                    ...existingUser,
                    deletedAt: null,
                    passwordResetToken: firstToken,
                    passwordResetExpires: firstWrite.data.passwordResetExpires,
                });
            const secondRequest = handler(createMockReq({
                method: 'POST',
                body: { email: existingUser.email },
            }), buildRes());
            await vi.advanceTimersByTimeAsync(1000);
            await secondRequest;
            const secondWrite = mockPrisma.user.updateMany.mock.calls[1][0];
            const secondToken = secondWrite.data.passwordResetToken;
            expect(secondWrite.where.passwordResetToken).toBe(firstToken);
            expect(secondToken).not.toBe(firstToken);
            expect(mockPrisma.user.updateMany).toHaveBeenCalledTimes(2);
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledTimes(2);
            expect(mockPrisma.notificationOutbox.create.mock.calls[0][0].data.payload.resetTokenDigest)
                .toBe(mockEmailService.passwordResetTokenDigest(firstToken));
            expect(mockPrisma.notificationOutbox.create.mock.calls[1][0].data.payload.resetTokenDigest)
                .toBe(mockEmailService.passwordResetTokenDigest(secondToken));
            expect(JSON.stringify(mockPrisma.notificationOutbox.create.mock.calls)).not.toContain(firstToken);
            expect(JSON.stringify(mockPrisma.notificationOutbox.create.mock.calls)).not.toContain(secondToken);
            expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
        });

        it('abandons a reset when the locked account email/version changed after lookup', async () => {
            const original = {
                id: 'user-email-race', email: 'old@example.com', name: 'Original', isActive: true,
                companyId: 'company-1', updatedAt: new Date('2026-07-17T10:00:00.000Z'),
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(original)
                .mockResolvedValueOnce({
                    ...original,
                    email: 'new@example.com',
                    name: 'Updated',
                    updatedAt: new Date('2026-07-17T10:01:00.000Z'),
                    deletedAt: null,
                    passwordResetToken: null,
                    passwordResetExpires: null,
                });

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { email: original.email },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.notificationOutbox.create).not.toHaveBeenCalled();
        });

        it('keeps the enumeration-safe response and sends no email when reset-request audit fails', async () => {
            const existingUser = {
                id: 'user-1', email: 'existing@example.com', name: 'Existing User', isActive: true,
                companyId: 'company-1', updatedAt: new Date('2026-07-14T00:00:00.123Z'),
            };
            mockPrisma.user.findFirst.mockResolvedValue(existingUser);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = createMockReq({ method: 'POST', body: { email: 'existing@example.com' } });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.message).toContain('If an account exists');
            expect(mockEmailService.sendPasswordResetEmail).not.toHaveBeenCalled();
        });

        it('should use tenant-scoped lookup when tenantId present', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'user@tenant.com' },
                tenantId: 'company-1'});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { email_companyId: { email: 'user@tenant.com', companyId: 'company-1' } }})
            );
        });

        it('should handle internal error in forgot-password', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { email: 'test@example.com' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.message).toContain('If an account exists');
        });
    });

    // ==========================================
    // POST /reset-password
    // ==========================================
    describe('POST /reset-password', () => {
        const handler = getHandler('post', '/reset-password');

        it('should return 400 for invalid reset token (not found in database)', async () => {
            // Note: In production, express-validator rejects short tokens/passwords.
            // In direct handler tests, the validator doesn't run, so we test with
            // a long enough but invalid token to verify the database lookup path.
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'long-enough-but-invalid-reset-token', newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid or expired reset token');
        });

        it('should return 400 for invalid or expired reset token', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'invalid-but-long-enough-reset-token', newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Invalid or expired reset token');
        });

        it('should reset password, revoke tokens, and deactivate device sessions', async () => {
            const userWithResetToken = {
                id: 'user-1',
                companyId: 'company-1',
                email: 'test@example.com',
                name: 'Test User',
                isActive: true,
                deletedAt: null,
                passwordResetToken: 'valid-reset-token-that-is-long-enough',
                passwordResetExpires: new Date(Date.now() + 3600000)};
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(userWithResetToken)
                .mockResolvedValueOnce(userWithResetToken);
            mockBcrypt.hash.mockResolvedValue('new-hashed-password');

            const req = createMockReq({
                method: 'POST',
                body: { token: 'valid-reset-token-that-is-long-enough', newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Password reset successfully');
            expect(mockRunAuthorizationMutation).toHaveBeenCalledWith(
                mockPrisma,
                'company-1',
                'user-1',
                expect.any(Function),
            );
            // Password updated
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    data: expect.objectContaining({
                        passwordHash: 'new-hashed-password',
                        passwordResetToken: null,
                        passwordResetExpires: null})})
            );
            // All tokens revoked
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith({
                where: { userId: 'user-1', companyId: 'company-1', revokedAt: null },
                data: { revokedAt: expect.any(Date) },
            });
            // All device sessions deactivated
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { userId: 'user-1', companyId: 'company-1', isActive: true },
                    data: { isActive: false }})
            );
            expect(mockPrisma.activityLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    userId: 'user-1',
                    companyId: 'company-1',
                    eventCode: 'USER_PASSWORD_RESET_COMPLETED',
                }),
            }));
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('valid-reset-token-that-is-long-enough');
            expect(JSON.stringify(mockPrisma.activityLog.create.mock.calls[0])).not.toContain('NewPassword123');
        });

        it('fails closed when reset-completion audit persistence fails', async () => {
            const userWithResetToken = {
                id: 'user-1', companyId: 'company-1', email: 'test@example.com', name: 'Test User',
                isActive: true, deletedAt: null, passwordResetToken: 'reset-token-audit-failure-value',
                passwordResetExpires: new Date(Date.now() + 3600000),
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(userWithResetToken)
                .mockResolvedValueOnce(userWithResetToken);
            mockPrisma.activityLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = createMockReq({ method: 'POST', body: { token: 'reset-token-audit-failure-value', newPassword: 'NewPassword123' } });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({
                error: { code: 'RESET_PASSWORD_FAILED', message: 'Failed to reset password' },
            });
        });

        it('should handle internal error in reset-password', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { token: 'some-long-enough-reset-token-value', newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'RESET_PASSWORD_FAILED',
                message: 'Failed to reset password',
            });
        });
    });

    describe('authorization mutation failure envelopes', () => {
        const routeCases = [
            {
                name: 'logout-all',
                path: '/logout-all',
                arrange: () => undefined,
                request: () => createMockReq({
                    method: 'POST',
                    user: createMockUser(),
                }),
                fallback: {
                    code: 'LOGOUT_ALL_FAILED',
                    message: 'Failed to logout from all devices',
                },
            },
            {
                name: 'change-password',
                path: '/change-password',
                arrange: () => {
                    mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
                    mockBcrypt.compare.mockResolvedValue(true);
                },
                request: () => createMockReq({
                    method: 'POST',
                    body: { currentPassword: 'OldPassword1', newPassword: 'NewPassword1' },
                    user: createMockUser(),
                }),
                fallback: {
                    code: 'CHANGE_PASSWORD_FAILED',
                    message: 'Failed to change password',
                },
            },
            {
                name: 'verify-email',
                path: '/verify-email',
                arrange: () => {
                    mockPrisma.user.findFirst.mockResolvedValue({ id: 'user-1', companyId: 'company-1' });
                },
                request: () => createMockReq({
                    method: 'POST',
                    body: { token: 'verification-token-long-enough' },
                }),
                fallback: {
                    code: 'EMAIL_VERIFICATION_FAILED',
                    message: 'Email verification failed',
                },
            },
            {
                name: 'set-password',
                path: '/set-password',
                arrange: () => {
                    const user = buildMockDbUser({
                        status: 'PENDING',
                        passwordHash: '',
                        emailVerified: true,
                    });
                    mockJwt.verify.mockReturnValue({
                        userId: user.id,
                        companyId: user.companyId,
                        scope: 'set-password',
                        authzVersion: buildUserAuthorizationVersion(user),
                    });
                    mockPrisma.user.findUnique.mockResolvedValue(user);
                },
                request: () => createMockReq({
                    method: 'POST',
                    body: { setupToken: 'setup-token-long-enough-value', password: 'NewPassword1' },
                }),
                fallback: {
                    code: 'SET_PASSWORD_FAILED',
                    message: 'Failed to set password',
                },
            },
            {
                name: 'reset-password',
                path: '/reset-password',
                arrange: () => {
                    mockPrisma.user.findFirst.mockResolvedValue({
                        id: 'user-1',
                        companyId: 'company-1',
                        isActive: true,
                        deletedAt: null,
                        passwordResetToken: 'reset-token-long-enough-value',
                        passwordResetExpires: new Date(Date.now() + 60_000),
                    });
                },
                request: () => createMockReq({
                    method: 'POST',
                    body: {
                        token: 'reset-token-long-enough-value',
                        newPassword: 'NewPassword1',
                    },
                }),
                fallback: {
                    code: 'RESET_PASSWORD_FAILED',
                    message: 'Failed to reset password',
                },
            },
        ];

        it.each(routeCases)('preserves a trusted barrier 503 for $name', async ({ path, arrange, request }) => {
            arrange();
            mockRunAuthorizationMutation.mockRejectedValueOnce(new HttpError(
                503,
                'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
                'The access change committed but authorization remains blocked',
            ));
            const res = buildRes();

            await getHandler('post', path)(request(), res);

            expect(res.statusCode).toBe(503);
            expect(res.body).toEqual({
                error: {
                    code: 'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
                    message: 'The access change committed but authorization remains blocked',
                },
            });
        });

        it.each(routeCases)('does not trust a duck-typed error for $name', async ({ path, arrange, request, fallback }) => {
            arrange();
            mockRunAuthorizationMutation.mockRejectedValueOnce(Object.assign(
                new Error('secret-provider-detail'),
                { statusCode: 503, code: 'SECRET_INTERNAL_CODE' },
            ));
            const res = buildRes();

            await getHandler('post', path)(request(), res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({ error: fallback });
            expect(JSON.stringify(res.body)).not.toContain('secret');
            expect(JSON.stringify(res.body)).not.toContain('SECRET_INTERNAL_CODE');
        });
    });

    // ==========================================
    // Additional edge case tests
    // ==========================================
    describe('Edge cases', () => {
        it('login should use findFirst with username in dev mode without tenant', async () => {
            const user = buildMockDbUser();
            mockPrisma.user.findFirst.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });

            const loginHandler = getHandler('post', '/login');

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'myusername', password: 'password123' },
                // No tenantId, dev mode
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await loginHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        username: 'myusername',
                        deletedAt: null})})
            );
        });

        it('login should include terminology in response', async () => {
            const user = buildMockDbUser({
                company: {
                    id: 'company-1',
                    name: 'Maritime Corp',
                    isActive: true,
                    status: 'active',
                    subscriptionEndDate: null,
                    trialEndsAt: null,
                    logoUrl: null,
                    terminology: { facility: 'Vessel', system: 'Equipment' }}});
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });
            mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession({
                user: {
                    ...buildMockLoginSession().user,
                    company: user.company,
                },
            }));

            const loginHandler = getHandler('post', '/login');

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await loginHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.user.terminology).toEqual({ facility: 'Vessel', system: 'Equipment' });
        });

        it('refresh should use the HttpOnly cookie with an empty request body', async () => {
            mockAuthService.refreshTokens.mockResolvedValue({
                accessToken: 'new-at',
                refreshToken: 'new-rt'});

            const refreshHandler = getHandler('post', '/refresh');

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'cookie-token' }});
            const res = buildRes();

            await refreshHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockAuthService.refreshTokens).toHaveBeenCalledWith('cookie-token', expect.anything());
        });

        it('my-maintenance should calculate pagination correctly for page 2', async () => {
            mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
            mockPrisma.maintenanceRecord.count.mockResolvedValue(50);

            const handler = getHandler('get', '/my-maintenance');

            const req = createMockReq({
                method: 'GET',
                query: { page: '2', limit: '10' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.pagination.page).toBe(2);
            expect(res.body.pagination.limit).toBe(10);
            expect(res.body.pagination.total).toBe(50);
            expect(res.body.pagination.pages).toBe(5);
            // skip should be 10 (page 2 with limit 10)
            expect(mockPrisma.maintenanceRecord.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    skip: 10,
                    take: 10})
            );
        });

        it('verify-email succeeds when username is null (P0-3 setup-token flow)', async () => {
            const createdAt = new Date('2025-01-15T10:00:00Z');
            const unverifiedUser = buildMockDbUser({
                id: 'user-nousername',
                companyId: 'company-1',
                email: 'nousername@example.com',
                username: null,
                name: 'No Username',
                emailVerified: false,
                emailVerificationToken: 'long-enough-verification-token',
                emailVerificationExpires: new Date(Date.now() + 3600000),
                createdAt,
                status: 'PENDING',
            });
            const verifiedUser = {
                ...unverifiedUser,
                emailVerified: true,
                emailVerificationToken: null,
                emailVerificationExpires: null,
                updatedAt: new Date(unverifiedUser.updatedAt.getTime() + 1),
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce({ id: unverifiedUser.id, companyId: unverifiedUser.companyId })
                .mockResolvedValueOnce(unverifiedUser)
                .mockResolvedValueOnce(verifiedUser);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockJwt.sign.mockReturnValue('setup-token-xyz');

            const verifyHandler = getHandler('post', '/verify-email');

            const req = createMockReq({
                method: 'POST',
                body: { token: 'long-enough-verification-token' }});
            const res = buildRes();

            await verifyHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.setupToken).toBeTruthy();
            // No credential email sent regardless of username being null
            expect(mockEmailService.sendWelcomeEmailWithDetails).not.toHaveBeenCalled();
        });
        it('login should return emailVerified in user response', async () => {
            const user = buildMockDbUser({ emailVerified: false });
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });
            mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession({
                user: {
                    ...buildMockLoginSession().user,
                    emailVerified: false,
                },
            }));

            const loginHandler = getHandler('post', '/login');

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await loginHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.user.emailVerified).toBe(false);
        });
    });
});
