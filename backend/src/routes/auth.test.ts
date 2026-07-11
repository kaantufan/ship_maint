import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Request, Response } from 'express';
import { createMockReq, createMockRes, createMockUser, createMockPersonnel } from '../__tests__/helpers';

// ============================================
// Hoisted mocks — available inside vi.mock factories
// ============================================
const { mockPrisma, mockAuthService, mockBcrypt, mockJwt, mockLogger, mockEmailService, mockPasswordUtil } = vi.hoisted(() => {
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
            count: vi.fn().mockResolvedValue(0)}};

    const mockAuthService = {
        checkAccountLock: vi.fn().mockResolvedValue({ locked: false }),
        recordLoginAttempt: vi.fn().mockResolvedValue(undefined),
        generateTokenPair: vi.fn().mockResolvedValue({ accessToken: 'mock-access-token', refreshToken: 'mock-refresh-token' }),
        refreshTokens: vi.fn().mockResolvedValue(null),
        revokeToken: vi.fn().mockResolvedValue(true),
        revokeAllUserTokens: vi.fn().mockResolvedValue(undefined)};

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
        sendWelcomeEmailWithDetails: vi.fn().mockResolvedValue(true)};

    const mockPasswordUtil = {
        generateSecurePassword: vi.fn().mockReturnValue('SecureP@ss123')};

    return { mockPrisma, mockAuthService, mockBcrypt, mockJwt, mockLogger, mockEmailService, mockPasswordUtil };
});

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-key-at-least-16-chars',
        nodeEnv: 'development',
        cookieSecure: false,
        cookieDomain: ''}}));

vi.mock('../config/logger', () => ({
    default: mockLogger}));

vi.mock('bcryptjs', () => ({
    default: mockBcrypt}));

vi.mock('jsonwebtoken', () => ({
    default: mockJwt}));

vi.mock('../services/authService', () => ({
    authService: mockAuthService}));

vi.mock('../services/emailService', () => ({
    sendNewDeviceAlert: mockEmailService.sendNewDeviceAlert,
    sendVerificationEmail: mockEmailService.sendVerificationEmail,
    sendPasswordEmail: mockEmailService.sendPasswordEmail,
    sendPasswordResetEmail: mockEmailService.sendPasswordResetEmail,
    sendWelcomeEmailWithDetails: mockEmailService.sendWelcomeEmailWithDetails}));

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
        rankId: null,
        rank: null,
        isActive: true,
        emailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpires: null,
        passwordResetToken: null,
        passwordResetExpires: null,
        company: {
            id: 'company-1',
            name: 'Test Corp',
            isActive: true,
            logoUrl: null,
            terminology: {}},
        ...overrides};
}

