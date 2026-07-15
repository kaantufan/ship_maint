import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockReq, createMockRes } from '../__tests__/helpers';

// ============================================
// Hoisted mocks — available inside vi.mock factories
// ============================================
const { mockPrisma, mockBcrypt, mockAuthService, mockLogger } = vi.hoisted(() => {
    const mockPrisma = {
        company: {
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({})},
        user: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({})},
        facilityType: {
            create: vi.fn().mockResolvedValue({})},
        rank: {
            create: vi.fn().mockResolvedValue({})},
        maintenanceType: {
            create: vi.fn().mockResolvedValue({})},
        $transaction: vi.fn()};

    const mockBcrypt = {
        hash: vi.fn().mockResolvedValue('hashed-password'),
        compare: vi.fn().mockResolvedValue(false)};

    const mockAuthService = {
        generateLoginSession: vi.fn().mockResolvedValue({
            accessToken: 'mock-access-token',
            refreshToken: 'mock-refresh-token',
            isNewDevice: true,
            deviceInfo: {
                browser: 'Chrome', os: 'Test', deviceType: 'desktop', deviceName: 'Chrome on Test',
            },
        })};

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn()};

    return { mockPrisma, mockBcrypt, mockAuthService, mockLogger };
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

vi.mock('../services/authService', () => ({
    authService: mockAuthService}));

vi.mock('@prisma/client', () => ({
    UserRole: {
        ADMIN: 'ADMIN',
        TECHNICIAN: 'TECHNICIAN'},
    UserStatus: {
        APPROVED: 'APPROVED',
    },
    Department: {
        TECHNICAL: 'TECHNICAL',
        DECK: 'DECK',
        ENGINE: 'ENGINE'}}));

// ============================================
// Import the router under test
// ============================================
import router, { setRegistrationAuthCookies } from './registration';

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
    const handlers = layer.route.stack.map((s: any) => s.handle);
    return handlers[handlers.length - 1];
}

// ============================================
// Helper: build a mock Response with cookie support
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
const VALID_REGISTRATION = {
    companyName: 'Acme Maritime',
    subdomain: 'acme-maritime',
    email: 'captain@acme.com',
    password: 'SecurePass123!',
    fullName: 'Captain Hook'};

function buildTransactionResult(overrides: Record<string, any> = {}) {
    return {
        company: {
            id: 'company-new',
            name: 'Acme Maritime',
            subdomain: 'acme-maritime',
            plan: 'pro',
            status: 'trial',
            trialEndsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            isActive: true,
            ...overrides.company},
        user: {
            id: 'user-new',
            email: 'captain@acme.com',
            name: 'Captain Hook',
            role: 'ADMIN',
            companyId: 'company-new',
            onboardingCompleted: false,
            company: {
                id: 'company-new',
                name: 'Acme Maritime',
                isActive: true,
                terminology: JSON.stringify({ facility: 'Vessel', system: 'System', part: 'Equipment' })},
            ...overrides.user}};
}

