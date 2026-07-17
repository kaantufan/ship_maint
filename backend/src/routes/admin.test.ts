import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AdminRole, Prisma } from '@prisma/client';
import { validationResult } from 'express-validator';
import { createMockReq, createMockRes } from '../__tests__/helpers';
import { HttpError } from '../utils/errors';

// ============================================
// Hoisted mocks — available inside vi.mock factories
// ============================================
const { mockPrisma, mockBcrypt, mockJwt, mockLogger, mockDnsResolveCname, mockConfig } = vi.hoisted(() => {
    const mockPrisma = {
        company: {
            count: vi.fn().mockResolvedValue(0),
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            groupBy: vi.fn().mockResolvedValue([])},
        user: {
            count: vi.fn().mockResolvedValue(0),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            create: vi.fn().mockResolvedValue({})},
        facility: {
            count: vi.fn().mockResolvedValue(0)},
        refreshToken: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 })},
        deviceSession: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 })},
        tenantDomain: {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            delete: vi.fn().mockResolvedValue({}),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 })},
        adminAuditLog: {
            create: vi.fn().mockResolvedValue({}),
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0)},
        adminUser: {
            findUnique: vi.fn().mockResolvedValue(null)},
        adminSession: {
            findFirst: vi.fn().mockResolvedValue(null)},
        godAuditLog: {
            create: vi.fn().mockResolvedValue({})},
        rank: {
            createMany: vi.fn().mockResolvedValue({ count: 3 })},
        facilityType: {
            createMany: vi.fn().mockResolvedValue({ count: 3 })},
        maintenanceType: {
            createMany: vi.fn().mockResolvedValue({ count: 4 })},
        $queryRaw: vi.fn().mockResolvedValue([]),
        $transaction: vi.fn()};

    const mockBcrypt = {
        hash: vi.fn().mockResolvedValue('hashed-password'),
        compare: vi.fn().mockResolvedValue(false)};

    const mockJwt = {
        sign: vi.fn().mockReturnValue('mock-impersonation-token'),
        verify: vi.fn()};

    const mockLogger = {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn()};

    return {
        mockPrisma,
        mockBcrypt,
        mockJwt,
        mockLogger,
        mockConfig: {
            jwtSecret: 'test-secret-key-at-leas00000000-0000-4000-8000-0000000002036-chars',
            nodeEnv: 'development',
            appUrl: 'http://localhost:5173',
            appDomain: 'test-platform.com',
            cookieSecure: false,
            cookieDomain: '',
        },
        mockDnsResolveCname: vi.fn((_domain: string, callback: Function) => callback(null, [])),
    };
});

const { mockAdminUserManagementService } = vi.hoisted(() => ({
    mockAdminUserManagementService: {
        preflight: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        resetPassword: vi.fn(),
        deactivate: vi.fn(),
    },
}));

const { mockBeginAuthorizationBarriers } = vi.hoisted(() => ({
    mockBeginAuthorizationBarriers: vi.fn().mockResolvedValue(undefined),
}));

// ============================================
// Module mocks
// ============================================
vi.mock('../config/database', () => ({
    prisma: mockPrisma}));

vi.mock('../config', () => ({
    config: mockConfig}));

vi.mock('../config/logger', () => ({
    default: mockLogger}));

vi.mock('../services/adminUserManagementService', () => ({
    adminUserManagementService: mockAdminUserManagementService,
}));

vi.mock('bcryptjs', () => ({
    default: mockBcrypt}));

vi.mock('jsonwebtoken', () => ({
    default: mockJwt}));

vi.mock('dns', () => ({
    default: { resolveCname: mockDnsResolveCname },
    resolveCname: mockDnsResolveCname,
}));

vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (req: any, _res: any, next: any) => next(),
    invalidateUserCacheAcrossInstances: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSocketsAcrossInstances: vi.fn().mockResolvedValue(0),
}));

vi.mock('../services/authorizationBarrierService', () => ({
    runUsersAuthorizationMutation: async (db: any, _companyId: string, mutation: Function) => {
        const result = await db.$transaction((tx: any) => mutation(tx, mockBeginAuthorizationBarriers));
        return result.value;
    },
}));

vi.mock('../middleware', () => ({
    authenticateAdmin: (req: any, _res: any, next: any) => next(),
    requireAdminPermission: () => (_req: any, _res: any, next: any) => next(),
    requireFreshAdminStepUp: () => (_req: any, _res: any, next: any) => next()}));

// ============================================
// Import the router under test
// ============================================
import router, { checkDomainHandler } from './admin';
import { adminDomainService } from '../services/adminDomainService';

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

function getHandlers(method: string, path: string): Function[] {
    const layer = (router as any).stack.find((l: any) =>
        l.route?.path === path && l.route?.methods[method]
    );
    if (!layer) {
        throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    }
    return layer.route.stack.map((s: any) => s.handle);
}

async function runMiddlewareChain(handlers: Function[], req: any, res: any) {
    for (const middleware of handlers) {
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            const next = (error?: unknown) => {
                if (settled) return;
                settled = true;
                if (error) reject(error);
                else resolve();
            };
            const result = middleware(req, res, next);
            if (result && typeof result.then === 'function') {
                result.then(() => {
                    if (!settled) {
                        settled = true;
                        resolve();
                    }
                }).catch(reject);
            }
        });
    }
}

