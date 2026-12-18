import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser, createMockPersonnel } from '../__tests__/helpers';

// ============================================
// Hoisted mocks — available inside vi.mock factories
// ============================================
const { mockPrisma, mockGetTenantPrisma, mockAuthService, mockWorkspaceLoginService, mockBcrypt, mockJwt, mockLogger, mockPasswordUtil, mockDisconnectPersonnelSockets, mockInvalidateUserCache, MockDeviceLimitReachedError, MockRefreshAlreadyRotatedError, MockRevocationStoreUnavailableError } = vi.hoisted(() => {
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
    class MockRevocationStoreUnavailableError extends Error {
        readonly code = 'REVOCATION_STORE_UNAVAILABLE';
        constructor() {
            super('Redis revocation store unavailable');
            this.name = 'RevocationStoreUnavailableError';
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
            update: vi.fn().mockResolvedValue({})},
        adminAuditLog: {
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
        notificationOutbox: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'security-outbox-1' }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 })},
        activityLog: {
            create: vi.fn().mockResolvedValue({})},
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn(),
    };
    const mockGetTenantPrisma = vi.fn<(companyId: string) => unknown>(() => mockPrisma);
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
        generateWorkspaceSelectionLoginSession: vi.fn().mockResolvedValue(null),
        refreshTokens: vi.fn().mockResolvedValue(null),
        revokeAccessToken: vi.fn(),
        revokeToken: vi.fn().mockResolvedValue(true),
    };
    const mockWorkspaceLoginService = {
        prepare: vi.fn().mockResolvedValue(null),
        consume: vi.fn().mockResolvedValue(null),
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

    const mockPasswordUtil = {
        generateSecurePassword: vi.fn().mockReturnValue('SecureP@ss123')};

    return {
        mockPrisma,
        mockGetTenantPrisma,
        mockAuthService,
        mockWorkspaceLoginService,
        mockBcrypt,
        mockJwt,
        mockLogger,
        mockPasswordUtil,
        mockDisconnectPersonnelSockets: vi.fn(),
        mockInvalidateUserCache: vi.fn(),
        MockDeviceLimitReachedError,
        MockRefreshAlreadyRotatedError,
        MockRevocationStoreUnavailableError,
    };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mockGetTenantPrisma,
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-key-at-least-16-chars',
        nodeEnv: 'development',
        cookieSecure: false,
        cookieDomain: '',
        adminWebAuthnOrigin: 'https://admin.neryth.test',
    }}));

vi.mock('../config/logger', () => ({
    default: mockLogger}));

vi.mock('bcryptjs', () => ({
    default: mockBcrypt}));

vi.mock('jsonwebtoken', () => ({
    default: mockJwt}));

vi.mock('../services/authService', () => ({
    authService: mockAuthService,
    DeviceLimitReachedError: MockDeviceLimitReachedError,
    RefreshAlreadyRotatedError: MockRefreshAlreadyRotatedError,
}));

vi.mock('../services/cacheInvalidator', () => ({
    RevocationStoreUnavailableError: MockRevocationStoreUnavailableError,
}));

vi.mock('../services/workspaceLoginService', () => ({
    workspaceLoginService: mockWorkspaceLoginService,
}));

vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: mockDisconnectPersonnelSockets,
}));

vi.mock('../middleware/auth', () => ({
    invalidateUserCache: mockInvalidateUserCache,
    authenticate: vi.fn(),
    authenticateAdmin: vi.fn(),
    authorize: vi.fn(),
    checkPartAccess: vi.fn(),
    hasPermission: vi.fn(),
    requireAdminStepUp: vi.fn((_req: any, _res: any, next: any) => next()),
}));

const { mockCheckEmailDeliverability } = vi.hoisted(() => ({ mockCheckEmailDeliverability: vi.fn() }));
vi.mock('../utils/emailDeliverability', () => ({ checkEmailDeliverability: mockCheckEmailDeliverability }));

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
import type { IdentityTransaction } from './auth';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    buildSecurityActionToken,
    digestSecurityActionToken,
} from '../services/securityEventOutboxService';
import { digestInvitationToken } from '../services/tenantAccessInvitationDelivery';
import { PASSWORD_POLICY_MESSAGE } from '../utils/passwordPolicy';

// ============================================
// Helper: extract a route handler from the Express router
// ============================================
// Failed shared-host logins are padded to a fixed response-time floor (REV-S-02);
// run those calls on fake timers so the suite does not wait in real time.
async function callLogin(req: unknown, res: unknown): Promise<void> {
    vi.useFakeTimers();
    try {
        const pending = getHandler('post', '/login')(req, res);
        await vi.advanceTimersByTimeAsync(3000);
        await pending;
    } finally {
        vi.useRealTimers();
    }
}