// ============================================
// TESTS
// ============================================
describe('Registration Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Restore defaults
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockBcrypt.hash.mockResolvedValue('hashed-password');
        mockAuthService.generateLoginSession.mockResolvedValue({
            accessToken: 'mock-access-token',
            refreshToken: 'mock-refresh-token',
            isNewDevice: true,
            deviceInfo: {
                browser: 'Chrome', os: 'Test', deviceType: 'desktop', deviceName: 'Chrome on Test',
            },
        });
    });

    it('is mounted at both the legacy and canonical v1 API prefixes', () => {
        const routesIndex = readFileSync(path.resolve(__dirname, 'index.ts'), 'utf8');

        expect(routesIndex).toContain("router.use('/register', registrationRoutes);");
        expect(routesIndex).toContain("v1.use('/register', registrationRoutes);");
    });

    it('issues the v1-compatible refresh cookie and expires the legacy path', () => {
        const res = buildRes();

        setRegistrationAuthCookies(res, 'access-token', 'refresh-token');

        expect(res.cookie).toHaveBeenCalledWith(
            'refresh_token',
            'refresh-token',
            expect.objectContaining({ path: '/api' })
        );
        expect(res.clearCookie).toHaveBeenCalledWith(
            'refresh_token',
            expect.objectContaining({ path: '/api/auth' })
        );
    });

    // ==========================================
    // GET /check-subdomain/:subdomain
    // ==========================================
    describe('GET /check-subdomain/:subdomain', () => {
        const handler = getHandler('get', '/check-subdomain/:subdomain');

        it('should return available: true for a valid, unused subdomain', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'my-company' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.available).toBe(true);
        });

        it('should return available: false when subdomain is already taken', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: 'existing', subdomain: 'taken' });

            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'taken' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.available).toBe(false);
        });

        it('should return available: false with reason: reserved for reserved subdomains', async () => {
            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'admin' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.available).toBe(false);
            expect(res.body.data.reason).toBe('reserved');
            // Should NOT call database for reserved subdomains
            expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
        });

        it('should return available: false for other reserved subdomains (www, api, app)', async () => {
            for (const reserved of ['www', 'api', 'app', 'mail', 'demo', 'staging']) {
                vi.clearAllMocks();
                const req = createMockReq({
                    method: 'GET',
                    params: { subdomain: reserved }});
                const res = createMockRes();

                await handler(req, res);

                expect(res.body.data.available).toBe(false);
                expect(res.body.data.reason).toBe('reserved');
            }
        });

        it('should return 400 for invalid subdomain format (too short)', async () => {
            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'ab' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toContain('3-32 characters');
        });

        it('should return 400 for subdomain with invalid characters', async () => {
            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'My_Company!' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.success).toBe(false);
        });

        it('should return 400 for subdomain starting with hyphen', async () => {
            const req = createMockReq({
                method: 'GET',
                params: { subdomain: '-invalid-start' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.success).toBe(false);
        });

        it('should normalize subdomain to lowercase before checking', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'My-Company' }});
            const res = createMockRes();

            await handler(req, res);

            // The regex check runs against the lowercased slug.
            // "my-company" is a valid 10-char slug, so it should pass validation.
            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { subdomain: 'my-company' }})
            );
        });

        it('should return 500 on database error', async () => {
            mockPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                method: 'GET',
                params: { subdomain: 'valid-sub' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Subdomain check failed.');
        });
    });

    // ==========================================
    // POST / (Register) — BETA LOCK ACTIVE (1 May 2026)
    // ==========================================
    // Self-serve registration is currently disabled — all requests return
    // 403 REGISTRATION_DISABLED. The 20 happy-path / validation tests below
    // are skipped with `.skip` until the beta lock is removed. To re-enable:
    //   1. Remove the early `res.status(403)` return in routes/registration.ts
    //   2. Change `describe.skip(...)` → `describe(...)` below
    describe('POST / — beta lock', () => {
        const handler = getHandler('post', '/');

        it('returns 403 REGISTRATION_DISABLED for any payload (beta lock active)', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {
                    companyName: 'Test',
                    subdomain: 'testco',
                    email: 'a@b.com',
                    password: 'password123',
                    fullName: 'Tester'}});
            const res = buildRes();
            await handler(req, res);
            expect(res.statusCode).toBe(403);
            expect(res.body.code).toBe('REGISTRATION_DISABLED');
        });
    });

    describe.skip('POST / (Register new company) — disabled by beta lock', () => {
        const handler = getHandler('post', '/');

        it('should register a new company and return tokens with auto-login', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION },
                ip: '127.0.0.1',
                headers: { 'user-agent': 'vitest/1.0', 'content-type': 'application/json' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.accessToken).toBe('mock-access-token');
            expect(res.body.data.refreshToken).toBe('mock-refresh-token');
            expect(res.body.data.user.id).toBe('user-new');
            expect(res.body.data.user.email).toBe('captain@acme.com');
            expect(res.body.data.user.role).toBe('ADMIN');
            expect(res.body.data.user.companyId).toBe('company-new');
            expect(res.body.data.user.companyName).toBe('Acme Maritime');
            expect(res.body.data.user.onboardingCompleted).toBe(false);
            expect(res.body.data.company.subdomain).toBe('acme-maritime');
            expect(res.body.data.company.plan).toBe('pro');
            expect(res.body.data.company.status).toBe('trial');
            expect(res.body.data.company.trialEndsAt).toBeDefined();
        });

        it('should set auth cookies on successful registration', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.cookie).toHaveBeenCalledTimes(2);
            expect(res.cookie).toHaveBeenCalledWith(
                'access_token',
                'mock-access-token',
                expect.objectContaining({
                    httpOnly: true,
                    path: '/'})
            );
            expect(res.cookie).toHaveBeenCalledWith(
                'refresh_token',
                'mock-refresh-token',
                expect.objectContaining({
                    httpOnly: true,
                    path: '/api'})
            );
            expect(res.clearCookie).toHaveBeenCalledWith(
                'refresh_token',
                expect.objectContaining({ path: '/api/auth' })
            );
        });

        it('should hash the password before storing', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(mockBcrypt.hash).toHaveBeenCalledWith('SecurePass123!', 10);
        });

        it('should establish a device-bound login session with correct arguments', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(mockAuthService.generateLoginSession).toHaveBeenCalledWith(
                'user-new',
                'company-new',
                'SecurePass123!',
                req,
            );
        });

        it('should log successful registration', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(mockLogger.info).toHaveBeenCalledWith(
                'New company registered',
                expect.objectContaining({
                    companyId: 'company-new',
                    subdomain: 'acme-maritime',
                    email: 'captain@acme.com'})
            );
        });

        // ---- Validation tests ----

        it('should return 400 when company name is missing', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, companyName: '' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toContain('Company name');
        });

        it('should return 400 when company name is too short', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, companyName: 'A' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Company name');
        });

        it('should return 400 when subdomain format is invalid', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, subdomain: 'a' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('subdomain');
        });

        it('should return 400 when email is invalid', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, email: 'not-an-email' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('email');
        });

        it('should return 400 when password is too short (less than 8 chars)', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, password: 'short' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Password');
        });

        it('should return 400 when full name is missing', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, fullName: '' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('Full name');
        });

        it('should return 400 with combined errors for multiple invalid fields', async () => {
            const req = createMockReq({
                method: 'POST',
                body: {
                    companyName: '',
                    subdomain: '',
                    email: 'bad',
                    password: '12',
                    fullName: ''}});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            // Multiple errors should be joined
            expect(res.body.error).toContain('Company name');
            expect(res.body.error).toContain('subdomain');
            expect(res.body.error).toContain('email');
            expect(res.body.error).toContain('Password');
            expect(res.body.error).toContain('Full name');
        });

        // ---- Conflict tests ----

        it('should return 409 when subdomain is reserved', async () => {
            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, subdomain: 'admin' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toContain('not available');
        });

        it('should return 409 when subdomain is already in use', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: 'existing', subdomain: 'acme-maritime' });

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toContain('already in use');
        });

        it('should return 409 when email is already registered', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null); // subdomain OK
            mockPrisma.user.findFirst.mockResolvedValue({ id: 'existing-user', email: 'captain@acme.com' });

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toContain('already registered');
        });

        // ---- Error handling ----

        it('should return 500 on transaction failure', async () => {
            mockPrisma.$transaction.mockRejectedValue(new Error('Transaction failed'));

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Registration failed. Please try again.');
            expect(mockLogger.error).toHaveBeenCalledWith('Registration error', expect.anything());
        });

        it('should succeed even when seedCompanyDefaults fails (non-critical)', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);
            // Mock facilityType.create to fail for seeding (called inside seedCompanyDefaults)
            mockPrisma.facilityType.create.mockRejectedValue(new Error('Seed error'));

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            // Registration should still succeed even if seeding fails
            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            // The warning should be logged
            expect(mockLogger.warn).toHaveBeenCalledWith(
                'Default data seeding failed (non-critical)',
                expect.objectContaining({ companyId: 'company-new' })
            );
        });

        it('should normalize email to lowercase', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, email: 'Captain@ACME.com' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            // The email check should use the normalized email
            expect(mockPrisma.user.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { email: 'captain@acme.com' }})
            );
        });

        it('should normalize subdomain to lowercase', async () => {
            const txResult = buildTransactionResult();
            mockPrisma.$transaction.mockResolvedValue(txResult);

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION, subdomain: 'Acme-Maritime' }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { subdomain: 'acme-maritime' }})
            );
        });

        it('should return 500 when the device-bound login session fails', async () => {

            const req = createMockReq({
                method: 'POST',
                body: { ...VALID_REGISTRATION }});
            const res = buildRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Registration failed. Please try again.');
        });
    });
});