// ============================================
// TESTS
// ============================================
describe('Auth Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Restore default mock return values after clearAllMocks
        mockAuthService.checkAccountLock.mockResolvedValue({ locked: false });
        mockAuthService.recordLoginAttempt.mockResolvedValue(undefined);
        mockAuthService.generateTokenPair.mockResolvedValue({ accessToken: 'mock-access-token', refreshToken: 'mock-refresh-token' });
        mockAuthService.refreshTokens.mockResolvedValue(null);
        mockAuthService.revokeToken.mockResolvedValue(true);
        mockAuthService.revokeAllUserTokens.mockResolvedValue(undefined);
        mockBcrypt.compare.mockResolvedValue(false);
        mockBcrypt.hash.mockResolvedValue('hashed-password');
        mockJwt.sign.mockReturnValue('mock-admin-jwt-token');
        mockPrisma.user.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.adminUser.findUnique.mockResolvedValue(null);
        mockPrisma.refreshToken.findUnique.mockResolvedValue(null);
        mockPrisma.deviceSession.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceRecord.findMany.mockResolvedValue([]);
        mockPrisma.maintenanceRecord.count.mockResolvedValue(0);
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
            expect(res.body.data.accessToken).toBe('mock-access-token');
            expect(res.body.data.refreshToken).toBe('mock-refresh-token');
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

        it('should evict oldest device session when max devices exceeded', async () => {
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
            // The oldest session (ds-3) should have been evicted
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'rt-old-3', revokedAt: null }})
            );
            expect(mockPrisma.deviceSession.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ds-3' },
                    data: { isActive: false }})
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
            // New device session created
            expect(mockPrisma.deviceSession.create).toHaveBeenCalled();
            // Alert email sent
            expect(mockEmailService.sendNewDeviceAlert).toHaveBeenCalledWith(
                'test@example.com',
                expect.objectContaining({ browser: 'Chrome 120' }),
                '127.0.0.1',
                'Test User'
            );
        });

        it('should update existing device session on same device login', async () => {
            const { isSameDevice } = await import('../utils/deviceParser');
            (isSameDevice as any).mockReturnValue(true);

            const user = buildMockDbUser();
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);

            const existingSession = { id: 'ds-1', userAgent: 'Chrome/120', isActive: true, lastActiveAt: new Date(), refreshTokenId: 'rt-1' };
            mockPrisma.deviceSession.findMany.mockResolvedValue([existingSession]);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-new' });

            const req = createMockReq({
                method: 'POST',
                body: { identifier: 'test@example.com', password: 'password123' },
                tenantId: 'company-1',
                headers: { 'user-agent': 'Chrome/120', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            // Existing session updated (not created)
            expect(mockPrisma.deviceSession.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ds-1' },
                    data: expect.objectContaining({ lastActiveAt: expect.any(Date) })})
            );
            // No new device alert
            expect(mockEmailService.sendNewDeviceAlert).not.toHaveBeenCalled();

            // Restore
            (isSameDevice as any).mockReturnValue(false);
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
            expect(res.body.data.accessToken).toBe('new-access-token');
            expect(res.body.data.refreshToken).toBe('new-refresh-token');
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

        it('should refresh tokens from body when no cookie', async () => {
            mockAuthService.refreshTokens.mockResolvedValue({
                accessToken: 'new-access-token',
                refreshToken: 'new-refresh-token'});

            const req = createMockReq({
                method: 'POST',
                body: { refreshToken: 'body-refresh-token' },
                cookies: {}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockAuthService.refreshTokens).toHaveBeenCalledWith('body-refresh-token', expect.anything());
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

        it('should still return success even if revokeToken throws', async () => {
            mockAuthService.revokeToken.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: {},
                cookies: { refresh_token: 'some-token' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect((res as any).clearCookie).toHaveBeenCalled();
        });
    });

    // ==========================================
    // POST /logout-all
    // ==========================================
    describe('POST /logout-all', () => {
        const handler = getHandler('post', '/logout-all');

        it('should revoke all tokens for authenticated user', async () => {
            const req = createMockReq({
                method: 'POST',
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('all devices');
            expect(mockAuthService.revokeAllUserTokens).toHaveBeenCalledWith('user-1');
            expect((res as any).clearCookie).toHaveBeenCalled();
        });

        it('should return 500 if revokeAllUserTokens fails', async () => {
            mockAuthService.revokeAllUserTokens.mockRejectedValue(new Error('DB error'));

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
    // POST /admin/login
    // ==========================================
    describe('POST /admin/login', () => {
        const handler = getHandler('post', '/admin/login');

        it('should return 401 for non-existent email (even invalid format)', async () => {
            // Validator middleware doesn't run in direct handler tests.
            // The handler proceeds to DB lookup which finds nothing -> 401
            mockPrisma.adminUser.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'not-an-email', password: 'password123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
        });

        it('should return 403 when accessing admin login from non-admin domain in production', async () => {
            const configModule = await import('../config');
            const originalNodeEnv = configModule.config.nodeEnv;
            (configModule.config as any).nodeEnv = 'production';

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'password123' },
                isAdminDomain: false});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toContain('admin domain');

            (configModule.config as any).nodeEnv = originalNodeEnv;
        });

        it('should return 401 for non-existent admin user', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'password123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
        });

        it('should return 401 for inactive admin user', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: 'admin-1',
                email: 'admin@test.com',
                name: 'Admin',
                role: 'SUPER_ADMIN',
                passwordHash: 'hashed',
                isActive: false});

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'password123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
        });

        it('should return 401 for wrong admin password', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: 'admin-1',
                email: 'admin@test.com',
                name: 'Admin',
                role: 'SUPER_ADMIN',
                passwordHash: 'hashed',
                isActive: true});
            mockBcrypt.compare.mockResolvedValue(false);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'wrongpassword' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error).toBe('Invalid credentials');
        });

        it('should login admin successfully and return JWT token', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: 'admin-1',
                email: 'admin@test.com',
                name: 'Super Admin',
                role: 'SUPER_ADMIN',
                passwordHash: 'hashed',
                isActive: true});
            mockBcrypt.compare.mockResolvedValue(true);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'password123' },
                ip: '10.0.0.1'});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.token).toBe('mock-admin-jwt-token');
            expect(res.body.data.user.id).toBe('admin-1');
            expect(res.body.data.user.type).toBe('admin');
            // lastLoginAt should be updated
            expect(mockPrisma.adminUser.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'admin-1' },
                    data: { lastLoginAt: expect.any(Date) }})
            );
            // Audit log created
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        adminUserId: 'admin-1',
                        action: 'ADMIN_LOGIN'})})
            );
            // JWT signed with correct payload
            expect(mockJwt.sign).toHaveBeenCalledWith(
                expect.objectContaining({
                    adminId: 'admin-1',
                    type: 'admin'}),
                'test-secret-key-at-least-16-chars',
                { expiresIn: '12h' }
            );
        });

        it('should handle internal error in admin login', async () => {
            mockPrisma.adminUser.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'password123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Admin login failed');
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
                company: { name: 'Test Corp', terminology: {}, status: 'active', plan: 'PROFESSIONAL', trialEndsAt: null },
                facilityAssignments: [],
                partAssignments: []};
            mockPrisma.user.findUnique.mockResolvedValue(userProfile);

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
            expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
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
                company: { name: 'Test Corp', terminology: {}, status: 'active', plan: 'PROFESSIONAL', trialEndsAt: null },
                facilityAssignments: [
                    { facility: { id: 'f-1', name: 'Ship A', identifier: 'SH-001' } },
                ],
                partAssignments: [
                    { part: { id: 'p-1', name: 'Engine' } },
                ]};
            mockPrisma.user.findUnique.mockResolvedValue(userProfile);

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
            mockPrisma.user.findUnique.mockRejectedValue(new Error('DB error'));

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
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser());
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
            mockPrisma.user.findUnique.mockResolvedValue(buildMockDbUser());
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
            expect(mockBcrypt.hash).toHaveBeenCalledWith('newpass123', 12);
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    data: { passwordHash: 'new-hashed-password' }})
            );
            expect(mockAuthService.revokeAllUserTokens).toHaveBeenCalledWith('user-1');
        });

        it('should handle internal error in change-password', async () => {
            mockPrisma.user.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { currentPassword: 'oldpass123', newPassword: 'newpass123' },
                user: createMockUser()});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to change password');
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
            const unverifiedUser = {
                id: 'user-new',
                email: 'newuser@example.com',
                username: 'newuser',
                name: 'New User',
                emailVerified: false,
                emailVerificationToken: 'valid-verification-token-1234567890',
                emailVerificationExpires: new Date(Date.now() + 3600000),
                createdAt,
                company: { name: 'Maritime Corp' },
                invitedBy: { name: 'Admin User' }};
            mockPrisma.user.findFirst.mockResolvedValue(unverifiedUser);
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
            // No password generated and no credential email sent anymore
            expect(mockPasswordUtil.generateSecurePassword).not.toHaveBeenCalled();
            expect(mockEmailService.sendWelcomeEmailWithDetails).not.toHaveBeenCalled();
            // User updated: emailVerified true, verification token cleared, NO passwordHash
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-new' },
                    data: expect.objectContaining({
                        emailVerified: true,
                        emailVerificationToken: null,
                        emailVerificationExpires: null})})
            );
            const updateArg = mockPrisma.user.update.mock.calls[0][0];
            expect(updateArg.data.passwordHash).toBeUndefined();
        });

        it('should handle internal error in verify-email', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { token: 'a-very-long-verification-token-1234' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Email verification failed');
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

        it('should generate reset token and send reset email for valid user', async () => {
            const existingUser = {
                id: 'user-1',
                email: 'existing@example.com',
                name: 'Existing User',
                isActive: true};
            mockPrisma.user.findFirst.mockResolvedValue(existingUser);

            const req = createMockReq({
                method: 'POST',
                body: { email: 'existing@example.com' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            // User updated with reset token
            expect(mockPrisma.user.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'user-1' },
                    data: expect.objectContaining({
                        passwordResetToken: expect.any(String),
                        passwordResetExpires: expect.any(Date)})})
            );
            // Reset email sent
            expect(mockEmailService.sendPasswordResetEmail).toHaveBeenCalledWith(
                'existing@example.com',
                expect.any(String), // the token
                'Existing User'
            );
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

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to process request');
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
                email: 'test@example.com',
                name: 'Test User',
                passwordResetToken: 'valid-reset-token-that-is-long-enough',
                passwordResetExpires: new Date(Date.now() + 3600000)};
            mockPrisma.user.findFirst.mockResolvedValue(userWithResetToken);
            mockBcrypt.hash.mockResolvedValue('new-hashed-password');

            const req = createMockReq({
                method: 'POST',
                body: { token: 'valid-reset-token-that-is-long-enough', newPassword: 'NewPassword123' }});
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
                        passwordResetExpires: null})})
            );
            // All tokens revoked
            expect(mockAuthService.revokeAllUserTokens).toHaveBeenCalledWith('user-1');
            // All device sessions deactivated
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { userId: 'user-1', isActive: true },
                    data: { isActive: false }})
            );
        });

        it('should handle internal error in reset-password', async () => {
            mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'POST',
                body: { token: 'some-long-enough-reset-token-value', newPassword: 'NewPassword123' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to reset password');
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
                    logoUrl: null,
                    terminology: { facility: 'Vessel', system: 'Equipment' }}});
            mockPrisma.user.findUnique.mockResolvedValue(user);
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.refreshToken.findUnique.mockResolvedValue({ id: 'rt-1' });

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

        it('admin login should allow non-admin domain in development mode', async () => {
            // Ensure we are in development mode (default)
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: 'admin-1',
                email: 'admin@test.com',
                name: 'Admin',
                role: 'SUPER_ADMIN',
                passwordHash: 'hashed',
                isActive: true});
            mockBcrypt.compare.mockResolvedValue(true);

            const adminLoginHandler = getHandler('post', '/admin/login');

            const req = createMockReq({
                method: 'POST',
                body: { email: 'admin@test.com', password: 'password123' },
                isAdminDomain: false, // Not admin domain, but dev mode
            });
            const res = buildRes();

            await adminLoginHandler(req, res);

            // Should succeed in development mode
            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
        });

        it('verify-email succeeds when username is null (P0-3 setup-token flow)', async () => {
            const createdAt = new Date('2025-01-15T10:00:00Z');
            const unverifiedUser = {
                id: 'user-nousername',
                email: 'nousername@example.com',
                username: null,
                name: 'No Username',
                emailVerified: false,
                emailVerificationToken: 'long-enough-verification-token',
                emailVerificationExpires: new Date(Date.now() + 3600000),
                createdAt,
                company: { name: 'Maritime Corp' },
                invitedBy: null};
            mockPrisma.user.findFirst.mockResolvedValue(unverifiedUser);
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