function getHandler(method: string, path: string): (...args: unknown[]) => unknown {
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

async function runRouteStack(method: string, path: string, req: any, res: any): Promise<void> {
    const layer = (router as any).stack.find((candidate: any) =>
        candidate.route?.path === path && candidate.route?.methods[method]
    );
    if (!layer) {
        throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    }

    const handlers = layer.route.stack.map((entry: any) => entry.handle);
    for (const middleware of handlers.slice(0, -1)) {
        await new Promise<void>((resolve, reject) => {
            Promise.resolve(middleware(req, res, (error?: unknown) => {
                if (error) reject(error);
                else resolve();
            })).catch(reject);
        });
    }
    await handlers[handlers.length - 1](req, res);
}

// ============================================
// Helper: build a mock Response with cookie/clearCookie support
// ============================================
function buildRes() {
    const res = createMockRes();
    return Object.assign(res, { cookie: vi.fn(), clearCookie: vi.fn() });
}

// ============================================
// Shared test data
// ============================================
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
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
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

/** Item 4: the security rows written to the tenant activity log, newest last. */
function activityRows(): Array<Record<string, unknown>> {
    return mockPrisma.activityLog.create.mock.calls.map(([args]) => args.data);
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
    beforeEach(() => {
        vi.clearAllMocks();
        // Restore default mock return values after clearAllMocks
        mockCheckEmailDeliverability.mockResolvedValue({ ok: true });
        mockAuthService.checkAccountLock.mockResolvedValue({ locked: false });
        mockAuthService.recordLoginAttempt.mockResolvedValue(undefined);
        mockAuthService.generateTokenPair.mockResolvedValue({ accessToken: 'mock-access-token', refreshToken: 'mock-refresh-token' });
        mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession());
        mockAuthService.generateWorkspaceSelectionLoginSession.mockResolvedValue(buildMockLoginSession());
        mockWorkspaceLoginService.prepare.mockResolvedValue(null);
        mockWorkspaceLoginService.consume.mockResolvedValue(null);
        mockAuthService.refreshTokens.mockResolvedValue(null);
        mockAuthService.revokeToken.mockResolvedValue(true);
        mockAuthService.revokeAccessToken.mockResolvedValue(undefined);
        mockBcrypt.compare.mockResolvedValue(false);
        mockBcrypt.hash.mockResolvedValue('hashed-password');
        mockJwt.sign.mockReturnValue('mock-admin-jwt-token');
        mockJwt.verify.mockReset();
        vi.mocked(getTenantPrisma).mockImplementation(() => mockPrisma as never);
        mockPrisma.user.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 0 });
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.adminUser.findUnique.mockResolvedValue(null);
        mockPrisma.refreshToken.findUnique.mockResolvedValue(null);
        mockPrisma.deviceSession.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([]);
        mockPrisma.notificationOutbox.updateMany.mockResolvedValue({ count: 1 });
        mockPrisma.notificationOutbox.findFirst.mockResolvedValue(null);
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
            mockPrisma.user.findFirst.mockResolvedValue(null);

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
            expect(res.body.error.message).toBe('Invalid credentials');
        });

        it('rejects overlong tenant credentials before any bcrypt alias comparison', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: `Aa1${'x'.repeat(70)}` },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('VALIDATION_ERROR');
            expect(mockBcrypt.compare).not.toHaveBeenCalled();
            expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
            expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
        });

        it('should return 429 when account is locked due to brute-force', async () => {
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000 });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                ip: '203.0.113.9',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(429);
            expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
            // N-4: the lockout is evaluated for the caller's own network.
            expect(mockAuthService.checkAccountLock).toHaveBeenCalledWith('test@example.com', 'company-1', '203.0.113.9');
            // The lockout bounds the failure rows: a locked account writes neither an attempt nor an activity row.
            expect(mockAuthService.recordLoginAttempt).not.toHaveBeenCalled();
            expect(activityRows()).toEqual([]);
        });

        it('requires an organization before any shared-host user lookup', async () => {
            const req = createMockReq({
                method: 'POST',
                tenantSubdomain: 'app',
                body: { identifier: 'test@example.com', password: 'password123' },
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();

            await callLogin(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.message).toBe('Invalid credentials');
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
            expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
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
            expect(res.body.error.message).toBe('Invalid credentials');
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

        it('P1-1: shared host rejects organization hints without discovering another tenant', async () => {
            const req = createMockReq({
                method: 'POST',
                tenantSubdomain: 'app',
                body: {
                    identifier: 'someone@example.com',
                    password: 'password123',
                    organization: 'company-one',
                },
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();

            await callLogin(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockWorkspaceLoginService.prepare).not.toHaveBeenCalled();
            expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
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
            expect(res.body.error.message).toBe('Invalid credentials');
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
            expect(res.body.error.message).toBe('Invalid credentials');
        });

        it('should return 401 when company is inactive (state disclosed only after a correct password)', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser({
                company: { id: 'company-1', name: 'Dead Corp', isActive: false, logoUrl: null, terminology: {} }}));
            mockBcrypt.compare.mockResolvedValue(true);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.message).toBe('Company account is inactive');
        });

        // AUTHN-08: account-state codes must not be an enumeration oracle.
        describe.each([
            ['COMPANY_INACTIVE', {
                company: { ...buildMockDbUser().company, isActive: false },
            }],
            ['ACCOUNT_REJECTED', { status: 'REJECTED' }],
            ['ACCOUNT_PENDING', { status: 'PENDING', invitedById: 'inviter-1' }],
        ])('%s', (code, overrides) => {
            const attempt = async (passwordMatches: boolean) => {
                mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser(overrides));
                mockBcrypt.compare.mockResolvedValue(passwordMatches);
                const req = createMockReq({
                    method: 'POST',
                    body: { identifier: 'test@example.com', password: 'password123' },
                    tenantId: 'company-1',
                    headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
                const res = buildRes();
                await handler(req, res);
                return res;
            };

            it('returns the generic invalid-credentials response for a wrong password', async () => {
                const res = await attempt(false);

                expect(res.statusCode).toBe(401);
                expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
                expect(mockBcrypt.compare).toHaveBeenCalledWith('password123', expect.any(String));
                expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                    'test@example.com', '127.0.0.1', false, 'company-1', 'vitest/1.0',
                );
                expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
            });

            it('discloses the specific state only after the password verified', async () => {
                const res = await attempt(true);

                expect(res.statusCode).toBe(401);
                expect(res.body.error.code).toBe(code);
                expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
            });
        });

        it('records a wrong password against the known tenant user without the password', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'wrongpassword' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.message).toBe('Invalid credentials');
            expect(activityRows()).toEqual([expect.objectContaining({
                userId: 'user-1', companyId: 'company-1', eventCode: 'USER_LOGIN', outcome: 'FAILURE',
                metadata: expect.objectContaining({ reason: 'INVALID_PASSWORD' }),
            })]);
            expect(JSON.stringify(activityRows())).not.toContain('wrongpassword');
        });

        it('writes no activity row for an unknown account (nothing to attribute it to)', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'nobody@example.com', password: 'wrongpassword' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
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
            expect(res.body.error.message).toBe('Invalid credentials');
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'test@example.com', '127.0.0.1', false, 'company-1', 'vitest/1.0'
            );
        });

        it('rejects a new self-registered owner until email verification without issuing a session', async () => {
            const user = buildMockDbUser({
                createdAt: new Date('2026-08-24T12:00:00.000Z'),
                status: 'PENDING',
                isActive: false,
                emailVerified: false,
                invitedById: null,
                company: {
                    ...buildMockDbUser().company,
                    status: 'pending',
                    isActive: false,
                },
            });
            mockPrisma.user.findUnique.mockResolvedValue(user);

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                ip: '127.0.0.1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
            expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
            expect(res.cookie).not.toHaveBeenCalled();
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
            expect(res.body.data.accessToken).toBe('mock-access-token');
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
            expect(activityRows()).toEqual([expect.objectContaining({
                userId: 'user-1', companyId: 'company-1', action: 'LOGIN', eventCode: 'USER_LOGIN',
                category: 'USER_SESSION', entityType: 'User', entityId: 'user-1', outcome: 'SUCCESS',
            })]);
            expect(JSON.stringify(activityRows())).not.toMatch(/mock-access-token|mock-refresh-token|password123/);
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

        it('rejects normal web login for a deletion-pending account before session creation', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser({
                mobileDeletionRequestedAt: new Date('2026-08-05T03:00:00.000Z'),
            }));
            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
            expect(res.cookie).not.toHaveBeenCalled();
        });

        it('uses the workspace preparation path in development without a tenant context', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({
                kind: 'direct',
                candidate: { userId: 'user-1', companyId: 'company-1', passwordHashDigest: 'verified-digest', email: 'test@example.com' },
            });

            const req = createMockReq({
                method: 'POST',
                body: {
                    identifier: 'test@example.com',
                    password: 'password123',
                },
                // No tenantId
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockWorkspaceLoginService.prepare).toHaveBeenCalledWith('test@example.com', 'password123', expect.any(String));
            expect(mockAuthService.generateWorkspaceSelectionLoginSession).toHaveBeenCalledWith(
                'user-1', 'company-1', 'verified-digest', expect.anything(),
            );
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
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

        it('does not submit a new-device email directly from the route', async () => {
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
        });

        it('drops the user sockets and cached authorization when the login invalidated the access of a retired session', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(true);
            mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession({ staleDeviceAccessRevoked: true }));
            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'Chrome/120', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockInvalidateUserCache).toHaveBeenCalledWith('user-1');
            expect(mockDisconnectPersonnelSockets).toHaveBeenCalledWith('company-1', ['user-1'], 'device-session-removed');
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
            expect(res.body.error.message).toBe('Login failed');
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
            expect(res.body.error).toEqual({
                code: 'REFRESH_COOKIE_REQUIRED',
                message: 'Refresh cookie is required',
            });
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
            expect(res.body.data.accessToken).toBe('new-access-token');
            expect(res.body.data).not.toHaveProperty('refreshToken');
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

        it('rejects a body refresh token when the HttpOnly cookie is missing', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { refreshToken: 'body-refresh-token' },
                cookies: {}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body).toEqual({
                error: {
                    code: 'REFRESH_COOKIE_REQUIRED',
                    message: 'Refresh cookie is required',
                },
            });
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
            expect(res.body.error).toEqual({
                code: 'REFRESH_TOKEN_INVALID',
                message: 'Invalid or expired refresh token',
            });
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
            expect(res.clearCookie).not.toHaveBeenCalled();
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
            expect(res.body.error).toEqual({
                code: 'TOKEN_REFRESH_FAILED',
                message: 'Token refresh failed',
            });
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

        it('should logout successfully from body token', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { refreshToken: 'body-token' },
                cookies: {}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockAuthService.revokeToken).toHaveBeenCalledWith('body-token');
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
            expect(mockAuthService.revokeToken).not.toHaveBeenCalled();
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
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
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

            expect(mockAuthService.revokeAccessToken).toHaveBeenCalledWith('valid-access-token');
            expect(mockDisconnectPersonnelSockets).toHaveBeenCalledWith(
                'company-1',
                ['user-1'],
                'session-logged-out',
            );
            expect(activityRows()).toEqual([expect.objectContaining({
                userId: 'user-1', companyId: 'company-1', action: 'LOGOUT', eventCode: 'USER_LOGOUT', outcome: 'SUCCESS',
            })]);
            expect(JSON.stringify(activityRows())).not.toContain('valid-access-token');
        });

        it('fails logout closed when durable access-token revocation is unavailable', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'user-1',
                companyId: 'company-1',
                type: 'user',
            });
            mockAuthService.revokeAccessToken.mockRejectedValueOnce(
                new MockRevocationStoreUnavailableError(),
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
                    code: 'AUTHORIZATION_UNAVAILABLE',
                    message: 'Authentication is temporarily unavailable',
                },
            });
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
            expect(res.clearCookie).not.toHaveBeenCalled();
            expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('valid-access-token');
            expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('company-1');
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

            expect(mockAuthService.revokeAccessToken).toHaveBeenCalledWith('shadow-access-token');
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
        });

        it('fails closed without clearing cookies when refresh-token revocation fails', async () => {
            mockAuthService.revokeToken.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'some-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body).toEqual({
                error: {
                    code: 'AUTHORIZATION_UNAVAILABLE',
                    message: 'Authentication is temporarily unavailable',
                },
            });
            expect(res.clearCookie).not.toHaveBeenCalled();
            expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('some-token');
        });

        it('fails closed when access-token revocation throws an unexpected infrastructure error', async () => {
            mockJwt.verify.mockReturnValue({
                userId: 'user-1',
                companyId: 'company-1',
                type: 'user',
            });
            mockAuthService.revokeAccessToken.mockRejectedValueOnce(new Error('Redis transport failed'));
            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { access_token: 'valid-access-token' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body.error.code).toBe('AUTHORIZATION_UNAVAILABLE');
            expect(res.clearCookie).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
            expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('valid-access-token');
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
            // Authenticated route: the audit middleware writes this context after res.json.
            expect(req.activityContext).toMatchObject({
                eventCode: 'SESSION_REVOKED', category: 'USER_SESSION', entityType: 'User', entityId: 'user-1',
                safeMetadata: { scope: 'all-sessions' },
            });
        });

        it('should return 500 if the atomic logout transaction fails', async () => {
            mockPrisma.$transaction.mockRejectedValueOnce(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toContain('Failed to logout');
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
            expect(res.body.data.company.plan).toBe('PROFESSIONAL');
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    select: expect.objectContaining({
                        company: { select: expect.objectContaining({ plan: true, trialEndsAt: true, status: true }) },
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

        it('publishes the narrow identity transaction contract', () => {
            expectTypeOf<keyof IdentityTransaction>().toEqualTypeOf<
                '$queryRaw' | 'user' | 'refreshToken' | 'deviceSession' | 'notificationOutbox'
            >();
        });

        it('should reject a weak new password before user lookup', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: '12', newPassword: 'ab' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_PASSWORD_POLICY');
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        });

        it('should return 404 if user not found', async () => {
            mockPrisma.user.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'NewPass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error.message).toBe('User not found');
        });

        it('should return 401 for incorrect current password', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'wrongpass123', newPassword: 'NewPass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.message).toBe('Current password is incorrect');
        });

        // AUTHN-12 / REV-S-01: re-authentication failures feed their own `reauth:<userId>` lockout counters.
        it('records a failed re-authentication attempt for a wrong current password', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'wrongpass123', newPassword: 'NewPass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'reauth:user-1', '127.0.0.1', false, 'company-1', expect.any(String),
            );
        });

        it('refuses a locked account before comparing the current password', async () => {
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000, scope: 'source' });
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'wrongpass123', newPassword: 'NewPass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(429);
            expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
            expect(mockAuthService.checkAccountLock).toHaveBeenCalledWith('reauth:user-1', 'company-1', '127.0.0.1');
            expect(mockBcrypt.compare).not.toHaveBeenCalled();
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('should change password successfully and revoke all tokens', async () => {
            const user = buildMockDbUser({
                passwordResetToken: 'reset-digest',
                passwordResetExpires: new Date('2099-01-01T00:00:00.000Z'),
                pendingEmail: 'pending@example.com',
                pendingEmailChangeToken: 'email-change-digest',
                pendingEmailChangeExpires: new Date('2099-01-01T00:00:00.000Z'),
                pendingEmailChangeIntentId: 'email-change-intent-1',
            });
            mockPrisma.user.findFirst.mockResolvedValue(user);
            mockBcrypt.compare
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(false);
            mockBcrypt.hash.mockResolvedValue('new-hashed-password');

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'NewPass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Password changed');
            expect(mockBcrypt.hash).toHaveBeenCalledWith('NewPass123', 12);
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    data: expect.objectContaining({
                        passwordHash: 'new-hashed-password',
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        pendingEmail: null,
                        pendingEmailChangeToken: null,
                        pendingEmailChangeExpires: null,
                        pendingEmailChangeIntentId: null,
                    }) })
            );
            expect(mockPrisma.notificationOutbox.updateMany.mock.calls).toEqual(expect.arrayContaining([
                [expect.objectContaining({
                    where: expect.objectContaining({
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventType: 'SECURITY_PASSWORD_RESET',
                    }),
                    data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
                })],
                [expect.objectContaining({
                    where: expect.objectContaining({
                        companyId: user.companyId,
                        recipientId: user.id,
                        eventType: { in: ['SECURITY_EMAIL_CHANGE_NEW', 'SECURITY_EMAIL_CHANGE_OLD'] },
                        invitationId: 'email-change-intent-1',
                    }),
                    data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
                })],
            ]));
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
            expect(req.activityContext).toMatchObject({
                eventCode: 'PASSWORD_CHANGED', category: 'USER_SESSION', entityType: 'User', entityId: 'user-1',
            });
            expect(JSON.stringify(req.activityContext)).not.toMatch(/oldpass123|NewPass123/);
        });

        it('should handle internal error in change-password', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'NewPass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.message).toBe('Failed to change password');
        });
    });

    describe('POST /change-email', () => {
        it('requires password step-up and queues exactly two purpose-bound intents', async () => {
            const handler = getHandler('post', '/change-email');
            const user = buildMockDbUser({ email: 'old@example.com', passwordHash: 'old-hash' });
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(user)
                .mockResolvedValueOnce(null);
            mockBcrypt.compare.mockResolvedValue(true);
            const req = createMockReq({
                method: 'POST',
                user: createMockUser({ id: user.id, companyId: user.companyId }),
                body: { currentPassword: 'StrongPassword1', newEmail: ' New+Ops@Example.com ' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(202);
            expect(res.body.data.pendingEmail).toBe('new+ops@example.com');
            expect(mockPrisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: user.id },
                data: expect.objectContaining({
                    pendingEmail: 'new+ops@example.com',
                    pendingEmailChangeToken: expect.stringMatching(/^[0-9a-f]{64}$/),
                    pendingEmailChangeIntentId: expect.any(String),
                }),
            }));
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledTimes(2);
            const eventTypes = mockPrisma.notificationOutbox.create.mock.calls.map((call: readonly unknown[]) => {
                const input = call[0];
                if (typeof input !== 'object' || input === null || !('data' in input)) {
                    throw new Error('Notification outbox create call is malformed');
                }
                const data = input.data;
                if (typeof data !== 'object' || data === null || !('eventType' in data) || typeof data.eventType !== 'string') {
                    throw new Error('Notification outbox create payload is malformed');
                }
                return data.eventType;
            });
            expect(eventTypes).toEqual([
                'SECURITY_EMAIL_CHANGE_NEW',
                'SECURITY_EMAIL_CHANGE_OLD',
            ]);
        });

        it('rejects an email change without a valid step-up password', async () => {
            const handler = getHandler('post', '/change-email');
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);
            const req = createMockReq({
                method: 'POST',
                user: createMockUser(),
                body: { currentPassword: 'WrongPassword1', newEmail: 'new@example.com' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('CURRENT_PASSWORD_INVALID');
            expect(mockPrisma.notificationOutbox.create).not.toHaveBeenCalled();
        });

        it('checks deliverability of the canonical new address and still queues the change when deliverable', async () => {
            const handler = getHandler('post', '/change-email');
            const user = buildMockDbUser({ email: 'old@example.com' });
            mockPrisma.user.findFirst.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
            mockBcrypt.compare.mockResolvedValue(true);
            const res = buildRes();

            await handler(createMockReq({
                method: 'POST',
                user: createMockUser({ id: user.id, companyId: user.companyId }),
                body: { currentPassword: 'StrongPassword1', newEmail: ' New+Ops@Example.com ' },
            }), res);

            expect(res.statusCode).toBe(202);
            expect(mockCheckEmailDeliverability).toHaveBeenCalledTimes(1);
            expect(mockCheckEmailDeliverability).toHaveBeenCalledWith('new+ops@example.com');
        });

        it.each(['DISPOSABLE_DOMAIN', 'MAILBOX_NOT_FOUND'] as const)(
            'rejects an undeliverable new address (%s) with 400 EMAIL_UNDELIVERABLE, queues nothing and counts no failed attempt',
            async (reason) => {
                const handler = getHandler('post', '/change-email');
                mockCheckEmailDeliverability.mockResolvedValue({ ok: false, reason });
                mockBcrypt.compare.mockResolvedValue(false);
                const res = buildRes();

                await handler(createMockReq({
                    method: 'POST',
                    user: createMockUser(),
                    body: { currentPassword: 'WrongPassword1', newEmail: 'Nobody@Nowhere.example' },
                }), res);

                expect(res.statusCode).toBe(400);
                expect(res.body.error.code).toBe('EMAIL_UNDELIVERABLE');
                expect(res.body.details).toEqual({ reason });
                expect(mockCheckEmailDeliverability).toHaveBeenCalledWith('nobody@nowhere.example');
                expect(mockPrisma.$transaction).not.toHaveBeenCalled();
                expect(mockBcrypt.compare).not.toHaveBeenCalled();
                expect(mockPrisma.user.update).not.toHaveBeenCalled();
                expect(mockPrisma.notificationOutbox.create).not.toHaveBeenCalled();
                expect(mockAuthService.recordLoginAttempt).not.toHaveBeenCalled();
            },
        );

        it('records the failed step-up password against the lockout counters (AUTHN-12)', async () => {
            const handler = getHandler('post', '/change-email');
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
            mockBcrypt.compare.mockResolvedValue(false);
            const req = createMockReq({
                method: 'POST',
                user: createMockUser(),
                body: { currentPassword: 'WrongPassword1', newEmail: 'new@example.com' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'reauth:user-1', '127.0.0.1', false, 'company-1', expect.any(String),
            );
        });

        it('refuses a locked account before touching the password (AUTHN-12)', async () => {
            const handler = getHandler('post', '/change-email');
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000, scope: 'source' });
            const req = createMockReq({
                method: 'POST',
                user: createMockUser(),
                body: { currentPassword: 'WrongPassword1', newEmail: 'new@example.com' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(429);
            expect(res.body.error.code).toBe('ACCOUNT_LOCKED');
            expect(mockBcrypt.compare).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockCheckEmailDeliverability).not.toHaveBeenCalled();
        });

        it('keeps a non-object transaction failure on the generic fail-closed path', async () => {
            const handler = getHandler('post', '/change-email');
            mockPrisma.$transaction.mockRejectedValueOnce('primitive transaction failure');
            const req = createMockReq({
                method: 'POST',
                user: createMockUser(),
                body: { currentPassword: 'StrongPassword1', newEmail: 'new@example.com' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'CHANGE_EMAIL_FAILED',
                message: 'Failed to start email change',
            });
        });

        it('maps a structural identity error code without requiring an Error instance', async () => {
            const handler = getHandler('post', '/change-email');
            mockPrisma.$transaction.mockRejectedValueOnce({ code: 'EMAIL_IN_USE' });
            const req = createMockReq({
                method: 'POST',
                user: createMockUser(),
                body: { currentPassword: 'StrongPassword1', newEmail: 'new@example.com' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('EMAIL_IN_USE');
        });
    });

    describe('POST /change-email/confirm', () => {
        it('invalidates an old-address reset intent when the email changes', async () => {
            const handler = getHandler('post', '/change-email/confirm');
            const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
            const token = buildSecurityActionToken({
                purpose: 'email-change',
                companyId: 'company-1',
                userId: 'user-1',
                subjectId: 'user-1',
                intentId: 'email-change-intent-1',
                expiresAt,
            });
            const current = buildMockDbUser({
                email: 'old@example.com',
                pendingEmail: 'new@example.com',
                pendingEmailChangeToken: digestSecurityActionToken(token),
                pendingEmailChangeExpires: expiresAt,
                pendingEmailChangeIntentId: 'email-change-intent-1',
                passwordResetToken: 'old-address-reset-digest',
                passwordResetExpires: new Date('2099-01-01T00:00:00.000Z'),
            });
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(current)
                .mockResolvedValueOnce(null);
            const req = createMockReq({ method: 'POST', body: { token } });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: current.id },
                data: expect.objectContaining({
                    email: 'new@example.com',
                    passwordResetToken: null,
                    passwordResetExpires: null,
                }),
            }));
            expect(mockPrisma.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    companyId: current.companyId,
                    recipientId: current.id,
                    eventType: 'SECURITY_PASSWORD_RESET',
                }),
                data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
            }));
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
            expect(res.body.error.message).toContain('Invalid or expired verification token');
        });

        it('should return 400 for invalid or expired verification token', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'a-very-long-invalid-verification-token-here' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.message).toContain('Invalid or expired verification token');
        });

        it('should verify email and issue a setup token (P0-3: no password generated, no credential email)', async () => {
            const createdAt = new Date('2025-01-15T10:00:00Z');
            const verificationToken = 'valid-verification-token-1234567890';
            const unverifiedUser = buildMockDbUser({
                id: 'user-new',
                companyId: 'company-1',
                email: 'newuser@example.com',
                username: 'newuser',
                name: 'New User',
                emailVerified: false,
                emailVerificationToken: digestInvitationToken(verificationToken),
                emailVerificationExpires: new Date(Date.now() + 3600000),
                createdAt,
                status: 'PENDING',
                invitedById: 'admin-2',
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
                body: { token: verificationToken }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Email verified');
            // P0-3: short-lived setup token returned; user sets own password via /set-password
            expect(res.body.setupToken).toBeTruthy();
            expect(res.body.expiresIn).toBe(1800);
            // No password generated and no credential email sent anymore
            expect(mockPasswordUtil.generateSecurePassword).not.toHaveBeenCalled();
            // User updated: emailVerified true, verification token cleared, NO passwordHash
            expect(mockPrisma.user.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        id: 'user-new',
                        emailVerificationToken: digestInvitationToken(verificationToken),
                        updatedAt: unverifiedUser.updatedAt,
                    }),
                    data: expect.objectContaining({
                        emailVerified: true,
                        emailVerificationToken: null,
                        emailVerificationExpires: null})})
            );
            const updateArg = mockPrisma.user.updateMany.mock.calls[0][0];
            expect(updateArg.data.passwordHash).toBeUndefined();
            // Invited users have no password yet; only self-registered owners are reset.
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
            expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);
            expect(mockJwt.sign).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: 'user-new',
                    companyId: 'company-1',
                    scope: 'set-password',
                    authzVersion: expect.any(String),
                }),
                expect.any(String),
                { algorithm: 'HS256', expiresIn: '30m' },
            );
            // An invited user's token never carries the owner claim (D-4).
            expect(mockJwt.sign.mock.calls[0][0]).not.toHaveProperty('flow');
        });

        it('keeps a self-registered owner pending, discards the sign-up password and issues a setup token', async () => {
            const now = Date.now();
            const verificationToken = 'self-registration-verification-token-1234';
            const current = buildMockDbUser({
                id: 'self-owner-1',
                companyId: 'company-1',
                role: 'ADMIN',
                invitedById: null,
                status: 'PENDING',
                isActive: false,
                emailVerified: false,
                emailVerificationToken: digestInvitationToken(verificationToken),
                emailVerificationExpires: new Date(now + 3_600_000),
                emailVerificationInvitationId: 'self-invitation-1',
                passwordHash: '$2a$10$owner-selected-password',
            });
            const verifiedOwner = {
                ...current,
                emailVerified: true,
                emailVerificationToken: null,
                emailVerificationExpires: null,
                emailVerificationInvitationId: null,
            };
            const tenantDb = {
                ...mockPrisma,
                user: {
                    ...mockPrisma.user,
                    findFirst: vi.fn()
                        .mockResolvedValueOnce(current)
                        .mockResolvedValueOnce(verifiedOwner)
                        .mockResolvedValueOnce(verifiedOwner),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                company: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'company-1',
                        plan: 'evaluation',
                        status: 'pending',
                        isActive: false,
                        subscriptionStartDate: null,
                        subscriptionEndDate: null,
                        trialEndsAt: null,
                    }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                subscription: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'subscription-1',
                        companyId: 'company-1',
                        status: 'PENDING_EMAIL_VERIFICATION',
                        version: 1,
                    }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                selfServiceEnrollment: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'enrollment-1',
                        companyId: 'company-1',
                        subscriptionId: 'subscription-1',
                        ownerUserId: 'self-owner-1',
                        status: 'PENDING_EMAIL_VERIFICATION',
                        expiresAt: new Date(now + 3_600_000),
                    }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                subscriptionEvent: {
                    create: vi.fn().mockResolvedValue({ id: 'event-1' }),
                },
                notificationOutbox: {
                    findFirst: vi.fn().mockResolvedValue(null),
                    create: vi.fn().mockResolvedValue({ id: 'evaluation-review-outbox-1' }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
            };
            tenantDb.$transaction = vi.fn((callback: (tx: typeof tenantDb) => unknown) => callback(tenantDb));
            mockGetTenantPrisma.mockReturnValueOnce(tenantDb);
            mockPrisma.user.findFirst.mockResolvedValueOnce({
                id: current.id,
                companyId: current.companyId,
            });
            mockBcrypt.hash.mockResolvedValueOnce('unusable-after-verification');
            mockJwt.sign.mockReturnValueOnce('evaluation-setup-token');

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { token: verificationToken },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual({
                success: true,
                active: false,
                status: 'PENDING_ADMIN_APPROVAL',
                registrationOutcome: 'PENDING_ADMIN_APPROVAL',
                message: 'Email verified. Your 30-day evaluation request is awaiting administrator approval.',
                setupToken: 'evaluation-setup-token',
                expiresIn: 1800,
            });
            expect(tenantDb.user.updateMany.mock.calls[0][0].data.status).toBeUndefined();
            expect(tenantDb.company.updateMany).not.toHaveBeenCalled();
            // AUTHN-16: the sign-up password never survives verification.
            expect(tenantDb.user.update).toHaveBeenCalledWith({
                where: { id: 'self-owner-1' },
                data: { passwordHash: 'unusable-after-verification' },
            });
            expect(mockJwt.sign).toHaveBeenCalledWith(
                expect.objectContaining({ userId: 'self-owner-1', scope: 'set-password', flow: 'self-registration' }),
                expect.any(String),
                { algorithm: 'HS256', expiresIn: '30m' },
            );
        });

        it('activates an open sign-up Free owner but makes the mailbox owner choose the password (AUTHN-16)', async () => {
            const now = Date.now();
            const verificationToken = 'open-signup-verification-token-1234';
            const current = buildMockDbUser({
                id: 'free-owner-1',
                companyId: 'company-1',
                role: 'ADMIN',
                invitedById: null,
                status: 'PENDING',
                isActive: false,
                emailVerified: false,
                emailVerificationToken: digestInvitationToken(verificationToken),
                emailVerificationExpires: new Date(now + 3_600_000),
                emailVerificationInvitationId: 'free-invitation-1',
                passwordHash: '$2a$10$owner-selected-password',
            });
            const verifiedOwner = {
                ...current,
                emailVerified: true,
                emailVerificationToken: null,
                emailVerificationExpires: null,
                emailVerificationInvitationId: null,
            };
            const activatedOwner = { ...verifiedOwner, status: 'APPROVED', isActive: true };
            const tenantDb = {
                ...mockPrisma,
                user: {
                    ...mockPrisma.user,
                    findFirst: vi.fn()
                        .mockResolvedValueOnce(current)
                        .mockResolvedValueOnce(verifiedOwner)
                        .mockResolvedValueOnce(activatedOwner),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                company: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'company-1',
                        name: 'Free Co',
                        subdomain: 'free-co',
                        plan: 'free',
                        status: 'pending',
                        isActive: false,
                        subscriptionStartDate: null,
                        subscriptionEndDate: null,
                        trialEndsAt: null,
                    }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                subscription: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'subscription-1',
                        companyId: 'company-1',
                        status: 'PENDING_EMAIL_VERIFICATION',
                        version: 1,
                    }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                selfServiceEnrollment: {
                    findFirst: vi.fn().mockResolvedValue({
                        id: 'enrollment-1',
                        companyId: 'company-1',
                        subscriptionId: 'subscription-1',
                        ownerUserId: 'free-owner-1',
                        status: 'PENDING_EMAIL_VERIFICATION',
                        expiresAt: new Date(now + 3_600_000),
                    }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                subscriptionEvent: { create: vi.fn().mockResolvedValue({ id: 'event-1' }) },
                notificationOutbox: {
                    findFirst: vi.fn().mockResolvedValue(null),
                    create: vi.fn().mockResolvedValue({ id: 'must-not-be-created' }),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
            };
            tenantDb.$transaction = vi.fn((callback: (tx: typeof tenantDb) => unknown) => callback(tenantDb));
            mockGetTenantPrisma.mockReturnValueOnce(tenantDb);
            mockPrisma.user.findFirst.mockResolvedValueOnce({ id: current.id, companyId: current.companyId });
            mockBcrypt.hash.mockResolvedValueOnce('unusable-after-verification');
            mockJwt.sign.mockReturnValueOnce('free-owner-setup-token');

            const res = buildRes();
            await handler(createMockReq({ method: 'POST', body: { token: verificationToken } }), res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual({
                success: true,
                message: 'Email verified. Please set your password to complete registration.',
                setupToken: 'free-owner-setup-token',
                expiresIn: 1800,
            });
            expect(res.body).not.toHaveProperty('registrationOutcome');
            expect(res.body).not.toHaveProperty('active');
            // The password chosen at sign-up (possibly by someone else) is replaced by a
            // hash of 32 random bytes inside the verification transaction.
            expect(mockBcrypt.hash).toHaveBeenCalledWith(expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), 12);
            expect(tenantDb.user.update).toHaveBeenCalledWith({
                where: { id: 'free-owner-1' },
                data: { passwordHash: 'unusable-after-verification' },
            });
            expect(tenantDb.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    status: 'active', isActive: true, subscriptionEndDate: null, trialEndsAt: null,
                }),
            }));
            expect(tenantDb.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ status: 'ACTIVE', trialEndsAt: null, currentPeriodEnd: null }),
            }));
            expect(tenantDb.notificationOutbox.create).not.toHaveBeenCalled();
            expect(mockJwt.sign).toHaveBeenCalledWith(
                expect.objectContaining({ userId: 'free-owner-1', scope: 'set-password', authzVersion: expect.any(String), flow: 'self-registration' }),
                expect.any(String),
                { algorithm: 'HS256', expiresIn: '30m' },
            );
        });

        it.each([
            ['a short token', { token: 'short' }],
            ['a missing token', {}],
            ['a non-string token', { token: 12345678901234 }],
            ['an object token', { token: { $gt: '' } }],
        ])('Y-4: returns the same invalid-or-expired error for %s', async (_label, body) => {
            mockPrisma.user.findFirst.mockResolvedValue(null);
            const malformedReq = createMockReq({ method: 'POST', body });
            const malformedRes = buildRes();
            await runRouteStack('post', '/verify-email', malformedReq, malformedRes);

            const unknownReq = createMockReq({
                method: 'POST',
                body: { token: 'a-token-that-is-long-enough-but-unknown' },
            });
            const unknownRes = buildRes();
            await runRouteStack('post', '/verify-email', unknownReq, unknownRes);

            expect(malformedRes.statusCode).toBe(400);
            expect(malformedRes.body).toEqual(unknownRes.body);
            expect(malformedRes.body.error).toEqual({
                code: 'VERIFICATION_TOKEN_INVALID_OR_EXPIRED',
                message: 'Invalid or expired verification token',
            });
        });

        it('should handle internal error in verify-email', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { token: 'a-very-long-verification-token-1234' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.message).toBe('Email verification failed');
        });

        it('uses signed invitation routing claims and confirms the matching lifecycle tenant-scoped', async () => {
            const token = 'signed.header.signature';
            const current = buildMockDbUser({
                id: 'user-signed',
                companyId: 'company-1',
                status: 'PENDING',
                isActive: true,
                emailVerified: false,
                emailVerificationToken: digestInvitationToken(token),
                emailVerificationExpires: new Date(Date.now() + 60_000),
                emailVerificationInvitationId: 'invitation-1',
                emailVerificationResendAvailableAt: new Date(Date.now() + 30_000),
                invitedById: 'admin-2',
            });
            const verified = { ...current, emailVerified: true, emailVerificationToken: null };
            mockJwt.verify.mockReturnValue({
                companyId: 'company-1',
                userId: 'user-signed',
                invitationId: 'invitation-1',
                purpose: 'tenant-access-invitation',
            });
            const tenantDb: any = {
                ...mockPrisma,
                user: {
                    ...mockPrisma.user,
                    findFirst: vi.fn(),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                notificationOutbox: {
                    findFirst: vi.fn().mockResolvedValue(null),
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                },
                $queryRaw: vi.fn().mockResolvedValue([]),
            };
            tenantDb.$transaction = vi.fn((callback: (tx: any) => unknown) => callback(tenantDb));
            vi.mocked(getTenantPrisma).mockReturnValueOnce(tenantDb);
            tenantDb.user.findFirst
                .mockResolvedValueOnce(current)
                .mockResolvedValueOnce(verified);

            const res = buildRes();
            await handler(createMockReq({ method: 'POST', body: { token } }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
            expect(getTenantPrisma).toHaveBeenCalledWith('company-1');
            expect(tenantDb.user.findFirst.mock.calls[0][0]).toMatchObject({ where: { id: 'user-signed', _includeDeleted: true } });
            expect(tenantDb.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    companyId: 'company-1', recipientId: 'user-signed', invitationId: 'invitation-1',
                }),
                data: expect.objectContaining({ deliveryStatus: 'CONFIRMED' }),
            }));
            expect(tenantDb.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    emailVerificationInvitationId: null,
                    emailVerificationResendAvailableAt: null,
                }),
            }));
        });

        it('rechecks signed and durable expiry against a fresh clock after the row lock', async () => {
            vi.useFakeTimers();
            try {
                const startedAt = new Date('2026-07-17T10:00:00.000Z');
                vi.setSystemTime(startedAt);
                const token = 'signed.header.signature';
                const claims = {
                    companyId: 'company-1',
                    userId: 'user-delayed',
                    invitationId: 'invitation-delayed',
                    purpose: 'tenant-access-invitation',
                };
                mockJwt.verify.mockImplementation((_token: string, _secret: string, options: any) => {
                    if (options.clockTimestamp > Math.floor(startedAt.getTime() / 1000)) {
                        throw new Error('jwt expired');
                    }
                    return claims;
                });
                const tenantDb: any = {
                    ...mockPrisma,
                    user: {
                        ...mockPrisma.user,
                        findFirst: vi.fn(),
                        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    },
                    notificationOutbox: {
                        findFirst: vi.fn().mockResolvedValue(null),
                        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    },
                    $queryRaw: vi.fn().mockImplementation(async () => {
                        vi.setSystemTime(new Date(startedAt.getTime() + 2_000));
                        return [];
                    }),
                };
                tenantDb.$transaction = vi.fn((callback: (tx: any) => unknown) => callback(tenantDb));
                vi.mocked(getTenantPrisma).mockReturnValueOnce(tenantDb);

                const res = buildRes();
                await handler(createMockReq({ method: 'POST', body: { token } }), res);

                expect(res.statusCode).toBe(400);
                expect(tenantDb.$queryRaw).toHaveBeenCalledOnce();
                expect(tenantDb.user.findFirst).not.toHaveBeenCalled();
                expect(tenantDb.user.updateMany).not.toHaveBeenCalled();
            } finally {
                vi.useRealTimers();
            }
        });

        it('rejects a malformed signed token without using the legacy global bootstrap', async () => {
            mockJwt.verify.mockImplementationOnce(() => { throw new Error('invalid signature'); });
            const res = buildRes();
            await handler(createMockReq({ method: 'POST', body: { token: 'bad.header.signature' } }), res);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.message).toBe('Invalid or expired verification token');
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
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

        it.each([
            ['an empty body', {}],
            ['a missing password', { setupToken: 'a-setup-token-long-enough-for-validation' }],
            ['a non-string password', { setupToken: 'a-setup-token-long-enough-for-validation', password: 12345678 }],
            ['a truncated setup token', { setupToken: 'short', password: 'weak' }],
            ['a non-string setup token', { setupToken: ['x'.repeat(30)], password: 'StrongPass123' }],
        ])('O-4: returns a generic error without the password policy for %s', async (_label, body) => {
            const req = createMockReq({ method: 'POST', body });
            const res = buildRes();

            await runRouteStack('post', '/set-password', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'INVALID_INPUT', message: 'Invalid request' });
            expect(JSON.stringify(res.body)).not.toMatch(/uppercase|lowercase|UTF-8|8-72/i);
            expect(mockJwt.verify).not.toHaveBeenCalled();
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
        });

        it('O-4: still explains the policy for a well-formed request with a weak password', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { setupToken: 'a-setup-token-long-enough-for-validation', password: 'alllowercase1' },
            });
            const res = buildRes();

            await runRouteStack('post', '/set-password', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_INPUT');
            expect(res.body.error.message).toBe(PASSWORD_POLICY_MESSAGE);
            expect(mockJwt.verify).not.toHaveBeenCalled();
        });

        it('N-8: verifies the setup token with a pinned HS256 algorithm', async () => {
            mockJwt.verify.mockImplementationOnce(() => { throw new Error('invalid algorithm'); });
            const req = createMockReq({
                method: 'POST',
                body: { setupToken: 'a-setup-token-long-enough-for-validation', password: 'StrongPass123' },
            });
            const res = buildRes();

            await runRouteStack('post', '/set-password', req, res);

            expect(mockJwt.verify).toHaveBeenCalledWith(
                'a-setup-token-long-enough-for-validation',
                expect.any(String),
                { algorithms: ['HS256'] },
            );
            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('INVALID_TOKEN');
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
            expect(mockPrisma.user.update).toHaveBeenCalledWith({
                where: { id: current.id },
                data: { status: 'APPROVED', passwordHash: 'hashed-password' },
            });
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalled();
        });

        // AUTHN-16: after verification a self-registered owner holds an unusable hash.
        function verifiedSelfRegisteredOwner(overrides: Record<string, unknown>) {
            return buildMockDbUser({
                id: 'self-owner-setup',
                companyId: 'company-1',
                role: 'ADMIN',
                invitedById: null,
                passwordHash: '$2a$12$unusable-after-verification',
                emailVerified: true,
                updatedAt: new Date('2026-07-14T00:00:00.005Z'),
                ...overrides,
            });
        }

        it('lets the verified mailbox owner of an open sign-up set the password without touching activation', async () => {
            const current = verifiedSelfRegisteredOwner({ status: 'APPROVED', isActive: true });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
                flow: 'self-registration',
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'self-owner-setup-token-value-long', password: 'StrongPassword1' },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.update).toHaveBeenCalledWith({
                where: { id: current.id },
                data: { passwordHash: 'hashed-password' },
            });
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(activityRows()).toEqual([expect.objectContaining({
                userId: 'self-owner-setup', eventCode: 'PASSWORD_CHANGED', outcome: 'SUCCESS',
                metadata: expect.objectContaining({ flow: 'initial-setup' }),
            })]);
        });

        it('Y-3: writes the proof row inside the password transaction and fails the request if it cannot', async () => {
            const current = verifiedSelfRegisteredOwner({ status: 'APPROVED', isActive: true });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
                flow: 'self-registration',
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);
            const txClient = { ...mockPrisma, activityLog: { create: vi.fn().mockRejectedValue(new Error('pool exhausted')) } };
            mockPrisma.$transaction.mockImplementationOnce((callback: (tx: typeof txClient) => unknown) => callback(txClient));

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'self-owner-setup-token-value-long', password: 'StrongPassword1' },
            }), res);

            // A real transaction rolls the hash back with the row; the owner is told it failed and can retry.
            expect(res.statusCode).toBe(500);
            expect(txClient.activityLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
                companyId: 'company-1', entityId: current.id, eventCode: 'PASSWORD_CHANGED', outcome: 'SUCCESS',
                metadata: expect.objectContaining({ flow: 'initial-setup' }),
            }) });
            // Not written outside the transaction either.
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
        });

        it('lets a verified evaluation owner set the password while approval is pending, without approving', async () => {
            const current = verifiedSelfRegisteredOwner({ status: 'PENDING', isActive: false });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
                flow: 'self-registration',
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'evaluation-owner-setup-token-long', password: 'StrongPassword1' },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.update).toHaveBeenCalledWith({
                where: { id: current.id },
                data: { passwordHash: 'hashed-password' },
            });
        });

        it('rejects a replayed owner setup token once the password has been chosen', async () => {
            const beforeSetup = verifiedSelfRegisteredOwner({ status: 'APPROVED', isActive: true });
            const afterSetup = { ...beforeSetup, passwordHash: '$2a$12$owner-chosen-after-verification' };
            mockJwt.verify.mockReturnValue({
                userId: beforeSetup.id,
                companyId: beforeSetup.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(beforeSetup),
                flow: 'self-registration',
            });
            mockPrisma.user.findUnique.mockResolvedValue(afterSetup);
            mockPrisma.user.findFirst.mockResolvedValue(afterSetup);

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'replayed-owner-setup-token-value', password: 'StrongPassword2' },
            }), res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('SETUP_CHALLENGE_STALE');
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('still refuses an inactive invited user', async () => {
            const current = buildMockDbUser({
                id: 'invited-inactive',
                companyId: 'company-1',
                status: 'PENDING',
                isActive: false,
                invitedById: 'admin-2',
                passwordHash: '',
                emailVerified: true,
            });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'inactive-invited-setup-token-long', password: 'StrongPassword1' },
            }), res);

            expect(res.statusCode).toBe(409);
            // Ineligible is not "already set": the page must not show it as success.
            expect(res.body.error.code).toBe('SETUP_NOT_AVAILABLE');
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        // D-4: without the claim only verify-email writes, the owner-shaped exception does not apply.
        it('does not overwrite an active admin without an inviter when the token lacks the self-registration claim', async () => {
            const current = verifiedSelfRegisteredOwner({ status: 'APPROVED', isActive: true });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'operator-created-admin-setup-token', password: 'StrongPassword1' },
            }), res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('ALREADY_SET');
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('does not let a pending admin without the claim pass the inactive-account check', async () => {
            const current = verifiedSelfRegisteredOwner({ status: 'PENDING', isActive: false });
            mockJwt.verify.mockReturnValue({
                userId: current.id,
                companyId: current.companyId,
                scope: 'set-password',
                authzVersion: buildUserAuthorizationVersion(current),
            });
            mockPrisma.user.findUnique.mockResolvedValue(current);
            mockPrisma.user.findFirst.mockResolvedValue(current);

            const res = buildRes();
            await handler(createMockReq({
                method: 'POST',
                body: { setupToken: 'pending-admin-without-claim-token', password: 'StrongPassword1' },
            }), res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('SETUP_NOT_AVAILABLE');
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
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
        });

        it('atomically stores a reset digest and queues the durable security event', async () => {
            const existingUser = {
                id: 'user-1',
                email: 'existing@example.com',
                name: 'Existing User',
                isActive: true,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.123Z')};
            mockPrisma.user.findFirst.mockResolvedValue(existingUser);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 1 });
            mockPrisma.notificationOutbox.findFirst.mockResolvedValue(null);
            mockPrisma.notificationOutbox.create.mockResolvedValue({ id: 'security-reset-1' });

            const req = createMockReq({
                method: 'POST',
                body: { email: 'existing@example.com' },
                tenantId: 'company-1',
            });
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
            expect(mockPrisma.notificationOutbox.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    eventType: 'SECURITY_PASSWORD_RESET',
                    recipientId: 'user-1',
                    recipientEmailSnapshot: null,
                    payload: expect.anything(),
                }),
            }));
        });

        it('reuses one still-valid durable reset intent without mutating or duplicating outbox state', async () => {
            const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
            const intentId = 'existing-reset-intent';
            const token = buildSecurityActionToken({
                purpose: 'password-reset',
                companyId: 'company-1',
                userId: 'user-1',
                subjectId: 'user-1',
                intentId,
                expiresAt,
            });
            const existingUser = {
                id: 'user-1',
                email: 'existing@example.com',
                name: 'Existing User',
                isActive: true,
                deletedAt: null,
                companyId: 'company-1',
                updatedAt: new Date('2026-07-14T00:00:00.123Z'),
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(existingUser)
                .mockResolvedValueOnce({
                    isActive: true,
                    deletedAt: null,
                    emailDeliveryComplaintAt: null,
                    passwordResetToken: digestSecurityActionToken(token),
                    passwordResetExpires: expiresAt,
                    updatedAt: existingUser.updatedAt,
                });
            mockPrisma.notificationOutbox.findFirst.mockResolvedValue({ invitationId: intentId });

            const req = createMockReq({
                method: 'POST',
                body: { email: existingUser.email },
                tenantId: 'company-1',
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual(expect.objectContaining({
                success: true,
                message: expect.stringContaining('has been queued'),
            }));
            expect(mockPrisma.notificationOutbox.findFirst).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    companyId: 'company-1',
                    recipientId: 'user-1',
                    eventType: 'SECURITY_PASSWORD_RESET',
                    invitationExpiresAt: expiresAt,
                }),
                select: { invitationId: true },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            });
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.notificationOutbox.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.notificationOutbox.create).not.toHaveBeenCalled();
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
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { email: 'user@tenant.com', companyId: 'company-1' }})
            );
        });

        it('keeps the public response enumeration-safe on internal failure', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { email: 'test@example.com' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual(expect.objectContaining({
                success: true,
                message: expect.stringContaining('If an account exists'),
            }));
        });
    });

    // ==========================================
    // POST /reset-password
    // ==========================================
    describe('POST /reset-password', () => {
        const handler = getHandler('post', '/reset-password');

        it('returns the canonical validation error when route validators reject the payload', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {
                    token: 'short',
                    newPassword: 123,
                },
            });
            const res = buildRes();

            await runRouteStack('post', '/reset-password', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'VALIDATION_ERROR',
                message: 'Invalid input',
            });
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        });

        it('returns INVALID_PASSWORD_POLICY without consuming the reset token', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {
                    token: 'valid-reset-token-that-is-long-enough',
                    newPassword: 'Aa1234',
                },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'INVALID_PASSWORD_POLICY',
                message: PASSWORD_POLICY_MESSAGE,
            });
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('returns RESET_TOKEN_INVALID_OR_EXPIRED for a used or expired token', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(null);
            const req = createMockReq({
                method: 'POST',
                body: {
                    token: 'expired-reset-token-that-is-long-enough',
                    newPassword: 'ValidPass1',
                },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('RESET_TOKEN_INVALID_OR_EXPIRED');
        });

        it('rejects a reset token consumed after lookup without changing credentials', async () => {
            const expiresAt = new Date(Date.now() + 3600000);
            const userWithResetToken = {
                id: 'user-1',
                companyId: 'company-1',
                email: 'test@example.com',
                name: 'Test User',
                isActive: true,
                deletedAt: null,
                passwordResetToken: 'reset-token-consumed-during-request',
                passwordResetExpires: expiresAt,
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(userWithResetToken)
                .mockResolvedValueOnce({
                    ...userWithResetToken,
                    passwordResetToken: null,
                    passwordResetExpires: null,
                });

            const req = createMockReq({
                method: 'POST',
                body: {
                    token: 'reset-token-consumed-during-request',
                    newPassword: 'NewPassword123',
                },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'RESET_TOKEN_INVALID_OR_EXPIRED',
                message: 'This password reset link is invalid, expired, or has already been used',
            });
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
            expect(mockInvalidateUserCache).not.toHaveBeenCalled();
            expect(mockDisconnectPersonnelSockets).not.toHaveBeenCalled();
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
        });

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
            expect(res.body.error).toEqual({
                code: 'RESET_TOKEN_INVALID_OR_EXPIRED',
                message: 'This password reset link is invalid, expired, or has already been used',
            });
        });

        it('should return 400 for invalid or expired reset token', async () => {
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { token: 'invalid-but-long-enough-reset-token', newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'RESET_TOKEN_INVALID_OR_EXPIRED',
                message: 'This password reset link is invalid, expired, or has already been used',
            });
        });

        it('rejects a persisted reset digest when it is supplied as the bearer token', async () => {
            const leakedDigest = 'a'.repeat(64);
            const userWithResetToken = {
                id: 'user-1',
                companyId: 'company-1',
                email: 'test@example.com',
                name: 'Test User',
                isActive: true,
                deletedAt: null,
                passwordResetToken: leakedDigest,
                passwordResetExpires: new Date(Date.now() + 3600000),
            };
            mockPrisma.user.findFirst.mockResolvedValue(userWithResetToken);
            const req = createMockReq({
                method: 'POST',
                body: { token: leakedDigest, newPassword: 'NewPassword123' },
            });
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    passwordResetToken: digestSecurityActionToken(leakedDigest),
                }),
            }));
            expect(mockPrisma.user.update).not.toHaveBeenCalled();
        });

        it('should reset password, revoke tokens, deactivate devices, and cancel email change', async () => {
            const expiresAt = new Date(Date.now() + 3600000);
            const token = buildSecurityActionToken({
                purpose: 'password-reset',
                companyId: 'company-1',
                userId: 'user-1',
                subjectId: 'user-1',
                intentId: 'reset-intent-1',
                expiresAt,
            });
            const userWithResetToken = {
                id: 'user-1',
                companyId: 'company-1',
                email: 'test@example.com',
                name: 'Test User',
                isActive: true,
                deletedAt: null,
                passwordResetToken: digestSecurityActionToken(token),
                passwordResetExpires: expiresAt,
                pendingEmail: 'pending@example.com',
                pendingEmailChangeToken: 'email-change-digest',
                pendingEmailChangeExpires: new Date('2099-01-01T00:00:00.000Z'),
                pendingEmailChangeIntentId: 'email-change-intent-1',
            };
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(userWithResetToken)
                .mockResolvedValueOnce(userWithResetToken);
            mockBcrypt.hash.mockResolvedValue('new-hashed-password');

            const req = createMockReq({
                method: 'POST',
                body: { token, newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Password reset successfully');
            // Password updated
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    data: expect.objectContaining({
                        passwordHash: 'new-hashed-password',
                        passwordResetToken: null,
                        passwordResetExpires: null,
                        pendingEmail: null,
                        pendingEmailChangeToken: null,
                        pendingEmailChangeExpires: null,
                        pendingEmailChangeIntentId: null,
                    })})
            );
            expect(mockPrisma.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    companyId: 'company-1',
                    recipientId: 'user-1',
                    eventType: { in: ['SECURITY_EMAIL_CHANGE_NEW', 'SECURITY_EMAIL_CHANGE_OLD'] },
                    invitationId: 'email-change-intent-1',
                }),
                data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
            }));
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
            expect(activityRows()).toEqual([expect.objectContaining({
                userId: 'user-1', userNameSnapshot: 'Test User', companyId: 'company-1',
                eventCode: 'PASSWORD_RESET', category: 'USER_SESSION', entityId: 'user-1', outcome: 'SUCCESS',
            })]);
            expect(JSON.stringify(activityRows())).not.toContain(token);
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

    // ==========================================
    // Additional edge case tests
    // ==========================================
    describe('Edge cases', () => {
        it('login keeps username support on a tenant host', async () => {
            const user = buildMockDbUser();
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });

            const loginHandler = getHandler('post', '/login');

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'myusername', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await loginHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        username_companyId: { username: 'myusername', companyId: 'company-1' },
                    },
                })
            );
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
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

        it('refresh should prefer cookie token over body token', async () => {
            mockAuthService.refreshTokens.mockResolvedValue({
                accessToken: 'new-at',
                refreshToken: 'new-rt'});

            const refreshHandler = getHandler('post', '/refresh');

            const req = createMockReq({
                method: 'POST',
                body: { refreshToken: 'body-token' },
                cookies: { refresh_token: 'cookie-token' }});
            const res = buildRes();

            await refreshHandler(req, res);

            expect(res.statusCode).toBe(200);
            // Cookie token should be used, not body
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
            const verificationToken = 'long-enough-verification-token';
            const unverifiedUser = buildMockDbUser({
                id: 'user-nousername',
                companyId: 'company-1',
                email: 'nousername@example.com',
                username: null,
                name: 'No Username',
                emailVerified: false,
                emailVerificationToken: digestInvitationToken(verificationToken),
                emailVerificationExpires: new Date(Date.now() + 3600000),
                createdAt,
                status: 'PENDING',
                invitedById: 'admin-2',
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
                body: { token: verificationToken }});
            const res = buildRes();

            await verifyHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.setupToken).toBeTruthy();
            // No credential email sent regardless of username being null
        });
        it('keeps the pre-cutover verified-state compatibility marker in a legacy login response', async () => {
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

    describe('Server Switch tenant identity commissioning', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthService.checkAccountLock.mockResolvedValue({ locked: false });
        mockAuthService.recordLoginAttempt.mockResolvedValue(undefined);
        mockAuthService.generateLoginSession.mockResolvedValue(buildMockLoginSession());
        mockBcrypt.compare.mockResolvedValue(true);
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.user.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        vi.mocked(getTenantPrisma).mockImplementation(() => mockPrisma as never);
    });

    it('requires email-only shared-host login and returns workspace selection without issuing a session', async () => {
        mockWorkspaceLoginService.prepare.mockResolvedValue({
            kind: 'selection_required',
            workspaceSelectionToken: 'workspace-selection-token-which-is-long-enough',
            workspaces: [
                { opaqueId: 'opaque-workspace-one', displayName: 'Fleet One', logoUrl: null },
                { opaqueId: 'opaque-workspace-two', displayName: 'Fleet Two', logoUrl: 'https://example.test/logo.png' },
            ],
            expiresInSeconds: 300,
        });
        const req = createMockReq({
            method: 'POST',
            tenantSubdomain: 'app',
            body: {
                identifier: 'test@example.com',
                password: 'password123',
            },
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const res = buildRes();

        await callLogin(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: expect.objectContaining({
            status: 'workspace_selection_required',
            workspaces: expect.arrayContaining([expect.objectContaining({ displayName: 'Fleet One' })]),
        }) });
        expect(mockWorkspaceLoginService.prepare).toHaveBeenCalledWith('test@example.com', 'password123', expect.any(String));
        expect(res.cookie).toHaveBeenCalledWith('workspace_login_nonce', expect.any(String), expect.objectContaining({ httpOnly: true }));
        expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
        expect(mockAuthService.generateWorkspaceSelectionLoginSession).not.toHaveBeenCalled();
    });

    // AUTHN-01: the shared host has no tenant until the password verifies, so
    // failures are counted in a `shared:<email>` namespace with companyId = null.
    describe('shared-host lockout (AUTHN-01)', () => {
        const sharedLoginReq = (identifier = 'duplicate@example.com', ip = '127.0.0.1') => createMockReq({
            method: 'POST',
            tenantSubdomain: 'app',
            body: { identifier, password: 'wrong-password' },
            ip,
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });

        it('records every failed shared-host attempt in the null-company shared namespace', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({ kind: 'invalid' });

            for (let attempt = 0; attempt < 5; attempt += 1) {
                const res = buildRes();
                await callLogin(sharedLoginReq(), res);
                expect(res.statusCode).toBe(401);
                expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
            }

            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledTimes(5);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'shared:duplicate@example.com', '127.0.0.1', false, null, 'vitest/1.0',
            );
            expect(mockAuthService.generateWorkspaceSelectionLoginSession).not.toHaveBeenCalled();
        });

        it('tells a password holder whose company is not active, with nothing else in the body', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({ kind: 'company_inactive' });

            const res = buildRes();
            await callLogin(sharedLoginReq(), res);

            expect(res.statusCode).toBe(401);
            expect(res.body).toEqual({ success: false, error: { code: 'COMPANY_INACTIVE', message: 'Company account is inactive' } });
            // Counted like any failure, on the same shared key; no session, token or cookie.
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledTimes(1);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'shared:duplicate@example.com', '127.0.0.1', false, null, 'vitest/1.0',
            );
            expect(mockAuthService.generateWorkspaceSelectionLoginSession).not.toHaveBeenCalled();
            expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
            expect(res.cookie).not.toHaveBeenCalled();
        });

        it('answers an unknown e-mail or a wrong password exactly as before', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({ kind: 'invalid' });

            const res = buildRes();
            await callLogin(sharedLoginReq('nobody@example.com'), res);

            expect(res.statusCode).toBe(401);
            expect(res.body).toEqual({ success: false, error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' } });
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'shared:nobody@example.com', '127.0.0.1', false, null, 'vitest/1.0',
            );
        });

        it('keeps the lockout answer for a locked key even when the password would reveal an inactive company', async () => {
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000, scope: 'account' });
            mockWorkspaceLoginService.prepare.mockResolvedValue({ kind: 'company_inactive' });

            const res = buildRes();
            await callLogin(sharedLoginReq(), res);

            expect(mockWorkspaceLoginService.prepare).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
            expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
        });

        it('refuses a locked shared identity before any password work, with the same generic 401', async () => {
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000, scope: 'source' });

            const res = buildRes();
            await callLogin(sharedLoginReq(), res);

            expect(mockAuthService.checkAccountLock).toHaveBeenCalledWith('shared:duplicate@example.com', null, '127.0.0.1');
            expect(mockWorkspaceLoginService.prepare).not.toHaveBeenCalled();
            expect(res.statusCode).toBe(401);
            expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
            // Timing parity with an invalid attempt: one dummy-hash compare.
            expect(mockBcrypt.compare).toHaveBeenCalledTimes(1);
        });

        it('locks after five failures from one network using the real lock evaluation order', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({ kind: 'invalid' });
            let failures = 0;
            mockAuthService.recordLoginAttempt.mockImplementation(async (
                _identifier: string, _ip: string, success: boolean, companyId: string | null,
            ) => {
                if (!success && companyId === null) failures += 1;
            });
            mockAuthService.checkAccountLock.mockImplementation(async (_identifier: string, companyId: string | null) => ({
                locked: companyId === null && failures >= 5,
                retryAfterMs: 900000,
            }));

            for (let attempt = 0; attempt < 7; attempt += 1) {
                const res = buildRes();
                await callLogin(sharedLoginReq(), res);
                expect(res.statusCode).toBe(401);
            }

            // Attempts 6 and 7 never reached the password check.
            expect(mockWorkspaceLoginService.prepare).toHaveBeenCalledTimes(5);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledTimes(5);
        });

        it('locks a key that keeps getting the inactive-company answer, then answers generically without prepare()', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({ kind: 'company_inactive' });
            let failures = 0;
            mockAuthService.recordLoginAttempt.mockImplementation(async (
                _identifier: string, _ip: string, success: boolean, companyId: string | null,
            ) => {
                if (!success && companyId === null) failures += 1;
            });
            mockAuthService.checkAccountLock.mockImplementation(async (_identifier: string, companyId: string | null) => ({
                locked: companyId === null && failures >= 5,
                retryAfterMs: 900000,
            }));

            const codes: string[] = [];
            for (let attempt = 0; attempt < 7; attempt += 1) {
                const res = buildRes();
                await callLogin(sharedLoginReq(), res);
                expect(res.statusCode).toBe(401);
                codes.push(res.body.error.code);
            }

            expect(codes).toEqual([
                'COMPANY_INACTIVE', 'COMPANY_INACTIVE', 'COMPANY_INACTIVE', 'COMPANY_INACTIVE', 'COMPANY_INACTIVE',
                'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS',
            ]);
            // Each inactive-company answer counted as a failure on the shared key; the locked ones never compared.
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledTimes(5);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'shared:duplicate@example.com', '127.0.0.1', false, null, 'vitest/1.0',
            );
            expect(mockWorkspaceLoginService.prepare).toHaveBeenCalledTimes(5);
        });

        it('does not record attempts for identifiers that are not a valid email (no attacker-keyed rows)', async () => {
            const res = buildRes();
            await callLogin(sharedLoginReq('not-an-email-just-a-username'), res);

            expect(res.statusCode).toBe(401);
            expect(mockAuthService.checkAccountLock).not.toHaveBeenCalled();
            expect(mockAuthService.recordLoginAttempt).not.toHaveBeenCalled();
            expect(mockWorkspaceLoginService.prepare).not.toHaveBeenCalled();
        });

        it('records a shared success when the password verifies and a workspace must be selected', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({
                kind: 'selection_required',
                workspaceSelectionToken: 'workspace-selection-token-which-is-long-enough',
                workspaces: [{ opaqueId: 'opaque-workspace-one', displayName: 'Fleet One', logoUrl: null }],
                expiresInSeconds: 300,
            });

            const res = buildRes();
            await callLogin(sharedLoginReq(), res);

            expect(res.statusCode).toBe(200);
            expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledWith(
                'shared:duplicate@example.com', '127.0.0.1', true, null, 'vitest/1.0',
            );
        });

        it('records a shared success next to the tenant success on a direct login and never a failure', async () => {
            mockWorkspaceLoginService.prepare.mockResolvedValue({
                kind: 'direct',
                candidate: {
                    userId: 'user-1',
                    companyId: 'company-1',
                    passwordHashDigest: 'digest',
                    email: 'duplicate@example.com',
                },
            });
            mockAuthService.generateWorkspaceSelectionLoginSession.mockResolvedValue(buildMockLoginSession());

            const res = buildRes();
            await callLogin(sharedLoginReq(), res);

            expect(res.statusCode).toBe(200);
            const calls = mockAuthService.recordLoginAttempt.mock.calls;
            expect(calls).toContainEqual(['shared:duplicate@example.com', '127.0.0.1', true, null, 'vitest/1.0']);
            expect(calls.some((call: unknown[]) => call[2] === false)).toBe(false);
        });
    });

    it('keeps wrong-password recording and lockout scoped to the selected tenant host', async () => {
        mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser({
            companyId: 'company-2',
            company: {
                ...buildMockDbUser().company,
                id: 'company-2',
            },
        }));
        mockBcrypt.compare.mockResolvedValue(false);
        let selectedTenantFailures = 0;
        mockAuthService.recordLoginAttempt.mockImplementation(async (
            _identifier: string,
            _ipAddress: string,
            success: boolean,
            companyId: string,
        ) => {
            if (!success && companyId === 'company-2') selectedTenantFailures += 1;
        });
        mockAuthService.checkAccountLock.mockImplementation(async (_identifier: string, companyId: string) => ({
            locked: companyId === 'company-2' && selectedTenantFailures >= 5,
            retryAfterMs: 900000,
        }));

        const responses = [];
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const req = createMockReq({
                method: 'POST',
                tenantId: 'company-2',
                tenantSubdomain: 'fleet-two',
                body: { identifier: 'duplicate@example.com', password: 'wrong-password' },
                ip: '127.0.0.1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
            });
            const res = buildRes();
            responses.push(res);
            await callLogin(req, res);
        }

        expect(responses.slice(0, 5).map((response) => response.statusCode)).toEqual([401, 401, 401, 401, 401]);
        expect(responses[5].statusCode).toBe(429);
        expect(mockAuthService.recordLoginAttempt).toHaveBeenCalledTimes(5);
        expect(mockAuthService.recordLoginAttempt).toHaveBeenNthCalledWith(
            5,
            'duplicate@example.com', '127.0.0.1', false, 'company-2', 'vitest/1.0',
        );
        expect(mockAuthService.recordLoginAttempt.mock.calls.every((call) => call[3] === 'company-2')).toBe(true);
    });

    it('does not issue a direct shared-host session when the selected tenant is locked', async () => {
        mockWorkspaceLoginService.prepare.mockResolvedValue({
            kind: 'direct',
            candidate: { userId: 'user-1', companyId: 'company-1', passwordHashDigest: 'verified-digest', email: 'user@example.com' },
        });
        // Only the tenant-scoped lock is tripped; the shared namespace (companyId null) is clear.
        mockAuthService.checkAccountLock.mockImplementation(async (_id: string, companyId: string | null) => (
            companyId === null ? { locked: false } : { locked: true, retryAfterMs: 900000 }
        ));
        mockAuthService.generateWorkspaceSelectionLoginSession.mockResolvedValue(buildMockLoginSession());
        const req = createMockReq({
            method: 'POST',
            tenantSubdomain: 'app',
            body: { identifier: 'user@example.com', password: 'password123' },
            ip: '127.0.0.1',
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const res = buildRes();

        await callLogin(req, res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
        expect(mockAuthService.checkAccountLock).toHaveBeenCalledWith('user@example.com', 'company-1', expect.any(String));
        expect(mockAuthService.generateWorkspaceSelectionLoginSession).not.toHaveBeenCalled();
    });

    it('fails shared-host username and organization input generically before workspace discovery', async () => {
        const req = createMockReq({
            method: 'POST',
            tenantSubdomain: 'app',
            body: { identifier: 'chief-engineer', password: 'password123', organization: 'fleet-one' },
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const res = buildRes();

        await callLogin(req, res);

        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({
            success: false,
            error: { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' },
        });
        expect(mockWorkspaceLoginService.prepare).not.toHaveBeenCalled();
        expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
    });

    it('completes an exact, one-use workspace selection through the device-bound session path', async () => {
        mockWorkspaceLoginService.consume.mockResolvedValue({
            userId: 'user-2', companyId: 'company-2', passwordHashDigest: 'verified-snapshot-digest', email: 'test@example.com',
        });
        mockAuthService.generateWorkspaceSelectionLoginSession.mockResolvedValue(buildMockLoginSession({
            user: { ...buildMockLoginSession().user, companyId: 'company-2', company: { id: 'company-2', name: 'Fleet Two', terminology: {} } },
        }));
        const req = createMockReq({
            method: 'POST',
            cookies: { workspace_login_nonce: 'browser-nonce' },
            body: {
                workspaceSelectionToken: 'workspace-selection-token-which-is-long-enough',
                workspaceOpaqueId: 'opaque-workspace-two',
            },
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const res = buildRes();

        await getHandler('post', '/select-workspace')(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockWorkspaceLoginService.consume).toHaveBeenCalledWith(
            'workspace-selection-token-which-is-long-enough', 'opaque-workspace-two', 'browser-nonce',
        );
        expect(mockAuthService.generateWorkspaceSelectionLoginSession).toHaveBeenCalledWith(
            'user-2', 'company-2', 'verified-snapshot-digest', expect.anything(),
        );
        expect(mockAuthService.generateLoginSession).not.toHaveBeenCalled();
    });

    it('does not issue a selected workspace session when the candidate tenant is locked', async () => {
        mockWorkspaceLoginService.consume.mockResolvedValue({
            userId: 'user-2', companyId: 'company-2', passwordHashDigest: 'verified-snapshot-digest', email: 'test@example.com',
        });
        mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000 });
        mockAuthService.generateWorkspaceSelectionLoginSession.mockResolvedValue(buildMockLoginSession());
        const req = createMockReq({
            method: 'POST',
            cookies: { workspace_login_nonce: 'browser-nonce' },
            body: {
                workspaceSelectionToken: 'workspace-selection-token-which-is-long-enough',
                workspaceOpaqueId: 'opaque-workspace-two',
            },
            ip: '127.0.0.1',
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const res = buildRes();

        await getHandler('post', '/select-workspace')(req, res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
        expect(mockAuthService.checkAccountLock).toHaveBeenCalledWith('test@example.com', 'company-2', expect.any(String));
        expect(mockAuthService.generateWorkspaceSelectionLoginSession).not.toHaveBeenCalled();
    });

    it('does not let one tenant lock the same identifier in another tenant', async () => {
        mockAuthService.checkAccountLock.mockImplementation(async (_identifier, companyId) => ({
            locked: companyId === 'company-1',
            retryAfterMs: companyId === 'company-1' ? 900000 : undefined,
        }));
        const tenantOneReq = createMockReq({
            method: 'POST',
            tenantId: 'company-1',
            tenantSubdomain: 'fleet-one',
            body: { identifier: 'duplicate@example.com', password: 'password123' },
        });
        const tenantTwoReq = createMockReq({
            method: 'POST',
            tenantId: 'company-2',
            tenantSubdomain: 'fleet-two',
            body: { identifier: 'duplicate@example.com', password: 'password123' },
        });
        const tenantOneRes = buildRes();
        const tenantTwoRes = buildRes();

        await callLogin(tenantOneReq, tenantOneRes);
        await callLogin(tenantTwoReq, tenantTwoRes);

        expect(tenantOneRes.statusCode).toBe(429);
        expect(tenantTwoRes.statusCode).toBe(401);
        expect(mockAuthService.checkAccountLock).toHaveBeenNthCalledWith(
            1,
            'duplicate@example.com',
            'company-1',
            expect.any(String),
        );
        expect(mockAuthService.checkAccountLock).toHaveBeenNthCalledWith(
            2,
            'duplicate@example.com',
            'company-2',
            expect.any(String),
        );
    });

    it('fails a tenant-host organization mismatch generically without crossing tenant boundaries', async () => {
        const req = createMockReq({
            method: 'POST',
            tenantId: 'company-1',
            tenantSubdomain: 'acme',
            body: {
                identifier: 'duplicate@example.com',
                password: 'password123',
                organization: 'other-company',
            },
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const res = buildRes();

        await callLogin(req, res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' });
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('resolves shared-host forgot-password through the selected company only', async () => {
        const tenantDb = {
            ...mockPrisma,
            user: { ...mockPrisma.user, findFirst: vi.fn().mockResolvedValue(null) },
        };
        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'company-2',
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        });
            vi.mocked(getTenantPrisma).mockReturnValue(tenantDb as never);
        const req = createMockReq({
            method: 'POST',
            tenantSubdomain: 'app',
            body: { email: 'duplicate@example.com', organization: ' FLEET-TWO ' },
        });
        const res = buildRes();

        await getHandler('post', '/forgot-password')(req, res);

        expect(res.statusCode).toBe(200);
        expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(expect.objectContaining({
            where: { subdomain: 'fleet-two' },
        }));
        expect(tenantDb.user.findFirst).toHaveBeenCalledWith({
            where: { email: 'duplicate@example.com', companyId: 'company-2' },
        });
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('keeps missing shared-host organization enumeration-safe for at least 800 ms', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-08-05T12:00:00.000Z'));
            const startedAt = Date.now();
            const req = createMockReq({
                method: 'POST',
                tenantSubdomain: 'app',
                body: { email: 'duplicate@example.com' },
            });
            const res = buildRes();

            const pending = getHandler('post', '/forgot-password')(req, res);
            await Promise.resolve();
            await vi.advanceTimersByTimeAsync(799);
            expect(res.body).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            await pending;

            expect(Date.now() - startedAt).toBeGreaterThanOrEqual(800);
            expect(res.body).toEqual(expect.objectContaining({
                success: true,
                message: expect.stringContaining('If an account exists'),
            }));
            expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps a tenant-host organization mismatch generic and side-effect free', async () => {
        const req = createMockReq({
            method: 'POST',
            tenantId: 'company-1',
            tenantSubdomain: 'fleet-one',
            body: { email: 'duplicate@example.com', organization: 'fleet-two' },
        });
        const res = buildRes();

        await getHandler('post', '/forgot-password')(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual(expect.objectContaining({
            success: true,
            message: expect.stringContaining('If an account exists'),
        }));
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(mockPrisma.notificationOutbox.create).not.toHaveBeenCalled();
    });

    it('rejects current-password reuse canonically without revoking sessions', async () => {
        const user = buildMockDbUser();
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockBcrypt.compare.mockResolvedValue(true);
        const req = createMockReq({
            method: 'POST',
            user: createMockUser({ id: user.id, companyId: user.companyId }),
            body: { currentPassword: 'StrongPassword1', newPassword: 'StrongPassword1' },
        });
        const res = buildRes();

        await getHandler('post', '/change-password')(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error).toEqual({
            code: 'PASSWORD_REUSE_NOT_ALLOWED',
            message: 'New password must be different from the current password',
        });
        expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: '73-byte ASCII passwords',
            prefix: `Aa1${'x'.repeat(69)}`,
        },
        {
            name: 'multi-byte UTF-8 passwords crossing the bcrypt boundary',
            prefix: `Aa1${'x'.repeat(65)}🚀`,
        },
    ])('rejects overlong $name before bcrypt truncation', async ({ prefix }) => {
        const currentPassword = 'StrongPassword1';
        const newPassword = `${prefix}B`;
        expect(currentPassword).not.toBe(newPassword);
        expect(Buffer.byteLength(prefix, 'utf8')).toBe(72);
        const user = buildMockDbUser();
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockBcrypt.compare.mockResolvedValue(true);
        const req = createMockReq({
            method: 'POST',
            user: createMockUser({ id: user.id, companyId: user.companyId }),
            body: { currentPassword, newPassword },
        });
        const res = buildRes();

        await getHandler('post', '/change-password')(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_PASSWORD_POLICY');
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(mockBcrypt.compare).not.toHaveBeenCalled();
        expect(mockBcrypt.hash).not.toHaveBeenCalled();
        expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
        expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
    });

    it('rejects an overlong current password before comparing the stored credential', async () => {
        const req = createMockReq({
            method: 'POST',
            user: createMockUser({ id: 'user-1', companyId: 'company-1' }),
            body: {
                currentPassword: `Aa1${'x'.repeat(70)}`,
                newPassword: 'DifferentPassword2',
            },
        });
        const res = buildRes();

        await getHandler('post', '/change-password')(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_PASSWORD_POLICY');
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(mockBcrypt.compare).not.toHaveBeenCalled();
    });

    // REV-S-01: re-authentication (change-password / change-email) has its own
    // lockout namespace keyed by the authenticated user id, so anonymous login
    // failures cannot block a logged-in user and re-auth failures cannot lock login.
    describe('re-authentication lockout namespace (REV-S-01)', () => {
        const THRESHOLD = 5;
        let failures: Map<string, number>;
        const storeKey = (identifier: string, companyId: string | null) => `${identifier.trim().toLowerCase()}|${companyId}`;
        const failuresFor = (identifier: string, companyId: string | null) => failures.get(storeKey(identifier, companyId)) ?? 0;

        beforeEach(() => {
            failures = new Map();
            mockAuthService.recordLoginAttempt.mockImplementation(async (
                identifier: string, _ip: string, success: boolean, companyId: string | null,
            ) => {
                if (success) return;
                failures.set(storeKey(identifier, companyId), failuresFor(identifier, companyId) + 1);
            });
            mockAuthService.checkAccountLock.mockImplementation(async (identifier: string, companyId: string | null) => (
                failuresFor(identifier, companyId) >= THRESHOLD
                    ? { locked: true, retryAfterMs: 900000, scope: 'source' }
                    : { locked: false }
            ));
            mockPrisma.user.findFirst.mockResolvedValue(buildMockDbUser());
        });

        const changePasswordReq = (currentPassword: string) => createMockReq({
            method: 'POST',
            body: { currentPassword, newPassword: 'NewPass123' },
            user: createMockUser(),
        });
        const loginReq = (identifier: string, ip = '127.0.0.1') => createMockReq({
            method: 'POST',
            tenantId: 'company-1',
            tenantSubdomain: 'fleet-one',
            body: { identifier, password: 'wrong-password' },
            ip,
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });

        it('lets the authenticated user change the password while the login keys are locked', async () => {
            // Anonymous attacker trips both login namespaces for the victim's e-mail.
            failures.set(storeKey('test@example.com', 'company-1'), THRESHOLD);
            failures.set(storeKey('shared:test@example.com', null), THRESHOLD);
            mockBcrypt.compare
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(false);
            mockBcrypt.hash.mockResolvedValue('new-hashed-password');
            const res = buildRes();

            await getHandler('post', '/change-password')(changePasswordReq('oldpass123'), res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
        });

        it('lets the authenticated user start an e-mail change while the login keys are locked', async () => {
            failures.set(storeKey('test@example.com', 'company-1'), THRESHOLD);
            failures.set(storeKey('shared:test@example.com', null), THRESHOLD);
            mockPrisma.user.findFirst
                .mockResolvedValueOnce(buildMockDbUser())
                .mockResolvedValueOnce(null);
            mockBcrypt.compare.mockResolvedValue(true);
            const res = buildRes();

            await getHandler('post', '/change-email')(createMockReq({
                method: 'POST',
                user: createMockUser(),
                body: { currentPassword: 'StrongPassword1', newEmail: 'new@example.com' },
            }), res);

            expect(res.statusCode).toBe(202);
        });

        it('throttles repeated wrong current passwords after the threshold with the unchanged error shape', async () => {
            mockBcrypt.compare.mockResolvedValue(false);
            const responses = [];
            for (let attempt = 0; attempt < THRESHOLD + 1; attempt += 1) {
                const res = buildRes();
                responses.push(res);
                await getHandler('post', '/change-password')(changePasswordReq('wrongpass123'), res);
            }

            expect(responses.slice(0, THRESHOLD).map((r) => r.statusCode)).toEqual(Array(THRESHOLD).fill(401));
            expect(responses[0].body.error).toEqual({
                code: 'CURRENT_PASSWORD_INVALID',
                message: 'Current password is incorrect',
            });
            expect(responses[THRESHOLD].statusCode).toBe(429);
            expect(responses[THRESHOLD].body.error).toEqual({
                code: 'ACCOUNT_LOCKED',
                message: 'Too many failed password attempts. Try again later.',
            });
            expect(failuresFor('reauth:user-1', 'company-1')).toBe(THRESHOLD);
        });

        it('does not let re-authentication failures lock the login of the same account', async () => {
            mockBcrypt.compare.mockResolvedValue(false);
            for (let attempt = 0; attempt < THRESHOLD; attempt += 1) {
                await getHandler('post', '/change-password')(changePasswordReq('wrongpass123'), buildRes());
            }
            expect(failuresFor('test@example.com', 'company-1')).toBe(0);
            expect(failuresFor('shared:test@example.com', null)).toBe(0);

            const res = buildRes();
            await getHandler('post', '/login')(loginReq('test@example.com'), res);

            expect(res.statusCode).toBe(401); // wrong credentials, not the 429 lock
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
        });

        it('keeps the re-authentication key unwritable through the login endpoint', async () => {
            const res = buildRes();
            await getHandler('post', '/login')(loginReq('reauth:user-1'), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
            expect(failuresFor('reauth:user-1', 'company-1')).toBe(0);
            expect(mockAuthService.recordLoginAttempt).not.toHaveBeenCalled();
        });
    });

    // REV-S-02: every failed shared-host login response is delayed to one fixed
    // floor from request start, so response time reveals neither "locked" nor the
    // number of workspaces behind the e-mail (one bcrypt compare each).
    describe('shared-host failure timing floor (REV-S-02)', () => {
        const FLOOR_MS = 2200;
        const COMPARE_MS = 220; // measured bcrypt cost-12 compare on the main thread
        const sharedReq = () => createMockReq({
            method: 'POST',
            tenantSubdomain: 'app',
            body: { identifier: 'multi@example.com', password: 'wrong-password' },
            ip: '127.0.0.1',
            headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' },
        });
        const prepareAfterCompares = (compares: number, result: unknown) => {
            mockWorkspaceLoginService.prepare.mockImplementation(async () => {
                await new Promise((resolve) => setTimeout(resolve, compares * COMPARE_MS));
                return result;
            });
        };
        /** Virtual ms until the handler resolves (10 ms granularity, capped at 10 s). */
        async function resolveTimeMs(): Promise<{ at: number; res: ReturnType<typeof buildRes> }> {
            const res = buildRes();
            let done = false;
            const pending = Promise.resolve(getHandler('post', '/login')(sharedReq(), res)).then(() => { done = true; });
            let at = 0;
            while (!done && at < 10_000) {
                await vi.advanceTimersByTimeAsync(10);
                at += 10;
            }
            await pending;
            return { at, res };
        }

        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => { vi.useRealTimers(); });

        it.each([0, 1, 4, 8])('delays an invalid-credentials failure with %i candidate compares to the fixed floor', async (compares) => {
            prepareAfterCompares(compares, { kind: 'invalid' });
            const { at, res } = await resolveTimeMs();

            expect(res.statusCode).toBe(401);
            expect(at).toBe(FLOOR_MS);
        });

        it.each([1, 8])('delays a company-inactive answer with %i candidate compares to the same floor', async (compares) => {
            prepareAfterCompares(compares, { kind: 'company_inactive' });
            const { at, res } = await resolveTimeMs();

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('COMPANY_INACTIVE');
            expect(at).toBe(FLOOR_MS);
        });

        it('delays a locked identity to the same floor', async () => {
            mockAuthService.checkAccountLock.mockResolvedValue({ locked: true, retryAfterMs: 900000, scope: 'account' });
            const { at, res } = await resolveTimeMs();

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
            expect(at).toBe(FLOOR_MS);
        });

        it('does not pad a successful shared-host login step', async () => {
            prepareAfterCompares(1, {
                kind: 'selection_required',
                workspaceSelectionToken: 'token',
                workspaces: [],
                expiresInSeconds: 300,
            });
            const { at, res } = await resolveTimeMs();

            expect(res.body.success).toBe(true);
            expect(at).toBe(COMPARE_MS);
        });
    });
});