async function runRoute(method: string, path: string, req: any, res: any) {
    const handlers = getHandlers(method, path);
    await runMiddlewareChain(handlers.slice(0, -1), req, res);
    await handlers[handlers.length - 1](req, res);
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
// Mock admin user attached to requests
// ============================================
const MOCK_ADMIN_USER = {
    id: '00000000-0000-4000-8000-000000000101',
    email: 'admin@platform.com',
    name: 'Platform Admin',
    role: AdminRole.SUPER_ADMIN};

const VALID_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const VALID_DOMAIN_ID = '22222222-2222-4222-8222-222222222222';

function buildAdminReq(overrides: Record<string, any> = {}) {
    return createMockReq({
        adminUser: MOCK_ADMIN_USER,
        adminSessionId: '00000000-0000-4000-8000-000000000102',
        adminSecurityVersion: 7,
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        adminStepUpAt: new Date(),
        requestId: '00000000-0000-4000-8000-000000000103',
        ip: '10.0.0.1',
        ...overrides});
}

// ============================================
// TESTS
// ============================================
describe('Admin Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.assign(mockConfig, {
            nodeEnv: 'development',
            appUrl: 'http://localhost:5173',
            appDomain: 'test-platform.com',
            cookieSecure: false,
            cookieDomain: '',
        });
        // Restore default mock return values
        mockPrisma.company.count.mockResolvedValue(0);
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.company.findFirst.mockResolvedValue(null);
        mockPrisma.company.findMany.mockResolvedValue([]);
        mockPrisma.company.groupBy.mockResolvedValue([]);
        mockPrisma.company.create.mockResolvedValue({});
        mockPrisma.user.count.mockResolvedValue(0);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.findMany.mockResolvedValue([]);
        mockPrisma.user.updateMany.mockResolvedValue({ count: 0 });
        mockPrisma.user.create.mockResolvedValue({});
        mockPrisma.company.updateMany.mockResolvedValue({ count: 1 });
        mockPrisma.adminAuditLog.create.mockResolvedValue({});
        mockPrisma.adminUser.findUnique.mockResolvedValue({
            id: MOCK_ADMIN_USER.id,
            role: AdminRole.SUPER_ADMIN,
            isActive: true,
            securityVersion: 7,
        });
        mockPrisma.adminSession.findFirst.mockResolvedValue({
            authLevel: 'PASSWORD_WEBAUTHN',
            stepUpAt: new Date(),
            idleExpiresAt: new Date(Date.now() + 60_000),
            absoluteExpiresAt: new Date(Date.now() + 60_000),
            revokedAt: null,
        });
        mockAdminUserManagementService.create.mockResolvedValue({
            id: '00000000-0000-4000-8000-000000000201',
            email: 'created.admin@example.test',
            name: 'Created Admin',
            role: AdminRole.PLATFORM_SUPPORT,
            isActive: true,
        });
        mockAdminUserManagementService.update.mockResolvedValue({
            id: '00000000-0000-4000-8000-000000000201',
            email: 'updated.admin@example.test',
            name: 'Updated Admin',
            role: AdminRole.PLATFORM_ADMIN,
            isActive: true,
        });
        mockAdminUserManagementService.resetPassword.mockResolvedValue(undefined);
        mockAdminUserManagementService.deactivate.mockResolvedValue({
            id: '00000000-0000-4000-8000-000000000201',
            email: 'inactive.admin@example.test',
            name: 'Inactive Admin',
            role: AdminRole.PLATFORM_ADMIN,
            isActive: false,
        });
        mockBeginAuthorizationBarriers.mockResolvedValue(undefined);
        mockAdminUserManagementService.preflight.mockResolvedValue(undefined);
        mockPrisma.$transaction.mockImplementation(async (callback: Function) => callback(mockPrisma));
        mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);
        mockPrisma.tenantDomain.findFirst.mockResolvedValue(null);
        mockPrisma.tenantDomain.findMany.mockResolvedValue([]);
        mockPrisma.adminAuditLog.findMany.mockResolvedValue([]);
        mockPrisma.adminAuditLog.count.mockResolvedValue(0);
    });

    describe('platform administrator mutation boundaries', () => {
        const TARGET_ID = '00000000-0000-4000-8000-000000000201';
        const validCreate = {
            email: 'new.admin@example.test',
            name: 'New Admin',
            password: 'StrongPassword123',
            role: AdminRole.PLATFORM_SUPPORT,
        };

        it('normalizes create input once, hashes only after validation and delegates to the atomic service', async () => {
            const req = buildAdminReq({
                method: 'POST',
                body: { ...validCreate, email: '  NEW.ADMIN@EXAMPLE.TEST ', name: '  New Admin  ' },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/users', req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.data.email).toBe('created.admin@example.test');
            expect(mockAdminUserManagementService.preflight).toHaveBeenCalledWith(expect.objectContaining({
                actorId: MOCK_ADMIN_USER.id,
                sessionId: '00000000-0000-4000-8000-000000000102',
                securityVersion: 7,
            }));
            expect(mockBcrypt.hash).toHaveBeenCalledWith('StrongPassword123', 12);
            expect(mockAdminUserManagementService.preflight.mock.invocationCallOrder[0])
                .toBeLessThan(mockBcrypt.hash.mock.invocationCallOrder[0]);
            expect(mockAdminUserManagementService.create).toHaveBeenCalledWith({
                email: 'new.admin@example.test',
                name: 'New Admin',
                passwordHash: 'hashed-password',
                role: AdminRole.PLATFORM_SUPPORT,
            }, expect.objectContaining({
                actorId: MOCK_ADMIN_USER.id,
                sessionId: '00000000-0000-4000-8000-000000000102',
                securityVersion: 7,
                method: 'POST',
            }));
            expect(JSON.stringify(res.body)).not.toContain('StrongPassword123');
            expect(JSON.stringify(res.body)).not.toContain('hashed-password');
        });

        it.each([
            ['unknown create field', { ...validCreate, companyId: TARGET_ID }],
            ['missing email', { name: validCreate.name, password: validCreate.password, role: validCreate.role }],
            ['invalid email', { ...validCreate, email: 'not-an-email' }],
            ['short name after trim', { ...validCreate, name: ' x ' }],
            ['oversized multibyte name', { ...validCreate, name: '界'.repeat(86) }],
            ['weak password', { ...validCreate, password: 'alllowercase123' }],
            ['bcrypt multibyte overflow', { ...validCreate, password: `Aa1${'😀'.repeat(18)}` }],
            ['invalid role', { ...validCreate, role: 'ROOT' }],
        ])('rejects %s before hashing or service execution', async (_case, body) => {
            const req = buildAdminReq({ method: 'POST', body });
            const res = createMockRes();

            await runExpressRoute('post', '/users', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
            });
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockAdminUserManagementService.create).not.toHaveBeenCalled();
            expect(res.body.error).not.toHaveProperty('details');
        });

        it.each([
            ['empty patch', {}],
            ['unknown patch field', { email: 'other@example.test' }],
            ['string boolean', { isActive: 'false' }],
            ['whitespace name', { name: '   ' }],
            ['invalid role', { role: 'OWNER' }],
        ])('rejects %s before the update service', async (_case, body) => {
            const req = buildAdminReq({ method: 'PATCH', params: { id: TARGET_ID }, body });
            const res = createMockRes();
            await runExpressRoute('patch', '/users/:id', req, res);
            expect(res.statusCode).toBe(400);
            expect(mockAdminUserManagementService.update).not.toHaveBeenCalled();
        });

        it('passes only normalized optional PATCH fields to the service', async () => {
            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: TARGET_ID },
                body: { name: '  Renamed Admin  ', isActive: true },
            });
            const res = createMockRes();
            await runExpressRoute('patch', '/users/:id', req, res);
            expect(res.statusCode).toBe(200);
            expect(mockAdminUserManagementService.update).toHaveBeenCalledWith(
                TARGET_ID,
                { name: 'Renamed Admin', isActive: true },
                expect.objectContaining({ method: 'PATCH' }),
            );
            expect(res.body.data.email).toBe('updated.admin@example.test');
        });

        it.each([
            ['malformed id', 'not-a-uuid', { newPassword: 'AnotherStrong123' }],
            ['missing password', TARGET_ID, {}],
            ['unknown reset field', TARGET_ID, { newPassword: 'AnotherStrong123', token: 'secret' }],
            ['oversized password', TARGET_ID, { newPassword: `Aa1${'x'.repeat(70)}` }],
            ['multibyte bcrypt overflow', TARGET_ID, { newPassword: `Aa1${'😀'.repeat(18)}` }],
        ])('rejects reset %s before hashing or service execution', async (_case, id, body) => {
            const req = buildAdminReq({ method: 'POST', params: { id }, body });
            const res = createMockRes();
            await runExpressRoute('post', '/users/:id/reset-password', req, res);
            expect(res.statusCode).toBe(400);
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockAdminUserManagementService.resetPassword).not.toHaveBeenCalled();
        });

        it('preserves the frontend direct newPassword contract without returning the secret', async () => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: TARGET_ID },
                body: { newPassword: 'AnotherStrong123' },
            });
            const res = createMockRes();
            await runExpressRoute('post', '/users/:id/reset-password', req, res);
            expect(res.statusCode).toBe(200);
            expect(mockAdminUserManagementService.resetPassword).toHaveBeenCalledWith(
                TARGET_ID,
                'hashed-password',
                expect.objectContaining({ method: 'POST' }),
            );
            expect(JSON.stringify(res.body)).not.toContain('AnotherStrong123');
            expect(JSON.stringify(res.body)).not.toContain('hashed-password');
        });

        it.each([
            ['malformed id', 'bad-id', {}],
            ['nonempty body', TARGET_ID, { force: true }],
            ['array body', TARGET_ID, []],
        ])('rejects DELETE %s before service execution', async (_case, id, body) => {
            const req = buildAdminReq({ method: 'DELETE', params: { id }, body });
            const res = createMockRes();
            await runExpressRoute('delete', '/users/:id', req, res);
            expect(res.statusCode).toBe(400);
            expect(mockAdminUserManagementService.deactivate).not.toHaveBeenCalled();
        });

        it('accepts an undefined DELETE body and delegates soft deactivation', async () => {
            const req = buildAdminReq({ method: 'DELETE', params: { id: TARGET_ID }, body: undefined });
            const res = createMockRes();
            await runExpressRoute('delete', '/users/:id', req, res);
            expect(res.statusCode).toBe(200);
            expect(mockAdminUserManagementService.deactivate).toHaveBeenCalledWith(
                TARGET_ID,
                expect.objectContaining({ method: 'DELETE' }),
            );
            expect(res.body.data.email).toBe('inactive.admin@example.test');
        });

        it.each([
            ['stale actor', 'ADMIN_MUTATION_ACTOR_FORBIDDEN'],
            ['demoted actor', 'ADMIN_MUTATION_ACTOR_FORBIDDEN'],
            ['revoked session', 'ADMIN_MUTATION_SESSION_INVALID'],
        ])('rejects credential hashing when the cheap preflight sees a %s', async (_case, code) => {
            mockAdminUserManagementService.preflight.mockRejectedValueOnce(
                new HttpError(403, code, 'Platform administrator authorization changed'),
            );
            const req = buildAdminReq({
                method: 'POST',
                params: { id: TARGET_ID },
                body: { newPassword: 'AnotherStrong123' },
                adminSessionId: '00000000-0000-4000-8000-000000000403',
            });
            const res = createMockRes();
            await runExpressRoute('post', '/users/:id/reset-password', req, res);
            expect(res.statusCode).toBe(403);
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockAdminUserManagementService.resetPassword).not.toHaveBeenCalled();
        });

        it('rate-limits valid credential mutations per opaque actor/session key before extra hashes', async () => {
            const actorId = '00000000-0000-4000-8000-000000000401';
            const sessionId = '00000000-0000-4000-8000-000000000402';
            const request = (body: Record<string, unknown>) => buildAdminReq({
                method: 'POST',
                body,
                adminUser: { ...MOCK_ADMIN_USER, id: actorId },
                adminSessionId: sessionId,
            });

            const malformedRes = createMockRes();
            await runExpressRoute('post', '/users', request({ ...validCreate, password: 'weak' }), malformedRes);
            expect(malformedRes.statusCode).toBe(400);

            for (let attempt = 0; attempt < 100; attempt += 1) {
                const res = createMockRes();
                await runExpressRoute('post', '/users', request(validCreate), res);
                expect(res.statusCode).toBe(201);
            }
            const limitedRes = createMockRes();
            await runExpressRoute('post', '/users', request(validCreate), limitedRes);

            expect(limitedRes.statusCode).toBe(429);
            expect(limitedRes.body).toEqual({
                success: false,
                error: {
                    code: 'ADMIN_CREDENTIAL_RATE_LIMITED',
                    message: 'Too many administrator credential changes; try again later',
                },
            });
            expect(mockBcrypt.hash).toHaveBeenCalledTimes(100);
            expect(mockAdminUserManagementService.create).toHaveBeenCalledTimes(100);
            expect(JSON.stringify(limitedRes.body)).not.toContain(actorId);
            expect(JSON.stringify(limitedRes.body)).not.toContain(sessionId);
        });

        it('trusts a genuine bounded HttpError but ignores a duck-typed secret-bearing error', async () => {
            mockAdminUserManagementService.update.mockRejectedValueOnce(
                new HttpError(409, 'LAST_ACTIVE_SUPER_ADMIN', 'At least one active SUPER_ADMIN must remain'),
            );
            const genuineReq = buildAdminReq({
                method: 'PATCH', params: { id: TARGET_ID }, body: { role: AdminRole.PLATFORM_ADMIN },
            });
            const genuineRes = createMockRes();
            await runExpressRoute('patch', '/users/:id', genuineReq, genuineRes);
            expect(genuineRes.statusCode).toBe(409);
            expect(genuineRes.body.error.code).toBe('LAST_ACTIVE_SUPER_ADMIN');

            const secret = 'client_secret=must-not-leak';
            mockAdminUserManagementService.update.mockRejectedValueOnce({
                statusCode: 418,
                code: secret,
                message: secret,
            });
            const duckReq = buildAdminReq({
                method: 'PATCH', params: { id: TARGET_ID }, body: { name: 'Valid Name' },
            });
            const duckRes = createMockRes();
            await runExpressRoute('patch', '/users/:id', duckReq, duckRes);
            expect(duckRes.statusCode).toBe(500);
            expect(JSON.stringify(duckRes.body)).not.toContain(secret);
            expect(JSON.stringify(mockLogger.error.mock.calls.at(-1))).not.toContain(secret);
        });

        it('maps only a genuine Prisma P2002 to the fixed email conflict', async () => {
            mockAdminUserManagementService.create.mockRejectedValueOnce(
                new Prisma.PrismaClientKnownRequestError('unique conflict with secret input', {
                    code: 'P2002',
                    clientVersion: '5.22.0',
                }),
            );
            const req = buildAdminReq({ method: 'POST', body: validCreate });
            const res = createMockRes();
            await runExpressRoute('post', '/users', req, res);
            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'ADMIN_EMAIL_EXISTS',
                message: 'A platform administrator already uses this email address',
            });
            expect(JSON.stringify(res.body)).not.toContain(validCreate.email);
        });
    });

    describe('tenant management validation boundaries', () => {
        afterEach(() => {
            delete process.env.ENABLE_CUSTOM_DOMAINS;
        });

        it('rejects malformed tenant identifiers before any database or audit call', async () => {
            const routes = [
                ['get', '/tenants/:id', {}],
                ['patch', '/tenants/:id', { name: 'Valid tenant name' }],
                ['post', '/tenants/:id/suspend', { reason: 'Security review' }],
                ['post', '/tenants/:id/activate', {}],
                ['post', '/tenants/:id/impersonate', { confirmPassword: 'ValidAdminPassword123' }],
                ['post', '/tenants/:id/domains', { domain: 'portal.acme.dev' }],
            ] as const;

            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            for (const [method, path, body] of routes) {
                vi.clearAllMocks();
                const req = buildAdminReq({
                    method: method.toUpperCase(),
                    params: { id: 'not-a-uuid' },
                    body,
                    adminUser: path.endsWith('/impersonate')
                        ? { ...MOCK_ADMIN_USER, role: AdminRole.PLATFORM_ADMIN }
                        : MOCK_ADMIN_USER,
                });
                const res = createMockRes();

                await runExpressRoute(method, path, req, res);

                expect(res.statusCode, `${method.toUpperCase()} ${path}`).toBe(400);
                expect(res.body.error).toEqual(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
                expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
                expect(mockPrisma.company.update).not.toHaveBeenCalled();
                expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
                expect(mockBcrypt.compare).not.toHaveBeenCalled();
                expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
                expect(mockPrisma.godAuditLog.create).not.toHaveBeenCalled();
            }
        });

        it.each([
            ['name', { name: 'x' }],
            ['plan', { plan: 'unlimited' }],
            ['maxUsers', { maxUsers: 0 }],
            ['maxFacilities', { maxFacilities: 0 }],
            ['status', { status: 'deleted' }],
            ['logoUrl', { logoUrl: 'javascript:alert(1)' }],
            ['billingEmail', { billingEmail: 'not-an-email' }],
            ['subscriptionStartDate', { subscriptionStartDate: 'next Tuesday' }],
            ['subscriptionEndDate', { subscriptionEndDate: '31/31/9999' }],
            ['trialEndsAt', { trialEndsAt: 'never' }],
            ['features', { features: ['not', 'an', 'object'] }],
        ])('rejects invalid PATCH %s before update/audit', async (_field, body) => {
            const req = buildAdminReq({ method: 'PATCH', params: { id: VALID_TENANT_ID }, body });
            const res = createMockRes();

            await runExpressRoute('patch', '/tenants/:id', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['credentialed URL', 'https://user:secret@cdn.example/logo.png'],
            ['query-bearing URL', 'https://cdn.example/logo.png?token=secret'],
            ['fragment-bearing URL', 'https://cdn.example/logo.png#secret'],
            ['percent-ambiguous local key', 'branding/logos/%2e%2e/secret.png'],
        ])('rejects unsafe PATCH logoUrl %s before transaction/audit without echo', async (_case, logoUrl) => {
            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: VALID_TENANT_ID },
                body: { logoUrl },
            });
            const res = createMockRes();

            await runExpressRoute('patch', '/tenants/:id', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Request validation failed' });
            expect(JSON.stringify(res.body)).not.toContain(logoUrl);
            expect(JSON.stringify(res.body)).not.toContain('secret');
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it('accepts a plain HTTPS logo URL through the real PATCH stack', async () => {
            const logoUrl = 'https://cdn.example/logo.png';
            const current = {
                id: VALID_TENANT_ID,
                name: 'Logo Tenant',
                plan: 'pro',
                status: 'active',
                isActive: true,
                logoUrl: null,
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
                subscriptionStartDate: null,
                subscriptionEndDate: null,
            };
            mockPrisma.company.findUnique
                .mockResolvedValueOnce(current)
                .mockResolvedValueOnce({ ...current, logoUrl });
            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: VALID_TENANT_ID },
                body: { logoUrl },
            });
            const res = createMockRes();

            await runExpressRoute('patch', '/tenants/:id', req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.logoUrl).toBe(logoUrl);
            expect(mockPrisma.company.updateMany).toHaveBeenCalledOnce();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledOnce();
        });

        it.each([
            ['boolean false', false],
            ['numeric zero', 0],
        ])('rejects PATCH billingEmail %s before update/audit', async (_case, billingEmail) => {
            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: VALID_TENANT_ID },
                body: { billingEmail },
            });
            const res = createMockRes();

            await runExpressRoute('patch', '/tenants/:id', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it('rejects an oversized suspension reason before update/audit', async () => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { reason: 'x'.repeat(1001) },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/suspend', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['boolean false', false],
            ['numeric zero', 0],
        ])('rejects suspension reason %s before update/audit', async (_case, reason) => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { reason },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/suspend', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['missing password', {}],
            ['non-string password', { confirmPassword: 42 }],
            ['short password', { confirmPassword: 'short' }],
            ['oversized password', { confirmPassword: 'x'.repeat(201) }],
            ['invalid target user', { confirmPassword: 'ValidAdminPassword123', targetUserId: 'not-a-uuid' }],
        ])('rejects impersonation %s before password, database, or audit work', async (_case, body) => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body,
                adminUser: { ...MOCK_ADMIN_USER, role: AdminRole.PLATFORM_ADMIN },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/impersonate', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
            expect(mockBcrypt.compare).not.toHaveBeenCalled();
            expect(mockPrisma.godAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['boolean false', false],
            ['numeric zero', 0],
        ])('rejects impersonation targetUserId %s before password/database/audit', async (_case, targetUserId) => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { confirmPassword: 'ValidAdminPassword123', targetUserId },
                adminUser: { ...MOCK_ADMIN_USER, role: AdminRole.PLATFORM_ADMIN },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/impersonate', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
            expect(mockBcrypt.compare).not.toHaveBeenCalled();
            expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.godAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['subdomain boolean false', { subdomain: false }],
            ['subdomain numeric zero', { subdomain: 0 }],
            ['billingEmail boolean false', { subdomain: 'valid-subdomain', billingEmail: false }],
            ['billingEmail numeric zero', { subdomain: 'valid-subdomain', billingEmail: 0 }],
            ['adminPassword boolean false', { subdomain: 'valid-subdomain', adminPassword: false }],
            ['adminPassword numeric zero', { subdomain: 'valid-subdomain', adminPassword: 0 }],
        ])('rejects tenant-create %s before provisioning/audit', async (_case, fields) => {
            const req = buildAdminReq({
                method: 'POST',
                body: { name: 'Valid Tenant', ...fields },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['ASCII', `Aa1${'x'.repeat(69)}`],
            ['multibyte', `Aa1${'😀'.repeat(17)}x`],
        ])('accepts an exactly 72-byte %s tenant-admin password in the real validator stack', async (_case, adminPassword) => {
            expect(Buffer.byteLength(adminPassword, 'utf8')).toBe(72);
            const req = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Password Boundary Tenant',
                    subdomain: 'password-boundary',
                    adminEmail: 'tenant-admin@example.test',
                    adminName: 'Tenant Administrator',
                    adminPassword,
                },
            });

            await runMiddlewareChain(getHandlers('post', '/tenants').slice(0, -1), req, createMockRes());

            expect(validationResult(req).isEmpty()).toBe(true);
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['ASCII 73 bytes', `Aa1${'x'.repeat(70)}`],
            ['multibyte 73 bytes', `Aa1${'😀'.repeat(17)}xy`],
            ['shared 72-byte prefix variant A', `Aa1${'x'.repeat(69)}A`],
            ['shared 72-byte prefix variant B', `Aa1${'x'.repeat(69)}B`],
        ])('rejects tenant-admin password boundary: %s before hash/DB/audit', async (_case, adminPassword) => {
            expect(Buffer.byteLength(adminPassword, 'utf8')).toBe(73);
            const req = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Password Boundary Tenant',
                    subdomain: 'password-boundary',
                    adminEmail: 'tenant-admin@example.test',
                    adminName: 'Tenant Administrator',
                    adminPassword,
                },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Request validation failed' });
            expect(JSON.stringify(res.body)).not.toContain(adminPassword);
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['create whitespace-only name', 'post', '/tenants', {}, { name: '   ' }],
            ['create post-trim short name', 'post', '/tenants', {}, { name: ' x ' }],
            ['create multibyte name over byte cap', 'post', '/tenants', {}, { name: '😀'.repeat(129) }],
            ['create whitespace-only admin name', 'post', '/tenants', {}, {
                name: 'Valid Tenant',
                adminEmail: 'admin@example.test',
                adminName: '   ',
                adminPassword: 'SecureAdmin123',
            }],
            ['create multibyte admin name over byte cap', 'post', '/tenants', {}, {
                name: 'Valid Tenant',
                adminEmail: 'admin@example.test',
                adminName: '😀'.repeat(129),
                adminPassword: 'SecureAdmin123',
            }],
            ['patch whitespace-only name', 'patch', '/tenants/:id', { id: VALID_TENANT_ID }, { name: '   ' }],
            ['patch post-trim short name', 'patch', '/tenants/:id', { id: VALID_TENANT_ID }, { name: ' x ' }],
            ['patch multibyte name over byte cap', 'patch', '/tenants/:id', { id: VALID_TENANT_ID }, { name: '😀'.repeat(129) }],
            ['suspend whitespace-only reason', 'post', '/tenants/:id/suspend', { id: VALID_TENANT_ID }, { reason: '   ' }],
            ['suspend multibyte reason over byte cap', 'post', '/tenants/:id/suspend', { id: VALID_TENANT_ID }, { reason: '😀'.repeat(513) }],
        ] as const)('rejects normalized input boundary: %s', async (_name, method, path, params, requestBody) => {
            vi.clearAllMocks();
            const req = buildAdminReq({ method: method.toUpperCase(), params, body: requestBody });
            const res = createMockRes();

            await runExpressRoute(method, path, req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'VALIDATION_ERROR',
                message: 'Request validation failed',
            });
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['invalid tenant id on verify', 'post', '/tenants/:id/domains/:domainId/verify', { id: 'bad', domainId: VALID_DOMAIN_ID }],
            ['invalid domain id on verify', 'post', '/tenants/:id/domains/:domainId/verify', { id: VALID_TENANT_ID, domainId: 'bad' }],
            ['invalid tenant id on delete', 'delete', '/tenants/:id/domains/:domainId', { id: 'bad', domainId: VALID_DOMAIN_ID }],
            ['invalid domain id on delete', 'delete', '/tenants/:id/domains/:domainId', { id: VALID_TENANT_ID, domainId: 'bad' }],
        ])('rejects %s before database, DNS, or audit work', async (_case, method, path, params) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const req = buildAdminReq({ method: method.toUpperCase(), params, body: {} });
            const res = createMockRes();

            await runExpressRoute(method, path, req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.tenantDomain.findUnique).not.toHaveBeenCalled();
            expect(mockDnsResolveCname).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it.each([
            ['not an FQDN', 'localhost'],
            ['URL instead of host', 'https://example.com'],
            ['oversized host', `${'a'.repeat(250)}.com`],
        ])('rejects domain body %s before database/audit', async (_case, domain) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { domain },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(400);
            expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.tenantDomain.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it('normalizes an accepted custom domain before persistence', async () => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            mockPrisma.company.findUnique.mockResolvedValue({ id: VALID_TENANT_ID, name: 'Acme' });
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);
            mockPrisma.tenantDomain.create.mockResolvedValue({
                id: VALID_DOMAIN_ID,
                domain: 'portal.acme.dev',
                companyId: VALID_TENANT_ID,
                type: 'custom',
                isPrimary: false,
                verified: false,
                verifiedAt: null,
            });
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { domain: '  PoRtAl.Acme.DEV  ' },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.tenantDomain.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ domain: 'portal.acme.dev' }),
            }));
        });

        it.each([
            ['ASCII', '  Portal.Acme.DEV  ', 'portal.acme.dev'],
            ['IDN', 'BÜCHER.DE', 'xn--bcher-kva.de'],
        ])('normalizes accepted %s input once before calling the domain service', async (_case, input, normalized) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const add = vi.spyOn(adminDomainService, 'addDomain').mockResolvedValue({
                domain: {
                    id: VALID_DOMAIN_ID,
                    domain: normalized,
                    type: 'custom',
                    isPrimary: false,
                    verified: false,
                    verifiedAt: null,
                },
                instructions: {
                    txt: { type: 'TXT', name: `_neryth-challenge.${normalized}`, value: 'x'.repeat(43) },
                    cname: { type: 'CNAME', name: normalized, value: 'test-platform.com' },
                },
            });
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { domain: input },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(201);
            expect(add).toHaveBeenCalledWith(
                VALID_TENANT_ID,
                normalized,
                'test-platform.com',
                expect.objectContaining({ actorId: MOCK_ADMIN_USER.id, securityVersion: 7 }),
            );
            add.mockRestore();
        });

        it.each([
            ['scheme', { domain: 'https://acme.dev' }],
            ['port', { domain: 'acme.dev:443' }],
            ['path', { domain: 'acme.dev/path' }],
            ['wildcard', { domain: '*.acme.dev' }],
            ['IP', { domain: '192.0.2.1' }],
            ['trailing dot', { domain: 'acme.dev.' }],
            ['null', { domain: null }],
            ['unknown field', { domain: 'portal.acme.dev', extra: true }],
            ['public suffix', { domain: 'github.io' }],
            ['reserved example domain', { domain: 'portal.example.com' }],
        ])('rejects hostile add body %s in the real validator stack', async (_case, requestBody) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const add = vi.spyOn(adminDomainService, 'addDomain');
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: requestBody,
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Request validation failed' });
            expect(add).not.toHaveBeenCalled();
            add.mockRestore();
        });

        it.each([
            ['platform domain', 'test-platform.com'],
            ['platform subdomain', 'tenant.test-platform.com'],
        ])('rejects %s before persistence', async (_case, requestedDomain) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const add = vi.spyOn(adminDomainService, 'addDomain');
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { domain: requestedDomain },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual(expect.objectContaining({ code: 'CUSTOM_DOMAIN_INVALID' }));
            expect(add).not.toHaveBeenCalled();
            add.mockRestore();
        });

        it.each(['', 'App.Neryth.com', 'https://app.neryth.com'])('fails closed with 503 for invalid appDomain config %s', async (appDomain) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            mockConfig.appDomain = appDomain;
            const add = vi.spyOn(adminDomainService, 'addDomain');
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { domain: 'portal.acme.dev' },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body.error).toEqual(expect.objectContaining({ code: 'CUSTOM_DOMAIN_CONFIGURATION_INVALID' }));
            expect(add).not.toHaveBeenCalled();
            add.mockRestore();
        });

        it('maps only a genuine Prisma domain uniqueness race to a secret-free 409', async () => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const race = new Prisma.PrismaClientKnownRequestError('raw duplicate domain=customer-secret.dev', {
                code: 'P2002',
                clientVersion: '5.22.0',
                meta: { target: ['domain'] },
            });
            const add = vi.spyOn(adminDomainService, 'addDomain').mockRejectedValue(race);
            const req = buildAdminReq({
                method: 'POST',
                params: { id: VALID_TENANT_ID },
                body: { domain: 'portal.acme.dev' },
            });
            const res = createMockRes();

            await runExpressRoute('post', '/tenants/:id/domains', req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'CUSTOM_DOMAIN_CONFLICT',
                message: 'Custom domain is already registered',
            });
            expect(JSON.stringify(res.body)).not.toContain('customer-secret');
            add.mockRestore();
        });

        it.each([
            ['verify', 'post', '/tenants/:id/domains/:domainId/verify', 'verifyDomain'],
            ['delete', 'delete', '/tenants/:id/domains/:domainId', 'deleteDomain'],
        ] as const)('accepts only undefined or empty body for %s', async (_case, method, path, serviceMethod) => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
            const serviceSpy = vi.spyOn(adminDomainService, serviceMethod).mockResolvedValue(
                serviceMethod === 'verifyDomain'
                    ? { id: VALID_DOMAIN_ID, domain: 'portal.acme.dev', type: 'custom', isPrimary: false, verified: true, verifiedAt: new Date() }
                    : undefined as never,
            );
            for (const requestBody of [undefined, {}]) {
                serviceSpy.mockClear();
                const req = buildAdminReq({
                    method: method.toUpperCase(),
                    params: { id: VALID_TENANT_ID, domainId: VALID_DOMAIN_ID },
                    body: requestBody,
                });
                const res = createMockRes();
                await runExpressRoute(method, path, req, res);
                expect(res.statusCode).toBe(200);
                expect(serviceSpy).toHaveBeenCalledOnce();
            }
            for (const requestBody of [null, { force: true }]) {
                serviceSpy.mockClear();
                const req = buildAdminReq({
                    method: method.toUpperCase(),
                    params: { id: VALID_TENANT_ID, domainId: VALID_DOMAIN_ID },
                    body: requestBody,
                });
                const res = createMockRes();
                await runExpressRoute(method, path, req, res);
                expect(res.statusCode).toBe(400);
                expect(serviceSpy).not.toHaveBeenCalled();
            }
            serviceSpy.mockRestore();
        });

        it('rejects legacy status/features and string limits instead of silently coercing them', async () => {
            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: VALID_TENANT_ID },
                body: {
                    name: '  Valid Tenant  ',
                    plan: 'enterprise',
                    maxUsers: '120',
                    maxFacilities: '25',
                    status: 'active',
                    logoUrl: 'branding/logos/00000000-0000-4000-8000-000000000102.png',
                    billingEmail: '  BILLING@EXAMPLE.COM  ',
                    subscriptionStartDate: '2026-07-17T00:00:00.000Z',
                    subscriptionEndDate: '2027-07-17T00:00:00.000Z',
                    trialEndsAt: null,
                    features: { customDomain: true },
                },
            });
            const res = createMockRes();

            await runExpressRoute('patch', '/tenants/:id', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Request validation failed' });
            expect(mockPrisma.company.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });
    });

    describe('GET /me', () => {
        const handler = getHandler('get', '/me');

        it('returns the auth context needed by recovery passkey bootstrap', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                ...MOCK_ADMIN_USER,
                isActive: true,
                lastLoginAt: null,
                createdAt: new Date('2026-07-15T12:00:00.000Z'),
            });
            const req = buildAdminReq({
                adminAuthLevel: 'RECOVERY',
                adminSessionId: 'session-1',
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.user.id).toBe(MOCK_ADMIN_USER.id);
            expect(res.body.data.authLevel).toBe('RECOVERY');
            expect(res.body.data.sessionId).toBe('session-1');
        });
    });

    // ==========================================
    // GET /dashboard
    // ==========================================
    describe('GET /dashboard', () => {
        const handler = getHandler('get', '/dashboard');

        it('should return dashboard statistics', async () => {
            mockPrisma.company.count
                .mockResolvedValueOnce(50)   // totalTenants
                .mockResolvedValueOnce(40)   // activeTenants
                .mockResolvedValueOnce(5)    // suspendedTenants
                .mockResolvedValueOnce(5);   // trialTenants
            mockPrisma.user.count
                .mockResolvedValueOnce(200)  // totalUsers
                .mockResolvedValueOnce(180); // activeUsers
            mockPrisma.company.groupBy.mockResolvedValue([
                { plan: 'basic', _count: 20 },
                { plan: 'pro', _count: 25 },
                { plan: 'enterprise', _count: 5 },
            ]);
            mockPrisma.company.findMany.mockResolvedValue([
                { id: '00000000-0000-4000-8000-000000000203', name: 'Acme', subdomain: 'acme', plan: 'pro', status: 'active', createdAt: new Date() },
            ]);

            const req = buildAdminReq({ method: 'GET' });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.totalTenants).toBe(50);
            expect(res.body.data.activeTenants).toBe(40);
            expect(res.body.data.suspendedTenants).toBe(5);
            expect(res.body.data.trialTenants).toBe(5);
            expect(res.body.data.totalUsers).toBe(200);
            expect(res.body.data.activeUsers).toBe(180);
            expect(res.body.data.planDistribution).toHaveLength(3);
            expect(res.body.data.planDistribution[0]).toEqual({ plan: 'basic', count: 20 });
            expect(res.body.data.recentTenants).toHaveLength(1);
        });

        it('should return 500 when database throws', async () => {
            mockPrisma.company.count.mockRejectedValue(new Error('DB connection error'));

            const req = buildAdminReq({ method: 'GET' });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Failed to load dashboard');
            expect(mockLogger.error).toHaveBeenCalledWith('Admin dashboard error', expect.anything());
        });
    });

    // ==========================================
    // GET /tenants
    // ==========================================
    describe('GET /tenants', () => {
        const handler = getHandler('get', '/tenants');

        it('should return paginated tenant list', async () => {
            const tenants = [
                { id: '00000000-0000-4000-8000-000000000203', name: 'Acme Corp', subdomain: 'acme', _count: { users: 10, facilities: 3, workOrders: 50 }, tenantDomains: [] },
                { id: 't-2', name: 'Beta Co', subdomain: 'beta', _count: { users: 5, facilities: 1, workOrders: 10 }, tenantDomains: [] },
            ];
            mockPrisma.company.findMany.mockResolvedValue(tenants);
            mockPrisma.company.count.mockResolvedValue(2);

            const req = buildAdminReq({ method: 'GET', query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
            expect(res.body.total).toBe(2);
            expect(res.body.page).toBe(1);
            expect(res.body.pageSize).toBe(20);
            expect(res.body.totalPages).toBe(1);
        });

        it('should apply search filter to tenants', async () => {
            mockPrisma.company.findMany.mockResolvedValue([]);
            mockPrisma.company.count.mockResolvedValue(0);

            const req = buildAdminReq({ method: 'GET', query: { search: 'acme' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        OR: [
                            { name: { contains: 'acme', mode: 'insensitive' } },
                            { subdomain: { contains: 'acme', mode: 'insensitive' } },
                        ]})})
            );
        });

        it('should filter tenants by status and plan', async () => {
            mockPrisma.company.findMany.mockResolvedValue([]);
            mockPrisma.company.count.mockResolvedValue(0);

            const req = buildAdminReq({ method: 'GET', query: { status: 'active', plan: 'pro' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        status: 'active',
                        plan: 'pro'})})
            );
        });

        it('should respect pagination parameters', async () => {
            mockPrisma.company.findMany.mockResolvedValue([]);
            mockPrisma.company.count.mockResolvedValue(100);

            const req = buildAdminReq({ method: 'GET', query: { page: '3', pageSize: '10' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.page).toBe(3);
            expect(res.body.pageSize).toBe(10);
            expect(res.body.totalPages).toBe(10);
            expect(mockPrisma.company.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    skip: 20,
                    take: 10})
            );
        });

        it('should return 500 on database error', async () => {
            mockPrisma.company.findMany.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({ method: 'GET', query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to list tenants');
        });
    });

    // ==========================================
    // GET /tenants/:id
    // ==========================================
    describe('GET /tenants/:id', () => {
        const handler = getHandler('get', '/tenants/:id');

        it('should return tenant detail when found', async () => {
            const tenant = {
                id: '00000000-0000-4000-8000-000000000203',
                name: 'Acme Corp',
                subdomain: 'acme',
                plan: 'pro',
                status: 'active',
                _count: { users: 10, facilities: 3, workOrders: 50, inventoryItems: 100, documents: 20 },
                tenantDomains: [{ id: 'd-1', domain: 'acme.com', type: 'custom', verified: true }],
                users: [{ id: 'u-1', email: 'admin@acme.com', name: 'Admin', role: 'ADMIN', isActive: true, createdAt: new Date() }]};
            mockPrisma.company.findUnique.mockResolvedValue(tenant);

            const req = buildAdminReq({ method: 'GET', params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('00000000-0000-4000-8000-000000000203');
            expect(res.body.data.name).toBe('Acme Corp');
            expect(res.body.data.users).toHaveLength(1);
            expect(res.body.data.tenantDomains).toHaveLength(1);
        });

        it('should return 404 when tenant not found', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = buildAdminReq({ method: 'GET', params: { id: 'nonexistent' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBe('Tenant not found');
        });

        it('should return 500 on database error', async () => {
            mockPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({ method: 'GET', params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to get tenant');
        });
    });

    // ==========================================
    // POST /tenants
    // ==========================================
    describe('POST /tenants', () => {
        const handler = getHandler('post', '/tenants');

        it('should create a tenant with admin user successfully', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null); // subdomain not taken

            const createdCompany = {
                id: '00000000-0000-4000-8000-000000000201',
                name: 'New Corp',
                subdomain: 'newcorp',
                plan: 'pro',
                status: 'active',
                isActive: true,
                maxUsers: 50,
                maxFacilities: 20};
            const createdAdmin = {
                id: 'new-00000000-0000-4000-8000-000000000103',
                name: 'Company Administrator'};

            mockPrisma.company.create.mockResolvedValue(createdCompany);
            mockPrisma.user.create.mockResolvedValue(createdAdmin);

            const req = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'New Corp',
                    subdomain: 'newcorp',
                    plan: 'pro',
                    adminEmail: 'admin@newcorp.com',
                    adminName: 'Company Administrator',
                    adminPassword: 'SecureAdmin123'}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.company.id).toBe('00000000-0000-4000-8000-000000000201');
            expect(res.body.data.tenantAdmin).toEqual({
                id: 'new-00000000-0000-4000-8000-000000000103',
                name: 'Company Administrator',
            });
            expect(JSON.stringify(res.body)).not.toContain('admin@newcorp.com');
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        adminUserId: '00000000-0000-4000-8000-000000000101',
                        action: 'TENANT_CREATE',
                        targetCompanyId: '00000000-0000-4000-8000-000000000201'})})
            );
        });

        it('should create a tenant without admin user', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const createdCompany = {
                id: '00000000-0000-4000-8000-000000000202',
                name: 'No Admin Corp',
                subdomain: 'noadmin',
                plan: 'basic',
                status: 'active'};

            mockPrisma.company.create.mockResolvedValue(createdCompany);

            const req = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'No Admin Corp',
                    subdomain: 'noadmin'}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.tenantAdmin).toBeNull();
        });

        it('should return 409 when subdomain is already taken', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: 'existing', subdomain: 'taken' });

            const req = buildAdminReq({
                method: 'POST',
                body: { name: 'Test Corp', subdomain: 'taken' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'TENANT_IDENTIFIER_CONFLICT',
                message: 'The tenant identifier is already in use',
            });
        });

        it('should return 400 when subdomain is reserved', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = buildAdminReq({
                method: 'POST',
                body: { name: 'Admin Corp', subdomain: 'admin' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'TENANT_SUBDOMAIN_RESERVED',
                message: 'The tenant subdomain is reserved',
            });
        });

        it('should return 500 on transaction error', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);
            mockPrisma.$transaction.mockRejectedValue(new Error('Transaction failed'));

            const req = buildAdminReq({
                method: 'POST',
                body: { name: 'Fail Corp', subdomain: 'failcorp' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'TENANT_LIFECYCLE_FAILED',
                message: 'The tenant operation could not be completed',
            });
        });

        it('maps a genuine create unique race to canonical 409 without leaking the Prisma message', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);
            mockPrisma.company.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError(
                'duplicate admin@secret.test and subdomain-secret',
                { code: 'P2002', clientVersion: '5.22.0', meta: { target: ['subdomain'] } },
            ));
            const req = buildAdminReq({ method: 'POST', body: { name: 'Race Corp', subdomain: 'race-corp' } });
            const res = createMockRes();

            await getHandler('post', '/tenants')(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'TENANT_IDENTIFIER_CONFLICT',
                message: 'The tenant identifier is already in use',
            });
            expect(JSON.stringify(res.body)).not.toContain('secret');
        });

        it('does not report success when the final in-transaction audit write fails', async () => {
            const company = {
                id: '00000000-0000-4000-8000-000000000201',
                name: 'Audit Corp', subdomain: 'audit-corp', plan: 'basic', status: 'active',
            };
            mockPrisma.company.findUnique.mockResolvedValue(null);
            mockPrisma.company.create.mockResolvedValue(company);
            mockPrisma.adminAuditLog.create.mockRejectedValue(new Error('audit persistence secret'));
            const req = buildAdminReq({ method: 'POST', body: { name: 'Audit Corp', subdomain: 'audit-corp' } });
            const res = createMockRes();

            await getHandler('post', '/tenants')(req, res);

            expect(res.statusCode).toBe(500);
            expect(mockPrisma.company.create).toHaveBeenCalledOnce();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledOnce();
            expect(res.body.error).toEqual({
                code: 'TENANT_LIFECYCLE_FAILED',
                message: 'The tenant operation could not be completed',
            });
            expect(JSON.stringify(res.body)).not.toContain('secret');
        });

        it('should execute the provisioning validators for valid and invalid admin credentials', async () => {
            const validReq = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Validated Corp',
                    subdomain: 'validated',
                    adminEmail: 'admin@validated.test',
                    adminName: 'Validated Admin',
                    adminPassword: 'SecureAdmin123'}});
            await runMiddlewareChain(getHandlers('post', '/tenants').slice(0, -1), validReq, createMockRes());

            const invalidReq = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Invalid Corp',
                    subdomain: 'invalid',
                    adminEmail: 'admin@invalid.test',
                    adminName: 'Invalid Admin',
                    adminPassword: 'weak'}});
            const invalidRes = createMockRes();
            await runRoute('post', '/tenants', invalidReq, invalidRes);

            expect(invalidRes.statusCode).toBe(400);
            expect(invalidRes.body.error).toEqual({
                code: 'VALIDATION_ERROR',
                message: 'Request validation failed',
            });
            expect(invalidRes.body).not.toHaveProperty('details');
        });
    });

    // ==========================================
    // PATCH /tenants/:id
    // ==========================================
    describe('PATCH /tenants/:id', () => {
        const handler = getHandler('patch', '/tenants/:id');

        it('should update tenant fields', async () => {
            const currentTenant = {
                id: VALID_TENANT_ID,
                name: 'Old Corp',
                plan: 'basic',
                status: 'active',
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
                subscriptionStartDate: null,
                subscriptionEndDate: null,
            };
            const updatedTenant = { ...currentTenant, name: 'Updated Corp', plan: 'enterprise', maxUsers: 999 };
            mockPrisma.company.findUnique
                .mockResolvedValueOnce(currentTenant)
                .mockResolvedValueOnce(updatedTenant);

            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { name: 'Updated Corp', plan: 'enterprise', maxUsers: 999 }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Corp');
            expect(mockPrisma.company.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: VALID_TENANT_ID, updatedAt: currentTenant.updatedAt },
                    data: expect.objectContaining({
                        name: 'Updated Corp',
                        plan: 'enterprise',
                        maxUsers: 999})})
            );
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'TENANT_UPDATE'})})
            );
        });

        it('rejects unknown fields instead of silently ignoring them', async () => {
            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { name: 'Corp', dangerousField: 'hack', passwordHash: 'evil' }});
            const res = createMockRes();

            await runExpressRoute('patch', '/tenants/:id', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({ code: 'VALIDATION_ERROR', message: 'Request validation failed' });
            expect(mockPrisma.company.updateMany).not.toHaveBeenCalled();
        });

        it('should return 500 on database error', async () => {
            mockPrisma.$transaction.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { name: 'Fail Update' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'TENANT_LIFECYCLE_FAILED',
                message: 'The tenant operation could not be completed',
            });
        });
    });

    // ==========================================
    // POST /tenants/:id/suspend
    // ==========================================
    describe('POST /tenants/:id/suspend', () => {
        const handler = getHandler('post', '/tenants/:id/suspend');

        it('should suspend a tenant with reason', async () => {
            const currentTenant = {
                id: VALID_TENANT_ID,
                name: 'Suspended Corp',
                status: 'active',
                isActive: true,
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
            };
            const suspendedTenant = {
                ...currentTenant,
                status: 'suspended',
                isActive: false,
                suspendedAt: new Date(),
                suspendedReason: 'Non-payment'};
            mockPrisma.company.findUnique
                .mockResolvedValueOnce(currentTenant)
                .mockResolvedValueOnce(suspendedTenant);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { reason: 'Non-payment' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.status).toBe('suspended');
            expect(mockPrisma.company.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: VALID_TENANT_ID, updatedAt: currentTenant.updatedAt },
                    data: expect.objectContaining({
                        status: 'suspended',
                        isActive: false,
                        suspendedReason: 'Non-payment'})})
            );
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'TENANT_SUSPEND'})})
            );
            expect(JSON.stringify(res.body)).not.toContain('Non-payment');
        });

        it('should suspend a tenant with default reason when none provided', async () => {
            const currentTenant = {
                id: VALID_TENANT_ID,
                name: 'Corp',
                status: 'active',
                isActive: true,
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
            };
            const suspendedTenant = { ...currentTenant, status: 'suspended', isActive: false };
            mockPrisma.company.findUnique
                .mockResolvedValueOnce(currentTenant)
                .mockResolvedValueOnce(suspendedTenant);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        suspendedReason: 'Suspended by platform administrator'})})
            );
        });

        it('should return 500 on database error during suspend', async () => {
            mockPrisma.user.findMany.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'TENANT_LIFECYCLE_FAILED',
                message: 'The tenant operation could not be completed',
            });
        });

        it('retries a post-company-lock membership race before barriers and covers the new user', async () => {
            const user1 = '00000000-0000-4000-8000-000000000301';
            const user2 = '00000000-0000-4000-8000-000000000302';
            const current = {
                id: VALID_TENANT_ID, name: 'Race Tenant', status: 'active', isActive: true,
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
            };
            const next = { ...current, status: 'suspended', isActive: false };
            mockPrisma.user.findMany
                .mockResolvedValueOnce([{ id: user1 }])
                .mockResolvedValueOnce([{ id: user1 }])
                .mockResolvedValueOnce([{ id: user1 }, { id: user2 }])
                .mockResolvedValueOnce([{ id: user1 }, { id: user2 }])
                .mockResolvedValueOnce([{ id: user1 }, { id: user2 }])
                .mockResolvedValueOnce([{ id: user1 }, { id: user2 }])
                .mockResolvedValueOnce([
                    { id: user1, updatedAt: new Date('2026-07-17T00:00:00.000Z') },
                    { id: user2, updatedAt: new Date('2026-07-17T00:00:00.000Z') },
                ]);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 2 });
            mockPrisma.company.findUnique.mockResolvedValueOnce(current).mockResolvedValueOnce(next);
            const req = buildAdminReq({ method: 'POST', params: { id: VALID_TENANT_ID }, body: { reason: 'bounded' } });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/suspend')(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
            expect(mockPrisma.user.findMany).toHaveBeenCalledTimes(7);
            expect(mockBeginAuthorizationBarriers).toHaveBeenCalledOnce();
            expect(mockBeginAuthorizationBarriers).toHaveBeenCalledWith([user1, user2]);
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { companyId: VALID_TENANT_ID, userId: { in: [user1, user2] }, revokedAt: null },
            }));
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { companyId: VALID_TENANT_ID, userId: { in: [user1, user2] }, isActive: true },
            }));
            expect(mockPrisma.company.updateMany.mock.invocationCallOrder.at(-1))
                .toBeLessThan(mockPrisma.adminAuditLog.create.mock.invocationCallOrder.at(-1)!);
        });

        it('stops after three post-lock membership races without barrier, audit or mutation', async () => {
            const ids = [
                '00000000-0000-4000-8000-000000000301',
                '00000000-0000-4000-8000-000000000302',
                '00000000-0000-4000-8000-000000000303',
                '00000000-0000-4000-8000-000000000304',
            ];
            mockPrisma.user.findMany
                .mockResolvedValueOnce(ids.slice(0, 1).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 1).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 2).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 2).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 2).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 3).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 3).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.slice(0, 3).map((id) => ({ id })))
                .mockResolvedValueOnce(ids.map((id) => ({ id })));
            const req = buildAdminReq({ method: 'POST', params: { id: VALID_TENANT_ID }, body: {} });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/suspend')(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'TENANT_MEMBERSHIP_CONFLICT',
                message: 'Tenant membership changed concurrently',
            });
            expect(mockPrisma.$transaction).toHaveBeenCalledTimes(3);
            expect(mockBeginAuthorizationBarriers).not.toHaveBeenCalled();
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.company.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });

        it('keeps an already-suspended tenant idempotent without revision, session or audit writes', async () => {
            const suspended = {
                id: VALID_TENANT_ID, name: 'Already Suspended', status: 'suspended', isActive: false,
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
            };
            mockPrisma.company.findUnique.mockResolvedValue(suspended);
            const req = buildAdminReq({ method: 'POST', params: { id: VALID_TENANT_ID }, body: {} });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/suspend')(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.user.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.refreshToken.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.deviceSession.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.company.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // POST /tenants/:id/activate
    // ==========================================
    describe('POST /tenants/:id/activate', () => {
        const handler = getHandler('post', '/tenants/:id/activate');

        it('retries a post-company-lock activation race and covers the new user', async () => {
            const userId = '00000000-0000-4000-8000-000000000301';
            const newUserId = '00000000-0000-4000-8000-000000000302';
            const suspendedTenant = {
                id: VALID_TENANT_ID,
                name: 'Reactivated Corp',
                status: 'suspended',
                isActive: false,
                updatedAt: new Date('2026-07-17T00:00:00.000Z'),
            };
            const activatedTenant = {
                ...suspendedTenant,
                status: 'active',
                isActive: true,
                suspendedAt: null,
                suspendedReason: null};
            mockPrisma.company.findUnique
                .mockResolvedValueOnce(suspendedTenant)
                .mockResolvedValueOnce(activatedTenant);
            mockPrisma.user.findMany
                .mockResolvedValueOnce([{ id: userId }])
                .mockResolvedValueOnce([{ id: userId }])
                .mockResolvedValueOnce([{ id: userId }, { id: newUserId }])
                .mockResolvedValueOnce([{ id: userId }, { id: newUserId }])
                .mockResolvedValueOnce([{ id: userId }, { id: newUserId }])
                .mockResolvedValueOnce([{ id: userId }, { id: newUserId }])
                .mockResolvedValueOnce([
                    { id: userId, updatedAt: new Date('2026-07-17T00:00:00.000Z') },
                    { id: newUserId, updatedAt: new Date('2026-07-17T00:00:00.000Z') },
                ]);
            mockPrisma.user.updateMany.mockResolvedValue({ count: 2 });

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.status).toBe('active');
            expect(res.body.data.isActive).toBe(true);
            expect(mockPrisma.company.updateMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: VALID_TENANT_ID, updatedAt: suspendedTenant.updatedAt },
                    data: expect.objectContaining({
                        status: 'active',
                        isActive: true,
                        suspendedAt: null,
                        suspendedReason: null})})
            );
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'TENANT_ACTIVATE'})})
            );
            expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
            expect(mockBeginAuthorizationBarriers).toHaveBeenCalledOnce();
            expect(mockBeginAuthorizationBarriers).toHaveBeenCalledWith([userId, newUserId]);
            expect(mockPrisma.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { companyId: VALID_TENANT_ID, userId: { in: [userId, newUserId] }, revokedAt: null },
            }));
            expect(mockPrisma.deviceSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { companyId: VALID_TENANT_ID, userId: { in: [userId, newUserId] }, isActive: true },
            }));
        });

        it('should return 500 on database error during activation', async () => {
            mockPrisma.user.findMany.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'TENANT_LIFECYCLE_FAILED',
                message: 'The tenant operation could not be completed',
            });
        });
    });

    // ==========================================
    // POST /tenants/:id/impersonate
    // ==========================================
    describe('POST /tenants/:id/impersonate', () => {
        const handler = getHandler('post', '/tenants/:id/impersonate');

        // Helper to build impersonation request with PLATFORM_ADMIN role + password
        function buildImpersonateReq(overrides: Record<string, any> = {}) {
            return buildAdminReq({
                method: 'POST',
                adminUser: { ...MOCK_ADMIN_USER, role: 'PLATFORM_ADMIN' },
                body: { confirmPassword: 'admin-password' },
                ...overrides});
        }

        it('sets a cookie-only impersonation session for the tenant admin', async () => {
            const company = { id: '00000000-0000-4000-8000-000000000203', name: 'Acme Corp', subdomain: 'acme' };
            const targetUser = {
                id: 'tenant-00000000-0000-4000-8000-000000000101',
                email: 'admin@acme.com',
                name: 'Acme Admin',
                role: 'ADMIN',
                companyId: '00000000-0000-4000-8000-000000000203',
                isActive: true,
                rank: null};

            // Mock password re-verification
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue(company);
            mockPrisma.user.findFirst.mockResolvedValue(targetUser);

            const req = buildImpersonateReq({ params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes() as any;
            res.cookie = vi.fn();
            res.clearCookie = vi.fn();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).not.toHaveProperty('token');
            expect(res.body.data).not.toHaveProperty('refreshToken');
            expect(res.body.data).not.toHaveProperty('user');
            expect(res.body.data.redirectUrl).toBe('http://localhost:5173/impersonation');
            expect(res.body.data.subdomain).toBe('acme');
            expect(res.body.data.expiresIn).toBe('15m');
            expect(res.clearCookie).toHaveBeenCalledWith(
                'refresh_token',
                expect.objectContaining({ httpOnly: true, path: '/api' }),
            );
            expect(res.cookie).toHaveBeenCalledWith(
                'access_token',
                'mock-impersonation-token',
                expect.objectContaining({ httpOnly: true, path: '/', sameSite: 'strict' }),
            );
            expect(mockJwt.sign).toHaveBeenCalledWith(
                expect.objectContaining({
                    userId: 'tenant-00000000-0000-4000-8000-000000000101',
                    type: 'impersonation'}),
                'test-secret-key-at-leas00000000-0000-4000-8000-0000000002036-chars',
                {
                    algorithm: 'HS256',
                    issuer: 'neryth-user',
                    audience: 'neryth-api',
                    expiresIn: '15m',
                }
            );
            expect(mockPrisma.godAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'IMPERSONATE',
                        targetUserId: 'tenant-00000000-0000-4000-8000-000000000101'})})
            );
        });

        it('does not set a shadow cookie when the mandatory audit write fails', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue({ id: '00000000-0000-4000-8000-000000000203', name: 'Acme Corp', subdomain: 'acme' });
            mockPrisma.user.findFirst.mockResolvedValue({
                id: 'tenant-00000000-0000-4000-8000-000000000101',
                email: 'admin@acme.com',
                name: 'Acme Admin',
                role: 'ADMIN',
                companyId: '00000000-0000-4000-8000-000000000203',
                isActive: true,
                rank: null,
            });
            mockPrisma.godAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));

            const req = buildImpersonateReq({ params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes() as any;
            res.cookie = vi.fn();
            res.clearCookie = vi.fn();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body).toEqual({ success: false, error: 'Impersonation failed' });
            expect(res.cookie).not.toHaveBeenCalled();
            expect(res.clearCookie).not.toHaveBeenCalled();
        });

        it('fails closed before setting a cookie when production APP_URL is insecure', async () => {
            Object.assign(mockConfig, {
                nodeEnv: 'production',
                appUrl: 'http://app.neryth.test',
                cookieSecure: true,
                cookieDomain: '.neryth.test',
            });
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue({ id: '00000000-0000-4000-8000-000000000203', name: 'Acme', subdomain: 'acme' });
            mockPrisma.user.findFirst.mockResolvedValue({
                id: '00000000-0000-4000-8000-000000000103', email: 'admin@acme.test', name: 'Admin', role: 'ADMIN',
                companyId: '00000000-0000-4000-8000-000000000203', isActive: true, rank: null,
            });
            const req = buildImpersonateReq({
                params: { id: '00000000-0000-4000-8000-000000000203' },
                hostname: 'admin.neryth.test',
            });
            const res = createMockRes() as any;
            res.cookie = vi.fn();
            res.clearCookie = vi.fn();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.cookie).not.toHaveBeenCalled();
            expect(mockJwt.sign).not.toHaveBeenCalled();
        });

        it('should return 403 when not PLATFORM_ADMIN', async () => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { confirmPassword: 'pw' },
                // Default MOCK_ADMIN_USER has role SUPER_ADMIN, not PLATFORM_ADMIN
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toBe('Impersonation requires PLATFORM_ADMIN role');
        });

        it('should return 400 when confirmPassword missing', async () => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                adminUser: { ...MOCK_ADMIN_USER, role: 'PLATFORM_ADMIN' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Password confirmation required for impersonation');
        });

        it('should return 403 when password verification fails', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(false);

            const req = buildImpersonateReq({ params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toBe('Password verification failed');
            // Should log failed re-auth attempt
            expect(mockPrisma.godAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'IMPERSONATE_FAILED'})})
            );
        });

        it('should return 404 when company not found', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = buildImpersonateReq({ params: { id: 'nonexistent' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Tenant not found');
        });

        it('should return 404 when no active admin found for tenant', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue({ id: '00000000-0000-4000-8000-000000000203', name: 'Corp' });
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = buildImpersonateReq({ params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('No active admin found for this tenant');
        });

        it('should return 500 on internal error', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = buildImpersonateReq({ params: { id: '00000000-0000-4000-8000-000000000203' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Impersonation failed');
        });
    });

    // ==========================================
    // POST /tenants/:id/domains
    // ==========================================
    describe('POST /tenants/:id/domains', () => {
        const handler = getHandler('post', '/tenants/:id/domains');

        // V7.6: endpoint is gated behind ENABLE_CUSTOM_DOMAINS (404 when off)
        beforeEach(() => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
        });

        afterEach(() => {
            delete process.env.ENABLE_CUSTOM_DOMAINS;
        });

        it('returns 404 when ENABLE_CUSTOM_DOMAINS is off (V7.6 gate)', async () => {
            delete process.env.ENABLE_CUSTOM_DOMAINS;
            const req = createMockReq({ params: { id: '00000000-0000-4000-8000-000000000203' }, body: { domain: 'app.acme.com' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
        });

        it('should add a custom domain to a tenant', async () => {
            const company = { id: '00000000-0000-4000-8000-000000000203', name: 'Acme Corp' };
            mockPrisma.company.findUnique.mockResolvedValue(company);
            mockPrisma.company.findFirst.mockResolvedValue(null);
            mockPrisma.tenantDomain.findFirst.mockResolvedValue(null);

            const createdDomain = {
                id: VALID_DOMAIN_ID,
                domain: 'maintenance.acme.com',
                type: 'custom',
                isPrimary: false,
                verified: false,
                verifiedAt: null,
                companyId: '00000000-0000-4000-8000-000000000203'};
            mockPrisma.tenantDomain.create.mockResolvedValue(createdDomain);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { domain: 'maintenance.acme.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.domain).toBe('maintenance.acme.com');
            expect(res.body.data.verified).toBe(false);
            expect(res.body.instructions).toBeDefined();
            expect(res.body.instructions.txt.type).toBe('TXT');
            expect(res.body.instructions.txt.value).toHaveLength(43);
            expect(res.body.instructions.cname).toEqual({
                type: 'CNAME',
                name: 'maintenance.acme.com',
                value: 'test-platform.com',
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'DOMAIN_ADD'})})
            );
        });

        it('should return 404 when company not found for domain add', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 'nonexistent' },
                body: { domain: 'custom.example.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'CUSTOM_DOMAIN_NOT_FOUND',
                message: 'Custom domain not found',
            });
        });

        it('should return 409 when domain is already registered', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: '00000000-0000-4000-8000-000000000203' });
            mockPrisma.tenantDomain.findFirst.mockResolvedValue({ id: VALID_DOMAIN_ID, domain: 'taken.com' });

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { domain: 'taken.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({
                code: 'CUSTOM_DOMAIN_CONFLICT',
                message: 'Custom domain is already registered',
            });
        });

        it('should return 500 on database error during domain creation', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: '00000000-0000-4000-8000-000000000203' });
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);
            mockPrisma.tenantDomain.create.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'POST',
                params: { id: '00000000-0000-4000-8000-000000000203' },
                body: { domain: 'fail.example.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'CUSTOM_DOMAIN_OPERATION_FAILED',
                message: 'The custom domain operation could not be completed',
            });
        });
    });

    // ==========================================
    // GET /audit-logs
    // ==========================================
    describe('GET /audit-logs', () => {
        const handler = getHandler('get', '/audit-logs');

        it('should return paginated audit logs', async () => {
            const logs = [
                {
                    id: 'log-1',
                    adminUserId: '00000000-0000-4000-8000-000000000101',
                    action: 'TENANT_CREATE',
                    description: 'Created tenant',
                    createdAt: new Date(),
                    adminUser: { id: '00000000-0000-4000-8000-000000000101', name: 'Admin', email: 'admin@platform.com' }},
            ];
            mockPrisma.adminAuditLog.findMany.mockResolvedValue(logs);
            mockPrisma.adminAuditLog.count.mockResolvedValue(1);

            const req = buildAdminReq({ method: 'GET', query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.total).toBe(1);
            expect(res.body.page).toBe(1);
            expect(res.body.pageSize).toBe(50);
        });

        it('should filter audit logs by companyId and action', async () => {
            mockPrisma.adminAuditLog.findMany.mockResolvedValue([]);
            mockPrisma.adminAuditLog.count.mockResolvedValue(0);

            const req = buildAdminReq({
                method: 'GET',
                query: { companyId: '00000000-0000-4000-8000-000000000203', action: 'TENANT_SUSPEND' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.adminAuditLog.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        targetCompanyId: '00000000-0000-4000-8000-000000000203',
                        action: 'TENANT_SUSPEND'}})
            );
        });

        it('should return 500 on database error', async () => {
            mockPrisma.adminAuditLog.findMany.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({ method: 'GET', query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to get audit logs');
        });
    });

    // ==========================================
    // checkDomainHandler (exported function)
    // ==========================================
    describe('checkDomainHandler', () => {
        it('should return 200 OK for active company with custom domain', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ isActive: true });

            const req = buildAdminReq({ method: 'GET', query: { domain: 'custom.acme.com' } });
            const res = createMockRes() as any;
            res.send = vi.fn().mockReturnThis();

            await checkDomainHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.send).toHaveBeenCalledWith('OK');
        });

        it('should return 200 OK for verified tenant domain on active company', async () => {
            mockPrisma.company.findUnique.mockResolvedValueOnce(null); // No company.customDomain match
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                domain: 'verified.example.com',
                verified: true,
                company: { isActive: true }});

            const req = buildAdminReq({ method: 'GET', query: { domain: 'verified.example.com' } });
            const res = createMockRes() as any;
            res.send = vi.fn().mockReturnThis();

            await checkDomainHandler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.send).toHaveBeenCalledWith('OK');
        });

        it('should return 404 for unknown domain', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);

            const req = buildAdminReq({ method: 'GET', query: { domain: 'unknown.com' } });
            const res = createMockRes() as any;
            res.send = vi.fn().mockReturnThis();

            await checkDomainHandler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.send).toHaveBeenCalledWith('Domain not found');
        });

        it('should return 400 when domain query parameter is missing', async () => {
            const req = buildAdminReq({ method: 'GET', query: {} });
            const res = createMockRes() as any;
            res.send = vi.fn().mockReturnThis();

            await checkDomainHandler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.send).toHaveBeenCalledWith('Missing domain');
        });

        it('should return 404 for inactive company custom domain', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ isActive: false });
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);

            const req = buildAdminReq({ method: 'GET', query: { domain: 'inactive.com' } });
            const res = createMockRes() as any;
            res.send = vi.fn().mockReturnThis();

            await checkDomainHandler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.send).toHaveBeenCalledWith('Domain not found');
        });

        it('should return 500 on internal error', async () => {
            mockPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({ method: 'GET', query: { domain: 'error.com' } });
            const res = createMockRes() as any;
            res.send = vi.fn().mockReturnThis();

            await checkDomainHandler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.send).toHaveBeenCalledWith('Error');
        });
    });
});
