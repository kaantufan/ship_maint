import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AdminRole } from '@prisma/client';
import { validationResult } from 'express-validator';
import { createMockReq, createMockRes } from '../__tests__/helpers';
import { digestOwnershipChallenge } from '../services/customDomainService';
import { taxIdDigest } from '../utils/taxId';
import { PlanService, PLAN_DEFINITIONS } from '../services/planService';

// ============================================
// Hoisted mocks — available inside vi.mock factories
// ============================================
const {
    mockPrisma, mockBcrypt, mockJwt, mockLogger, mockResolveCname, mockResolveTxt, guardBindings,
    approveEvaluationMock, rejectEvaluationMock, setRemainingDaysMock,
    listTenantUsersMock, changeTenantUserAccessMock, applyPlanChangeMock, invalidateUserCacheMock,
    startFleetPilotMock, SubscriptionLifecycleError,
} = vi.hoisted(() => {
    const mockPrisma = {
        company: {
            count: vi.fn().mockResolvedValue(0),
            findUnique: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            groupBy: vi.fn().mockResolvedValue([])},
        user: {
            count: vi.fn().mockResolvedValue(0),
            findFirst: vi.fn().mockResolvedValue(null),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({})},
        selfServiceEnrollment: {
            count: vi.fn().mockResolvedValue(0),
            findMany: vi.fn().mockResolvedValue([])},
        subscription: {
            findFirst: vi.fn().mockResolvedValue(null)},
        mobileDeletionRequest: {
            count: vi.fn().mockResolvedValue(0),
            findMany: vi.fn().mockResolvedValue([])},
        tenantDomain: {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue(null),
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
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({})},
        adminSession: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 })},
        godAuditLog: {
            create: vi.fn().mockResolvedValue({})},
        activityLog: {
            create: vi.fn().mockResolvedValue({})},
        rank: {
            createMany: vi.fn().mockResolvedValue({ count: 3 })},
        facilityType: {
            createMany: vi.fn().mockResolvedValue({ count: 3 })},
        maintenanceType: {
            createMany: vi.fn().mockResolvedValue({ count: 4 })},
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

    const mockResolveCname = vi.fn((_domain: string, callback: Function) => {
        callback(null, ['test-platform.com']);
    });
    const mockResolveTxt = vi.fn((_domain: string, callback: Function) => {
        callback(null, [['challenge-token']]);
    });
    const guardBindings = { permission: [] as string[], stepUp: [] as string[] };

    return {
        mockPrisma, mockBcrypt, mockJwt, mockLogger, mockResolveCname, mockResolveTxt, guardBindings,
        approveEvaluationMock: vi.fn(), rejectEvaluationMock: vi.fn(), setRemainingDaysMock: vi.fn(),
        listTenantUsersMock: vi.fn(), changeTenantUserAccessMock: vi.fn(),
        applyPlanChangeMock: vi.fn(), invalidateUserCacheMock: vi.fn(),
        startFleetPilotMock: vi.fn(),
        SubscriptionLifecycleError: class SubscriptionLifecycleError extends Error {
            constructor(public readonly code: string) {
                super(code);
            }
        },
    };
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
        appDomain: 'test-platform.com',
        cookieSecure: false,
        cookieDomain: ''}}));

vi.mock('../config/logger', () => ({
    default: mockLogger}));

vi.mock('bcryptjs', () => ({
    default: mockBcrypt}));

vi.mock('jsonwebtoken', () => ({
    default: mockJwt}));

const handoffMocks = vi.hoisted(() => {
    class ImpersonationHandoffUnavailableError extends Error {}
    return {
        ImpersonationHandoffUnavailableError,
        issueImpersonationHandoff: vi.fn(),
    };
});
vi.mock('../services/impersonationHandoffService', () => ({
    IMPERSONATION_TOKEN_TTL: '15m',
    ImpersonationHandoffUnavailableError: handoffMocks.ImpersonationHandoffUnavailableError,
    issueImpersonationHandoff: handoffMocks.issueImpersonationHandoff,
    impersonationHandoffUrl: (code: string) => `https://app.test-platform.com/impersonate#code=${code}`,
}));

vi.mock('dns', () => ({
    default: { resolveCname: mockResolveCname, resolveTxt: mockResolveTxt },
    resolveCname: mockResolveCname,
    resolveTxt: mockResolveTxt,
}));

vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
    invalidateUserCache: invalidateUserCacheMock}));

vi.mock('../middleware', () => ({
    authenticateAdmin: (req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: (permission: string) => Object.assign((_req: unknown, _res: unknown, next: () => void) => next(), { permission }),
    requireAuditedAdminPermission: (_permission: string, action: string) => {
        guardBindings.permission.push(action);
        return (_req: any, _res: any, next: any) => next();
    },
    requireAuditedAdminStepUp: (action: string) => {
        guardBindings.stepUp.push(action);
        return (_req: any, _res: any, next: any) => next();
    },
}));

vi.mock('../services/subscriptionLifecycleService', () => ({
    applyAdminPlanChange: applyPlanChangeMock,
    approveEvaluationRequest: approveEvaluationMock,
    rejectEvaluationRequest: rejectEvaluationMock,
    setEvaluationRemainingDays: setRemainingDaysMock,
    startFleetPilot: startFleetPilotMock,
    SubscriptionLifecycleError,
}));

vi.mock('../services/adminTenantUserService', () => ({
    listAdminTenantUsers: listTenantUsersMock,
    changeAdminTenantUserAccess: changeTenantUserAccessMock,
}));

// ============================================
// Import the router under test
// ============================================
import router, { checkDomainHandler } from './admin';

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

// ============================================
// Mock admin user attached to requests
// ============================================
const MOCK_ADMIN_USER = {
    id: 'admin-1',
    email: 'admin@platform.com',
    name: 'Platform Admin',
    role: AdminRole.SUPER_ADMIN};

/** A failure audit row for this action carries this refusal code. */
function expectFailureAudit(action: string, code: string) {
    expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ action }),
    }));
    const audit = JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls);
    expect(audit).toContain('"outcome":"failure"');
    expect(audit).toContain(`"code":"${code}"`);
}

function buildAdminReq(overrides: Record<string, any> = {}) {
    return createMockReq({
        adminUser: MOCK_ADMIN_USER,
        ip: '10.0.0.1',
        ...overrides});
}

// ============================================
// TESTS
// ============================================
describe('Admin Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        // Restore default mock return values
        mockPrisma.company.count.mockResolvedValue(0);
        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.company.findMany.mockResolvedValue([]);
        mockPrisma.company.groupBy.mockResolvedValue([]);
        mockPrisma.user.count.mockResolvedValue(0);
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.user.findMany.mockResolvedValue([]);
        applyPlanChangeMock.mockResolvedValue({ subscriptionId: 'subscription-1', leftTrial: false });
        mockPrisma.selfServiceEnrollment.count.mockResolvedValue(0);
        mockPrisma.selfServiceEnrollment.findMany.mockResolvedValue([]);
        mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);
        mockPrisma.tenantDomain.findFirst.mockResolvedValue(null);
        mockPrisma.tenantDomain.updateMany.mockResolvedValue({ count: 1 });
        mockPrisma.tenantDomain.deleteMany.mockResolvedValue({ count: 1 });
        mockPrisma.adminAuditLog.findMany.mockResolvedValue([]);
        mockPrisma.adminAuditLog.count.mockResolvedValue(0);
        mockPrisma.adminAuditLog.create.mockResolvedValue({});
        mockPrisma.$transaction.mockImplementation(async (fn: Function) => fn(mockPrisma));
        approveEvaluationMock.mockResolvedValue({
            enrollment: { id: '11111111-1111-4111-8111-111111111111', status: 'APPROVED' },
            subscription: { id: 'subscription-1', status: 'TRIALING', trialEndsAt: new Date('2026-09-23T12:00:00.000Z') },
        });
        rejectEvaluationMock.mockResolvedValue({
            enrollment: { id: '11111111-1111-4111-8111-111111111111', status: 'REJECTED', decisionReason: 'Not eligible' },
            subscription: { id: 'subscription-1', status: 'CANCELED' },
        });
        setRemainingDaysMock.mockResolvedValue({
            enrollment: { id: '11111111-1111-4111-8111-111111111111', status: 'APPROVED' },
            subscription: { id: 'subscription-1', status: 'TRIALING', trialEndsAt: new Date('2026-09-07T12:00:00.000Z') },
        });
        listTenantUsersMock.mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 25, totalPages: 1 });
        changeTenantUserAccessMock.mockImplementation(async (_db: unknown, input: { userId: string; action: string }, onChanged: ((db: typeof mockPrisma, result: { userId: string; action: string; before: { isActive: boolean }; after: { isActive: boolean }; user: { id: string; isActive: boolean } }) => unknown) | undefined) => {
            const result = {
                ...input, before: { isActive: true }, after: { isActive: false },
                user: { id: input.userId, isActive: input.action === 'REACTIVATE' },
            };
            if (onChanged) await onChanged(mockPrisma, result);
            return result;
        });
        mockResolveCname.mockImplementation((_domain: string, callback: Function) => {
            callback(null, ['test-platform.com']);
        });
    });

    it('binds every privileged mutation to matching audited permission and step-up actions', () => {
        const expected = [
            'EVALUATION_APPROVE', 'EVALUATION_REJECT', 'EVALUATION_REMAINING_DAYS',
            'TENANT_USER_ACCESS',
            'TENANT_CREATE', 'TENANT_UPDATE', 'FLEET_PILOT_START', 'TENANT_SUSPEND', 'TENANT_ACTIVATE', 'IMPERSONATE',
            'DOMAIN_ADD', 'DOMAIN_VERIFY', 'DOMAIN_DELETE',
            'ADMIN_USER_CREATE', 'ADMIN_USER_UPDATE', 'ADMIN_USER_PASSWORD_RESET', 'ADMIN_USER_DELETE',
        ];
        expect(guardBindings.permission).toEqual(expected);
        expect(guardBindings.stepUp).toEqual(expected);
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
                { id: 't-1', name: 'Acme', subdomain: 'acme', plan: 'pro', status: 'active', createdAt: new Date() },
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
            expect(res.body.data.openDeletionRequestCount).toBe(0);
            expect(res.body.data.openDeletionRequests).toEqual([]);
        });

        it('lists open deletion requests for privileged admins and only counts them for support', async () => {
            const open = [{ id: 'req-1', companyId: 'c-1', userId: 'u-1', status: 'PSEUDONYMIZATION_PENDING', requestedAt: new Date() }];
            mockPrisma.mobileDeletionRequest.count.mockResolvedValue(1);
            mockPrisma.mobileDeletionRequest.findMany.mockResolvedValue(open);

            const privileged = createMockRes();
            await handler(buildAdminReq({ method: 'GET' }), privileged);
            expect(privileged.body.data.openDeletionRequestCount).toBe(1);
            expect(privileged.body.data.openDeletionRequests).toEqual(open);
            expect(mockPrisma.mobileDeletionRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { status: { in: ['PSEUDONYMIZATION_PENDING', 'PROCESSING'] } },
                orderBy: { requestedAt: 'asc' },
            }));

            mockPrisma.mobileDeletionRequest.findMany.mockClear();
            const support = createMockRes();
            await handler(buildAdminReq({ method: 'GET', adminUser: { ...MOCK_ADMIN_USER, role: AdminRole.PLATFORM_SUPPORT } }), support);
            expect(support.body.data.openDeletionRequestCount).toBe(1);
            expect(support.body.data.openDeletionRequests).toEqual([]);
            expect(mockPrisma.mobileDeletionRequest.findMany).not.toHaveBeenCalled();
            mockPrisma.mobileDeletionRequest.count.mockResolvedValue(0);
            mockPrisma.mobileDeletionRequest.findMany.mockResolvedValue([]);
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
                { id: 't-1', name: 'Acme Corp', subdomain: 'acme', _count: { users: 10, facilities: 3, workOrders: 50 }, tenantDomains: [] },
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

    describe('GET /registrations', () => {
        const handler = getHandler('get', '/registrations');

        it('returns a paginated self-service owner view without enrollment digests', async () => {
            mockPrisma.selfServiceEnrollment.findMany.mockResolvedValue([{
                id: 'enrollment-1',
                status: 'APPROVED',
                expiresAt: new Date('2026-09-01T00:00:00.000Z'),
                verifiedAt: new Date('2026-08-23T12:00:00.000Z'),
                reviewRequestedAt: new Date('2026-08-23T12:00:00.000Z'),
                reviewedAt: new Date('2026-08-23T12:30:00.000Z'),
                decisionReason: null,
                approvedTrialDays: 30,
                createdAt: new Date('2026-08-23T11:00:00.000Z'),
                emailHash: 'must-not-leak',
                company: {
                    id: 'company-1', name: 'Acme Operations', subdomain: 'acme', status: 'trial',
                    isActive: true, createdAt: new Date('2026-08-23T11:00:00.000Z'), suspendedAt: null,
                },
                ownerUser: {
                    id: 'user-1', name: 'Ada Operator', email: 'ada@example.com', role: 'ADMIN',
                    status: 'APPROVED', isActive: true, emailVerified: true, onboardingCompleted: false,
                    createdAt: new Date('2026-08-23T11:00:00.000Z'), updatedAt: new Date('2026-08-23T12:00:00.000Z'),
                    activityLogs: [{ createdAt: new Date('2026-08-23T13:00:00.000Z') }],
                },
                subscription: {
                    id: 'subscription-1', planCode: 'evaluation', status: 'TRIALING',
                    trialEndsAt: new Date('2026-09-22T12:00:00.000Z'), updatedAt: new Date('2026-08-23T12:00:00.000Z'),
                },
            }]);
            mockPrisma.selfServiceEnrollment.count.mockResolvedValue(1);
            const req = buildAdminReq({ method: 'GET', query: { search: 'ada', status: 'APPROVED', subscriptionStatus: 'TRIALING', emailVerified: 'true', page: '1', pageSize: '25' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.total).toBe(1);
            expect(res.body.data[0]).toMatchObject({
                id: 'enrollment-1',
                owner: { id: 'user-1', email: 'ada@example.com', emailVerified: true, lastActivityAt: '2026-08-23T13:00:00.000Z' },
                company: { id: 'company-1', subdomain: 'acme' },
                subscription: { id: 'subscription-1', status: 'TRIALING' },
            });
            expect(JSON.stringify(res.body)).not.toContain('must-not-leak');
            expect(mockPrisma.selfServiceEnrollment.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    status: 'APPROVED',
                    subscription: { is: { status: 'TRIALING' } },
                }),
                skip: 0,
                take: 25,
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            }));
            const query = mockPrisma.selfServiceEnrollment.findMany.mock.calls[0]?.[0];
            expect(JSON.stringify(query.select)).not.toMatch(/emailHash|requestKeyHash|requestFingerprint|marketingConsent|termsVersion|privacyVersion/);
        });

        it('rejects invalid filters before querying registration data', async () => {
            const req = buildAdminReq({ method: 'GET', query: { pageSize: '101', emailVerified: 'yes' } });
            const res = createMockRes();

            await runRoute('get', '/registrations', req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'INVALID_REGISTRATION_FILTERS',
                message: 'Registration filters are invalid.',
            });
            expect(mockPrisma.selfServiceEnrollment.findMany).not.toHaveBeenCalled();
        });

        it('fails closed when the registration query cannot be loaded', async () => {
            mockPrisma.selfServiceEnrollment.findMany.mockRejectedValue(new Error('database unavailable'));
            const req = buildAdminReq({ method: 'GET', query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'REGISTRATION_LIST_FAILED',
                message: 'Registrations could not be loaded.',
            });
        });
    });

    describe('manual evaluation administration', () => {
        const enrollmentId = '11111111-1111-4111-8111-111111111111';

        it('approves only the exact 30-day contract and writes the audit in the transaction', async () => {
            const req = buildAdminReq({ method: 'POST', params: { id: enrollmentId }, body: { trialDays: 30 } });
            const res = createMockRes();
            await runRoute('post', '/registrations/:id/approve', req, res);

            expect(res.statusCode).toBe(200);
            expect(approveEvaluationMock).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
                enrollmentId, adminId: 'admin-1', trialDays: 30, now: expect.any(Date),
            }));
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalled();
            expect(res.body.data.registration.status).toBe('APPROVED');
        });

        it.each([
            ['post', '/registrations/:id/approve', { trialDays: 29 }],
            ['post', '/registrations/:id/approve', { trialDays: 30, extra: true }],
            ['post', '/registrations/:id/reject', { reason: 'no' }],
            ['patch', '/registrations/:id/remaining-days', { daysRemaining: 0 }],
            ['patch', '/registrations/:id/remaining-days', { daysRemaining: 10.5 }],
        ])('rejects an invalid exact-body contract for %s %s', async (method, path, bodyValue) => {
            const req = buildAdminReq({ method: method.toUpperCase(), params: { id: enrollmentId }, body: bodyValue });
            const res = createMockRes();
            await runRoute(method, path, req, res);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_EVALUATION_REQUEST');
        });

        it('trims and audits a rejection without exposing internal lifecycle data', async () => {
            const req = buildAdminReq({ method: 'POST', params: { id: enrollmentId }, body: { reason: '  Not eligible  ' } });
            const res = createMockRes();
            await runRoute('post', '/registrations/:id/reject', req, res);
            expect(rejectEvaluationMock).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({ reason: 'Not eligible' }));
            expect(res.body.data.registration.status).toBe('REJECTED');
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalled();
        });

        it('changes remaining days through the lifecycle service and audits the exact value', async () => {
            const req = buildAdminReq({ method: 'PATCH', params: { id: enrollmentId }, body: { daysRemaining: 14 } });
            const res = createMockRes();
            await runRoute('patch', '/registrations/:id/remaining-days', req, res);
            expect(setRemainingDaysMock).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
                enrollmentId, adminId: 'admin-1', daysRemaining: 14, now: expect.any(Date),
            }));
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalled();
        });
    });

    describe('platform-admin tenant users', () => {
        const companyId = '11111111-1111-4111-8111-111111111111';
        const userId = '22222222-2222-4222-8222-222222222222';

        it('returns the bounded server-side page envelope', async () => {
            listTenantUsersMock.mockResolvedValueOnce({
                data: [{ id: userId, lastActiveAdminRequired: true }], total: 1, page: 2, pageSize: 10, totalPages: 1,
            });
            const req = buildAdminReq({ method: 'GET', params: { id: companyId }, query: { page: '2', pageSize: '10', search: 'ada' } });
            const res = createMockRes();
            await runRoute('get', '/tenants/:id/users', req, res);
            expect(listTenantUsersMock).toHaveBeenCalledWith(mockPrisma, {
                companyId, page: 2, pageSize: 10, search: 'ada',
            });
            expect(res.body).toMatchObject({ success: true, total: 1, page: 2, pageSize: 10, totalPages: 1 });
        });

        it('requires an exact access action with a meaningful audited reason', async () => {
            const req = buildAdminReq({
                method: 'PATCH', params: { id: companyId, userId },
                body: { action: 'SUSPEND', reason: '  Requested by tenant owner  ' },
            });
            const res = createMockRes();
            await runRoute('patch', '/tenants/:id/users/:userId/access', req, res);
            expect(changeTenantUserAccessMock).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
                companyId, userId, action: 'SUSPEND', reason: 'Requested by tenant owner', now: expect.any(Date),
            }), expect.any(Function));
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalled();
        });

        it('rejects blank access reasons before the tenant-user service', async () => {
            const req = buildAdminReq({
                method: 'PATCH', params: { id: companyId, userId },
                body: { action: 'REACTIVATE', reason: '  ' },
            });
            const res = createMockRes();
            await runRoute('patch', '/tenants/:id/users/:userId/access', req, res);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_TENANT_USER_ACCESS_REQUEST');
            expect(changeTenantUserAccessMock).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // GET /tenants/:id
    // ==========================================
    describe('GET /tenants/:id', () => {
        const handler = getHandler('get', '/tenants/:id');

        it('should return tenant detail when found', async () => {
            const tenant = {
                id: 't-1',
                name: 'Acme Corp',
                subdomain: 'acme',
                plan: 'pro',
                status: 'active',
                _count: { users: 10, facilities: 3, workOrders: 50, inventoryItems: 100, documents: 20 },
                tenantDomains: [{ id: 'd-1', domain: 'acme.com', type: 'custom', verified: true }],
                users: [{ id: 'u-1', email: 'admin@acme.com', name: 'Admin', role: 'ADMIN', isActive: true, createdAt: new Date() }]};
            mockPrisma.company.findUnique.mockResolvedValue(tenant);

            const req = buildAdminReq({ method: 'GET', params: { id: 't-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('t-1');
            expect(res.body.data.name).toBe('Acme Corp');
            expect(res.body.data.users).toHaveLength(1);
            expect(res.body.data.tenantDomains).toHaveLength(1);
            // The seat card compares _count.users with maxUsers, so it counts active operation users only.
            expect(mockPrisma.company.findUnique.mock.calls[0][0].include._count.select.users).toEqual({
                where: { isActive: true, role: { in: ['ADMIN', 'MANAGER', 'TECHNICIAN'] }, deletedAt: null },
            });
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

            const req = buildAdminReq({ method: 'GET', params: { id: 't-1' } });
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
            const createCompany = vi.fn();

            const createdCompany = {
                id: 'new-company-1',
                name: 'New Corp',
                subdomain: 'newcorp',
                plan: 'pro',
                status: 'active',
                isActive: true,
                maxUsers: 30,
                maxFacilities: 2};
            const createdAdmin = {
                id: 'new-user-1',
                email: 'admin@newcorp.com',
                name: 'Company Administrator'};
            createCompany.mockResolvedValue(createdCompany);

            mockPrisma.$transaction.mockImplementation(async (fn: Function) => {
                const tx = {
                    company: { create: createCompany },
                    rank: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
                    facilityType: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
                    maintenanceType: { createMany: vi.fn().mockResolvedValue({ count: 4 }) },
                    user: { create: vi.fn().mockResolvedValue(createdAdmin) },
                    adminAuditLog: { create: mockPrisma.adminAuditLog.create }};
                return fn(tx);
            });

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
            expect(res.body.data.company.id).toBe('new-company-1');
            expect(res.body.data.tenantAdmin.email).toBe('admin@newcorp.com');
            expect(createCompany).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    plan: 'pro',
                    maxUsers: PLAN_DEFINITIONS.pro.maxUsers,
                    maxFacilities: PLAN_DEFINITIONS.pro.maxFacilities,
                    maxEquipment: null,
                    maxStorageMB: null,
                    taxId: null,
                }),
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        adminUserId: 'admin-1',
                        action: 'TENANT_CREATE',
                        targetCompanyId: 'new-company-1'})})
            );
        });

        it('should create a tenant without admin user', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);
            const createCompany = vi.fn();

            const createdCompany = {
                id: 'new-company-2',
                name: 'No Admin Corp',
                subdomain: 'noadmin',
                plan: 'basic',
                status: 'active',
                maxUsers: 10,
                maxFacilities: 2};
            createCompany.mockResolvedValue(createdCompany);

            mockPrisma.$transaction.mockImplementation(async (fn: Function) => {
                const tx = {
                    company: { create: createCompany },
                    rank: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
                    facilityType: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
                    maintenanceType: { createMany: vi.fn().mockResolvedValue({ count: 4 }) },
                    user: { create: vi.fn() },
                    adminAuditLog: { create: mockPrisma.adminAuditLog.create }};
                return fn(tx);
            });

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
            expect(createCompany).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    plan: 'basic',
                    maxUsers: PLAN_DEFINITIONS.basic.maxUsers,
                    maxFacilities: PLAN_DEFINITIONS.basic.maxFacilities,
                }),
            });
        });

        it('preserves explicit Enterprise contract user and facility limits', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);
            const createCompany = vi.fn().mockResolvedValue({
                id: 'enterprise-company',
                name: 'Enterprise Corp',
                subdomain: 'enterprise-corp',
                plan: 'enterprise',
                status: 'active',
                maxUsers: 75,
                maxFacilities: 6,
            });
            mockPrisma.$transaction.mockImplementation(async (fn: Function) => fn({
                company: { create: createCompany },
                rank: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
                facilityType: { createMany: vi.fn().mockResolvedValue({ count: 3 }) },
                maintenanceType: { createMany: vi.fn().mockResolvedValue({ count: 4 }) },
                user: { create: vi.fn() },
                adminAuditLog: { create: mockPrisma.adminAuditLog.create },
            }));

            const req = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Enterprise Corp',
                    subdomain: 'enterprise-corp',
                    plan: 'enterprise',
                    maxUsers: 75,
                    maxFacilities: 6,
                },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(createCompany).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    plan: 'enterprise',
                    maxUsers: 75,
                    maxFacilities: 6,
                }),
            });
        });

        it('should return 409 when subdomain is already taken', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: 'existing', subdomain: 'taken' });

            const req = buildAdminReq({
                method: 'POST',
                body: { name: 'Test Corp', subdomain: 'taken' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toBe('Subdomain already taken');
        });

        it('should return 400 when subdomain is reserved', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = buildAdminReq({
                method: 'POST',
                body: { name: 'Admin Corp', subdomain: 'admin' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Subdomain is reserved');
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
            expect(res.body.error).toBe('Failed to create tenant');
        });

        it('should execute the provisioning validators for valid and invalid admin credentials', async () => {
            const validReq = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Validated Corp',
                    subdomain: 'validated',
                    adminEmail: 'admin@validated.test',
                    adminPassword: 'SecureAdmin123'}});
            await runMiddlewareChain(getHandlers('post', '/tenants').slice(0, -1), validReq, createMockRes());

            const invalidReq = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Invalid Corp',
                    subdomain: 'invalid',
                    adminEmail: 'admin@invalid.test',
                    adminPassword: 'weak'}});
            const invalidRes = createMockRes();
            await runRoute('post', '/tenants', invalidReq, invalidRes);

            expect(invalidRes.statusCode).toBe(400);
            expect(invalidRes.body.error).toBe('Invalid input');
            expect(invalidRes.body.details).toEqual(expect.arrayContaining([
                expect.objectContaining({ msg: expect.stringContaining('Admin password must be 12+ chars') })
            ]));

            const overlongReq = buildAdminReq({
                method: 'POST',
                body: {
                    name: 'Overlong Corp',
                    subdomain: 'overlong',
                    adminEmail: 'admin@overlong.test',
                    adminPassword: `Aa1${'x'.repeat(70)}`,
                },
            });
            const overlongRes = createMockRes();
            await runRoute('post', '/tenants', overlongReq, overlongRes);

            expect(overlongRes.statusCode).toBe(400);
            expect(mockBcrypt.hash).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('uses the canonical organization contract for explicit subdomains', async () => {
            for (const subdomain of ['ab', 'a'.repeat(33), 'a'.repeat(50), '  Fleet-01  ']) {
                const req = buildAdminReq({
                    method: 'POST',
                    body: { name: 'Boundary Corp', subdomain },
                });

                await runMiddlewareChain(
                    getHandlers('post', '/tenants').slice(0, -1),
                    req,
                    createMockRes(),
                );

                expect(validationResult(req).isEmpty()).toBe(true);
                expect(req.body.subdomain).toBe(subdomain.trim().toLowerCase());
            }

            for (const subdomain of ['a', 'a'.repeat(51), '-fleet', 'fleet-']) {
                const req = buildAdminReq({
                    method: 'POST',
                    body: { name: 'Invalid Boundary Corp', subdomain },
                });

                await runMiddlewareChain(
                    getHandlers('post', '/tenants').slice(0, -1),
                    req,
                    createMockRes(),
                );

                expect(validationResult(req).isEmpty()).toBe(false);
            }
        });
    });

    describe('plan validators accept the free and evaluation codes', () => {
        it.each([
            ['post', '/tenants', { name: 'Plan Corp' }],
            ['patch', '/tenants/:id', {}],
        ] as const)('%s %s validates every plan code with a limits row and rejects unknown ones', async (method, path, base) => {
            const validate = async (plan: string) => {
                const req = buildAdminReq({ method: method.toUpperCase(), params: { id: 't-1' }, body: { ...base, plan } });
                await runMiddlewareChain(getHandlers(method, path).slice(0, -1), req, createMockRes());
                return validationResult(req).isEmpty();
            };
            for (const plan of ['free', 'evaluation', 'basic', 'team', 'pro', 'enterprise']) {
                expect(await validate(plan), plan).toBe(true);
            }
            expect(await validate('platinum')).toBe(false);
        });

        it('filters the tenant list by the free plan', async () => {
            mockPrisma.company.findMany.mockResolvedValue([]);
            mockPrisma.company.count.mockResolvedValue(0);
            await getHandler('get', '/tenants')(
                buildAdminReq({ method: 'GET', query: { plan: 'free' } }),
                createMockRes(),
            );
            expect(mockPrisma.company.findMany).toHaveBeenCalledWith(
                expect.objectContaining({ where: expect.objectContaining({ plan: 'free' }) }),
            );
        });
    });

    // ==========================================
    // PATCH /tenants/:id
    // ==========================================
    describe('PATCH /tenants/:id', () => {
        const handler = getHandler('patch', '/tenants/:id');

        it('should update tenant fields', async () => {
            const updatedTenant = { id: 't-1', name: 'Updated Corp', plan: 'enterprise' };
            mockPrisma.company.update.mockResolvedValue(updatedTenant);

            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: 't-1' },
                body: { name: 'Updated Corp', plan: 'enterprise', maxUsers: 999 }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('Updated Corp');
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 't-1' },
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

        it('should only update allowed fields, ignoring unknown fields', async () => {
            mockPrisma.company.update.mockResolvedValue({ id: 't-1', name: 'Corp' });

            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: 't-1' },
                body: { name: 'Corp', dangerousField: 'hack', passwordHash: 'evil' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: { name: 'Corp' }})
            );
        });

        it('should return 500 on database error', async () => {
            mockPrisma.company.update.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: 't-1' },
                body: { name: 'Fail Update' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to update tenant');
        });

        it('rolls back the tenant mutation when the success audit cannot be persisted', async () => {
            let committed = false;
            const tx = {
                company: { update: vi.fn().mockResolvedValue({ id: 't-1', name: 'Updated Corp' }) },
                adminAuditLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) },
            };
            mockPrisma.$transaction.mockImplementationOnce(async (callback: Function) => {
                const result = await callback(tx);
                committed = true;
                return result;
            });

            const req = buildAdminReq({
                method: 'PATCH',
                params: { id: 't-1' },
                body: { name: 'Updated Corp' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(tx.company.update).toHaveBeenCalledOnce();
            expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
            expect(committed).toBe(false);
            expect(res.statusCode).toBe(500);
        });
    });

    describe('PATCH /tenants/:id plan change', () => {
        const handler = getHandler('patch', '/tenants/:id');

        async function patch(body: Record<string, unknown>, currentPlan: string | null = 'free') {
            mockPrisma.company.findUnique.mockResolvedValue(currentPlan ? { plan: currentPlan } : null);
            mockPrisma.company.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
                id: 't-1', plan: currentPlan, status: 'active', isActive: true, ...data,
            }));
            const req = buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body });
            const res = createMockRes();
            await handler(req, res);
            return res;
        }

        it('free -> team takes the limits from the plan table, aligns the subscription, audits old -> new and bumps caches', async () => {
            mockPrisma.user.findMany.mockResolvedValue([{ id: 'u-1' }, { id: 'u-2' }]);

            const res = await patch({ plan: 'team' });

            expect(res.statusCode).toBe(200);
            expect(applyPlanChangeMock).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
                companyId: 't-1', adminId: 'admin-1', fromPlan: 'free', toPlan: 'team',
            }));
            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' },
                data: {
                    plan: 'team', maxUsers: PLAN_DEFINITIONS.team.maxUsers, maxFacilities: PLAN_DEFINITIONS.team.maxFacilities,
                    maxEquipment: null, maxStorageMB: null,
                },
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    action: 'TENANT_UPDATE',
                    beforeAfter: expect.objectContaining({
                        before: expect.objectContaining({ plan: 'free' }),
                        after: expect.objectContaining({ plan: 'team' }),
                    }),
                }),
            }));
            expect(invalidateUserCacheMock.mock.calls.map(([id]) => id)).toEqual(['u-1', 'u-2']);

            // The tenant, at the Free ceiling (3 users / 1 facility), can now add a 4th user and a 2nd facility.
            const row = (mockPrisma.company.update.mock.calls[0][0] as { data: Record<string, unknown> }).data;
            const limits = await new PlanService().getEffectiveLimits('t-1', {
                company: { findUnique: vi.fn().mockResolvedValue({
                    plan: row.plan, maxUsers: row.maxUsers, maxFacilities: row.maxFacilities,
                    features: null, subscriptionEndDate: null, trialEndsAt: null, status: 'active',
                }) },
            });
            expect(limits.maxUsers).toBeGreaterThan(PLAN_DEFINITIONS.free.maxUsers);
            expect(limits.maxFacilities).toBeGreaterThan(PLAN_DEFINITIONS.free.maxFacilities);
        });

        it('explicit limits in the request win per field', async () => {
            await patch({ plan: 'pro', maxUsers: 40 });

            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' },
                data: { plan: 'pro', maxUsers: 40, maxFacilities: PLAN_DEFINITIONS.pro.maxFacilities, maxEquipment: null, maxStorageMB: null },
            });
        });

        it('a plan change resets equipment and storage overrides to the plan default unless the request sets them', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'basic', maxEquipment: 5000, maxStorageMB: 20480, taxId: null });
            mockPrisma.company.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
                id: 't-1', status: 'active', isActive: true, taxId: null, ...data,
            }));
            const res = createMockRes();
            await handler(buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body: { plan: 'pro', maxStorageMB: 60000 } }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' },
                data: expect.objectContaining({ plan: 'pro', maxEquipment: null, maxStorageMB: 60000 }),
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    beforeAfter: {
                        // Tax numbers never reach the audit row (item 5), even when empty.
                        before: { plan: 'basic', maxEquipment: 5000, maxStorageMB: 20480, taxId: '[REDACTED]', taxNumberDigest: null },
                        after: expect.objectContaining({ plan: 'pro', maxEquipment: null, maxStorageMB: 60000, taxId: '[REDACTED]' }),
                    },
                }),
            }));
        });

        it('keeps equipment and storage overrides when the plan does not change', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'pro', maxEquipment: 5000, maxStorageMB: 20480, taxId: null });
            mockPrisma.company.update.mockResolvedValue({ id: 't-1', plan: 'pro' });
            const res = createMockRes();
            await handler(buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body: { plan: 'pro', name: 'Renamed' } }), res);

            expect(mockPrisma.company.update).toHaveBeenCalledWith({ where: { id: 't-1' }, data: { plan: 'pro', name: 'Renamed' } });
        });

        it.each([
            ['plan unchanged', { plan: 'free' }],
            ['no plan in the request', { name: 'Renamed' }],
        ])('%s: no subscription change, no limit change, no cache bump', async (_label, body) => {
            await patch(body, 'free');

            expect(applyPlanChangeMock).not.toHaveBeenCalled();
            expect(mockPrisma.user.findMany).not.toHaveBeenCalled();
            expect(invalidateUserCacheMock).not.toHaveBeenCalled();
            expect(mockPrisma.company.update).toHaveBeenCalledWith({ where: { id: 't-1' }, data: body });
        });

        it('any plan -> free resets the limits to the Free table', async () => {
            await patch({ plan: 'free' }, 'enterprise');

            expect(applyPlanChangeMock).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({ fromPlan: 'enterprise', toPlan: 'free' }));
            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' },
                data: { plan: 'free', maxUsers: 3, maxFacilities: 1, maxEquipment: null, maxStorageMB: null },
            });
        });

        it('rolls back and does not bump caches when the subscription cannot be aligned', async () => {
            applyPlanChangeMock.mockRejectedValue(new Error('SUBSCRIPTION_CONFLICT'));

            const res = await patch({ plan: 'team' });

            expect(res.statusCode).toBe(500);
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(invalidateUserCacheMock).not.toHaveBeenCalled();
        });
    });

    describe('tenant equipment, storage and tax number overrides', () => {
        it('logs only the error name and code when a tax number write fails (D-10)', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'pro', maxEquipment: null, maxStorageMB: null, taxId: null });
            mockPrisma.company.update.mockRejectedValue(Object.assign(new Error('Invalid value 1234567890 for taxId'), { code: 'P2000' }));
            const res = createMockRes();

            await runRoute('patch', '/tenants/:id', buildAdminReq({
                method: 'PATCH', params: { id: 't-1' }, body: { taxId: '1234567890' },
            }), res);

            expect(res.statusCode).toBe(500);
            expect(mockLogger.error).toHaveBeenCalledWith('Update tenant error', { errorName: 'Error', errorCode: 'P2000' });
            expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('1234567890');
        });

        it('PATCH stores normalized overrides, clears with null/empty and audits before/after', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'pro', maxEquipment: null, maxStorageMB: null, taxId: 'OLD12345' });
            mockPrisma.company.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
                id: 't-1', plan: 'pro', status: 'active', isActive: true, maxStorageMB: null, ...data,
            }));
            const res = createMockRes();

            await runRoute('patch', '/tenants/:id', buildAdminReq({
                method: 'PATCH', params: { id: 't-1' }, body: { maxEquipment: 12000, taxId: ' tr-123.456 78/90 ' },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' }, data: { maxEquipment: 12000, taxId: '1234567890' },
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    beforeAfter: {
                        // D-11: the value stays out, but a change of number leaves a trace.
                        before: { plan: 'pro', maxEquipment: null, maxStorageMB: null, taxId: '[REDACTED]', taxNumberDigest: taxIdDigest('OLD12345') },
                        after: expect.objectContaining({
                            maxEquipment: 12000, maxStorageMB: null, taxId: '[REDACTED]', taxNumberDigest: taxIdDigest('1234567890'),
                        }),
                    },
                }),
            }));
            expect(taxIdDigest('OLD12345')).not.toBe(taxIdDigest('1234567890'));
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toMatch(/OLD12345|1234567890|tr-123/);

            vi.mocked(mockPrisma.company.update).mockClear();
            await runRoute('patch', '/tenants/:id', buildAdminReq({
                method: 'PATCH', params: { id: 't-1' }, body: { maxEquipment: null, maxStorageMB: null, taxId: '' },
            }), createMockRes());
            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' }, data: { maxEquipment: null, maxStorageMB: null, taxId: null },
            });
        });

        it.each([
            [{ maxEquipment: 0 }],
            [{ maxEquipment: 1_000_001 }],
            [{ maxEquipment: 2.5 }],
            [{ maxEquipment: '100' }],
            [{ maxStorageMB: 0 }],
            [{ maxStorageMB: 10_485_761 }],
            [{ taxId: '1234' }],
            [{ taxId: '12345_678' }],
            [{ taxId: 'A'.repeat(21) }],
            [{ taxId: 1234567890 }],
        ])('PATCH refuses %j with INVALID_TENANT_UPDATE and writes nothing', async (body) => {
            const res = createMockRes();

            await runRoute('patch', '/tenants/:id', buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_TENANT_UPDATE');
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expectFailureAudit('TENANT_UPDATE', 'INVALID_TENANT_UPDATE');
        });

        it('PATCH accepts the range limits 1 and 1,000,000 / 10,485,760', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'pro', maxEquipment: null, maxStorageMB: null, taxId: null });
            mockPrisma.company.update.mockResolvedValue({ id: 't-1', plan: 'pro' });
            for (const body of [{ maxEquipment: 1, maxStorageMB: 1 }, { maxEquipment: 1_000_000, maxStorageMB: 10_485_760 }]) {
                const res = createMockRes();
                await runRoute('patch', '/tenants/:id', buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body }), res);
                expect(res.statusCode).toBe(200);
            }
        });

        it('POST /tenants stores the overrides and the normalized tax number, and refuses invalid ones', async () => {
            mockPrisma.company.findUnique.mockResolvedValue(null);
            const createCompany = vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'c-1', ...data }));
            mockPrisma.$transaction.mockImplementation(async (fn: Function) => fn({
                company: { create: createCompany },
                rank: { createMany: vi.fn() },
                facilityType: { createMany: vi.fn() },
                maintenanceType: { createMany: vi.fn() },
                user: { create: vi.fn() },
                adminAuditLog: { create: mockPrisma.adminAuditLog.create },
            }));
            const handler = getHandler('post', '/tenants');

            const res = createMockRes();
            await handler(buildAdminReq({
                method: 'POST',
                body: { name: 'Fleet Corp', subdomain: 'fleet-corp', plan: 'pro', maxEquipment: 15000, maxStorageMB: 81920, taxId: '123 456 7890' },
            }), res);

            expect(res.statusCode).toBe(201);
            expect(createCompany).toHaveBeenCalledWith({
                data: expect.objectContaining({ maxEquipment: 15000, maxStorageMB: 81920, taxId: '1234567890' }),
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    beforeAfter: expect.objectContaining({
                        after: expect.objectContaining({ maxEquipment: 15000, maxStorageMB: 81920, taxId: '[REDACTED]' }),
                    }),
                }),
            }));

            createCompany.mockClear();
            for (const body of [{ maxEquipment: 0 }, { maxStorageMB: 10_485_761 }, { taxId: 'x' }]) {
                const refused = createMockRes();
                await handler(buildAdminReq({ method: 'POST', body: { name: 'Fleet Corp', subdomain: 'fleet-corp', ...body } }), refused);
                expect(refused.statusCode).toBe(400);
            }
            expect(createCompany).not.toHaveBeenCalled();
        });

        it('GET /tenants and /tenants/:id return the effective limits and the live equipment count', async () => {
            const row = {
                id: 't-1', plan: 'pro', maxUsers: 30, maxFacilities: 3, maxEquipment: null, maxStorageMB: 80000, taxId: '1234567890',
                _count: { users: 4, facilities: 2, workOrders: 0, parts: 321 }, tenantDomains: [],
            };
            mockPrisma.company.findMany.mockResolvedValue([row]);
            mockPrisma.company.findUnique.mockResolvedValue(row);
            const expected = {
                taxId: '1234567890', maxEquipment: null, maxStorageMB: 80000, _count: expect.objectContaining({ parts: 321 }),
                effectiveLimits: {
                    maxUsers: 30, maxFacilities: 999, maxEquipment: PLAN_DEFINITIONS.pro.maxEquipment, maxStorageMB: 80000,
                },
            };

            const list = createMockRes();
            await getHandler('get', '/tenants')(buildAdminReq({ method: 'GET', query: {} }), list);
            expect(list.body.data[0]).toMatchObject(expected);
            expect(mockPrisma.company.findMany.mock.calls[0][0].include._count.select.parts).toEqual({ where: { deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } } });

            const detail = createMockRes();
            await getHandler('get', '/tenants/:id')(buildAdminReq({ method: 'GET', params: { id: 't-1' } }), detail);
            expect(detail.body.data).toMatchObject(expected);
            expect(mockPrisma.company.findUnique.mock.calls[0][0].include._count.select.parts).toEqual({ where: { deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null } } } });
        });
    });

    describe('evaluation plan code is reserved for the Fleet Pilot action', () => {
        it('PATCH refuses to move a tenant onto evaluation and changes nothing', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'free' });
            const res = createMockRes();

            await getHandler('patch', '/tenants/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body: { plan: 'evaluation' } }),
                res,
            );

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({ success: false, error: expect.objectContaining({ code: 'FLEET_PILOT_PLAN_NOT_ALLOWED' }) });
            expect(applyPlanChangeMock).not.toHaveBeenCalled();
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(invalidateUserCacheMock).not.toHaveBeenCalled();
            expectFailureAudit('TENANT_UPDATE', 'FLEET_PILOT_PLAN_NOT_ALLOWED');
        });

        it.each([
            [{ plan: 'Evaluation' }],
            [{ plan: 'evaluation ' }],
            [{ maxUsers: 0 }],
            [{ status: 'expired' }],
        ])('PATCH validates the body %j and audits the refusal', async (body) => {
            const res = createMockRes();

            await runRoute('patch', '/tenants/:id', buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({ success: false, error: { code: 'INVALID_TENANT_UPDATE', message: expect.any(String) } });
            expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expectFailureAudit('TENANT_UPDATE', 'INVALID_TENANT_UPDATE');
        });

        it.each([
            [{ trialEndsAt: '2099-01-01T00:00:00.000Z' }],
            [{ subscriptionEndDate: '2099-01-01T00:00:00.000Z' }],
            [{ status: 'active' }],
            [{ plan: 'pro', status: 'active' }],
        ])('PATCH refuses %j on a Fleet Pilot workspace and audits it', async (body) => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'evaluation' });
            const res = createMockRes();

            await runRoute('patch', '/tenants/:id', buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('FLEET_PILOT_DATES_LOCKED');
            expect(applyPlanChangeMock).not.toHaveBeenCalled();
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expectFailureAudit('TENANT_UPDATE', 'FLEET_PILOT_DATES_LOCKED');
        });

        it('PATCH still edits status and dates of a tenant that is not on the Fleet Pilot', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'basic' });
            mockPrisma.company.update.mockResolvedValue({ id: 't-1', plan: 'basic', status: 'active', isActive: true });
            const res = createMockRes();

            await runRoute('patch', '/tenants/:id', buildAdminReq({
                method: 'PATCH', params: { id: 't-1' }, body: { status: 'active', subscriptionEndDate: '2099-01-01T00:00:00.000Z' },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.update).toHaveBeenCalledWith(expect.objectContaining({
                data: { status: 'active', subscriptionEndDate: '2099-01-01T00:00:00.000Z' },
            }));
        });

        it('PATCH answers 409 TENANT_SUSPENDED when a plan change would lift a suspension', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'evaluation' });
            applyPlanChangeMock.mockRejectedValue(new SubscriptionLifecycleError('TENANT_SUSPENDED'));
            const res = createMockRes();

            await getHandler('patch', '/tenants/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body: { plan: 'pro' } }),
                res,
            );

            expect(res.statusCode).toBe(409);
            expect(res.body).toEqual({ success: false, error: { code: 'TENANT_SUSPENDED', message: expect.any(String) } });
            expect(mockPrisma.company.update).not.toHaveBeenCalled();
            expect(invalidateUserCacheMock).not.toHaveBeenCalled();
            expectFailureAudit('TENANT_UPDATE', 'TENANT_SUSPENDED');
        });

        it('PATCH fails closed when the refusal cannot be audited', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'free' });
            mockPrisma.adminAuditLog.create.mockRejectedValue(new Error('audit down'));
            const res = createMockRes();

            await getHandler('patch', '/tenants/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body: { plan: 'evaluation' } }),
                res,
            );

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        });

        it('PATCH still edits a tenant that is already on evaluation', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ plan: 'evaluation' });
            mockPrisma.company.update.mockResolvedValue({ id: 't-1', plan: 'evaluation', status: 'trial', isActive: true });
            const res = createMockRes();

            await getHandler('patch', '/tenants/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: 't-1' }, body: { plan: 'evaluation', name: 'Renamed' } }),
                res,
            );

            expect(res.statusCode).toBe(200);
            expect(applyPlanChangeMock).not.toHaveBeenCalled();
        });

        it('POST /tenants refuses to create a tenant on evaluation', async () => {
            const res = createMockRes();

            await getHandler('post', '/tenants')(
                buildAdminReq({ method: 'POST', body: { name: 'Pilot Corp', plan: 'evaluation' } }),
                res,
            );

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('FLEET_PILOT_PLAN_NOT_ALLOWED');
            expect(mockPrisma.company.create).not.toHaveBeenCalled();
            expectFailureAudit('TENANT_CREATE', 'FLEET_PILOT_PLAN_NOT_ALLOWED');
        });
    });

    describe('POST /tenants/:id/fleet-pilot', () => {
        const companyId = '11111111-1111-4111-8111-111111111111';
        const trialStartedAt = new Date('2026-12-05T10:00:00.000Z');
        const trialEndsAt = new Date('2027-01-04T10:00:00.000Z');

        async function startPilot(body: unknown, adminUser: Record<string, unknown> = MOCK_ADMIN_USER) {
            const req = buildAdminReq({ method: 'POST', params: { id: companyId }, body, adminUser });
            const res = createMockRes();
            await runRoute('post', '/tenants/:id/fleet-pilot', req, res);
            return res;
        }

        beforeEach(() => {
            startFleetPilotMock.mockResolvedValue({
                subscription: { id: 'subscription-1', status: 'TRIALING', trialStartedAt, trialEndsAt },
                company: {
                    id: companyId, plan: 'evaluation', status: 'trial', maxFacilities: 999, maxUsers: 25,
                    maxEquipment: null, maxStorageMB: null, taxId: '1234567890',
                },
            });
        });

        it('starts the pilot in one transaction, audits before/after and refreshes cached sessions', async () => {
            mockPrisma.user.findMany.mockResolvedValue([{ id: 'u-1' }]);

            const res = await startPilot({ taxId: ' 123.456-78/90 ' });

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual({
                success: true,
                data: {
                    id: companyId, plan: 'evaluation', status: 'trial', maxFacilities: 999, maxUsers: 25,
                    maxEquipment: null, maxStorageMB: null, taxId: '1234567890',
                    trialStartedAt: trialStartedAt.toISOString(), trialEndsAt: trialEndsAt.toISOString(),
                },
            });
            expect(startFleetPilotMock).toHaveBeenCalledWith(mockPrisma, {
                companyId, adminId: 'admin-1', taxId: '1234567890', now: expect.any(Date),
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    action: 'FLEET_PILOT_START',
                    beforeAfter: expect.objectContaining({
                        before: { plan: 'free', status: 'active' },
                        after: expect.objectContaining({
                            plan: 'evaluation', status: 'trial', maxFacilities: 999, maxUsers: 25,
                            maxEquipment: null, maxStorageMB: null, taxId: '[REDACTED]',
                        }),
                    }),
                    metadata: expect.objectContaining({
                        target: expect.objectContaining({ metadata: { taxNumberDigest: taxIdDigest('1234567890') } }),
                    }),
                }),
            }));
            expect(mockPrisma.user.findMany).toHaveBeenCalledWith({ where: { companyId }, select: { id: true } });
            expect(invalidateUserCacheMock.mock.calls.map(([id]) => id)).toEqual(['u-1']);
        });

        it.each([
            [{ taxId: '1234' }],
            [{ taxId: 'A'.repeat(21) }],
            [{ taxId: '12345_678' }],
            [{ taxId: '' }],
            [{ taxId: null }],
            [{ taxId: 1234567890 }],
            [{ taxId: '1234567890', vesselCount: 4 }],
            [{ vesselCount: 4 }],
            [{}],
            [['1234567890']],
        ])('rejects the body %j before any lifecycle call', async (body) => {
            const res = await startPilot(body);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({ success: false, error: expect.objectContaining({ code: 'INVALID_FLEET_PILOT_REQUEST' }) });
            expect(startFleetPilotMock).not.toHaveBeenCalled();
            expectFailureAudit('FLEET_PILOT_START', 'INVALID_FLEET_PILOT_REQUEST');
        });

        it('rejects a non-UUID tenant id', async () => {
            const req = buildAdminReq({ method: 'POST', params: { id: 'not-a-uuid' }, body: { taxId: '1234567890' } });
            const res = createMockRes();
            await runRoute('post', '/tenants/:id/fleet-pilot', req, res);
            expect(res.statusCode).toBe(400);
            expect(startFleetPilotMock).not.toHaveBeenCalled();
        });

        it.each([AdminRole.PLATFORM_ADMIN, AdminRole.PLATFORM_SUPPORT])('is super-admin only: %s gets an audited 403', async (role) => {
            const res = await startPilot({ taxId: '1234567890' }, { ...MOCK_ADMIN_USER, role });

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
            expect(startFleetPilotMock).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ action: 'FLEET_PILOT_START' }),
            }));
        });

        it.each([
            ['FLEET_PILOT_ALREADY_USED', 409],
            ['FLEET_PILOT_TAX_ID_USED', 409],
            ['FLEET_PILOT_TAX_ID_MISMATCH', 409],
            ['FLEET_PILOT_NOT_ELIGIBLE', 409],
            ['FLEET_PILOT_STATE_CONFLICT', 409],
            ['SUBSCRIPTION_NOT_FOUND', 409],
            ['COMPANY_NOT_FOUND', 404],
            ['INVALID_FLEET_PILOT_INPUT', 400],
            ['FLEET_PILOT_LOCK_UNAVAILABLE', 500],
        ])('maps lifecycle error %s to HTTP %i with the error contract and a failure audit', async (code, status) => {
            startFleetPilotMock.mockRejectedValue(new SubscriptionLifecycleError(code));

            const res = await startPilot({ taxId: '1234567890' });

            expect(res.statusCode).toBe(status);
            expect(res.body).toEqual({ success: false, error: { code, message: expect.any(String) } });
            expect(invalidateUserCacheMock).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalled();
        });

        it('treats a unique-marker race as already used and hides unknown errors', async () => {
            const { Prisma } = await import('@prisma/client');
            startFleetPilotMock.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }));
            const raced = await startPilot({ taxId: '1234567890' });
            expect(raced.statusCode).toBe(409);
            expect(raced.body.error.code).toBe('FLEET_PILOT_ALREADY_USED');

            startFleetPilotMock.mockRejectedValue(new Error('boom'));
            const failed = await startPilot({ taxId: '1234567890' });
            expect(failed.statusCode).toBe(500);
            expect(failed.body.error).toEqual({ code: 'FLEET_PILOT_START_FAILED', message: 'The Fleet Pilot could not be started.' });
        });

        it('fails closed when the audit row cannot be written', async () => {
            mockPrisma.adminAuditLog.create.mockRejectedValue(new Error('audit down'));

            const res = await startPilot({ taxId: '1234567890' });

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(invalidateUserCacheMock).not.toHaveBeenCalled();
        });
    });

    // ==========================================
    // POST /tenants/:id/suspend
    // ==========================================
    describe('POST /tenants/:id/suspend', () => {
        const handler = getHandler('post', '/tenants/:id/suspend');

        it('should suspend a tenant with reason', async () => {
            const suspendedTenant = {
                id: 't-1',
                name: 'Suspended Corp',
                status: 'suspended',
                isActive: false,
                suspendedAt: new Date(),
                suspendedReason: 'Non-payment'};
            mockPrisma.company.update.mockResolvedValue(suspendedTenant);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: { reason: 'Non-payment' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.status).toBe('suspended');
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 't-1' },
                    data: expect.objectContaining({
                        status: 'suspended',
                        isActive: false,
                        suspendedReason: 'Non-payment'})})
            );
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'TENANT_SUSPEND',
                        metadata: expect.objectContaining({
                            target: expect.objectContaining({
                                metadata: { reasonProvided: true },
                            }),
                        })})})
            );
        });

        it('should suspend a tenant with default reason when none provided', async () => {
            mockPrisma.company.update.mockResolvedValue({
                id: 't-1',
                name: 'Corp',
                status: 'suspended'});

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        suspendedReason: 'Suspended by platform admin'})})
            );
        });

        it('should return 500 on database error during suspend', async () => {
            mockPrisma.company.update.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to suspend tenant');
        });
    });

    // ==========================================
    // POST /tenants/:id/activate
    // ==========================================
    describe('POST /tenants/:id/activate', () => {
        const handler = getHandler('post', '/tenants/:id/activate');

        it('resumes a suspended running Fleet Pilot as a trial, not as active', async () => {
            mockPrisma.subscription.findFirst.mockResolvedValueOnce({ status: 'TRIALING' });
            mockPrisma.company.update.mockResolvedValueOnce({ id: 't-1', status: 'trial', isActive: true });
            const res = createMockRes();

            await handler(buildAdminReq({ method: 'POST', params: { id: 't-1' }, body: {} }), res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.subscription.findFirst).toHaveBeenCalledWith({ where: { companyId: 't-1' }, select: { status: true } });
            expect(mockPrisma.company.update).toHaveBeenCalledWith({
                where: { id: 't-1' },
                data: { status: 'trial', isActive: true, suspendedAt: null, suspendedReason: null },
            });
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).toContain('"after":{"status":"trial","isActive":true}');
        });

        it('should activate a suspended tenant', async () => {
            const activatedTenant = {
                id: 't-1',
                name: 'Reactivated Corp',
                status: 'active',
                isActive: true,
                suspendedAt: null,
                suspendedReason: null};
            mockPrisma.company.update.mockResolvedValue(activatedTenant);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.status).toBe('active');
            expect(res.body.data.isActive).toBe(true);
            expect(mockPrisma.company.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 't-1' },
                    data: {
                        status: 'active',
                        isActive: true,
                        suspendedAt: null,
                        suspendedReason: null}})
            );
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'TENANT_ACTIVATE'})})
            );
        });

        it('should return 500 on database error during activation', async () => {
            mockPrisma.company.update.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to activate tenant');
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
                body: { confirmPassword: 'admin-password', reason: 'Ticket 42: pump alarm' },
                ...overrides});
        }

        beforeEach(() => {
            handoffMocks.issueImpersonationHandoff.mockReset();
            handoffMocks.issueImpersonationHandoff.mockResolvedValue({ code: 'one-time-code', expiresAt: new Date('2026-11-06T12:01:00.000Z') });
        });

        const company = { id: 't-1', name: 'Acme Corp', subdomain: 'acme' };
        const targetUser = {
            id: 'tenant-admin-1',
            email: 'admin@acme.com',
            name: 'Acme Admin',
            role: 'ADMIN',
            companyId: 't-1',
            isActive: true,
            rank: null};

        it('returns a one-time tenant-app handoff instead of a token', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw', securityVersion: 4 });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue(company);
            mockPrisma.user.findFirst.mockResolvedValue(targetUser);

            const req = buildImpersonateReq({ params: { id: 't-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data.token).toBeUndefined();
            expect(res.body.data.url).toBe('https://app.test-platform.com/impersonate#code=one-time-code');
            expect(res.body.data.user).toMatchObject({ id: 'tenant-admin-1', email: 'admin@acme.com', companyName: 'Acme Corp' });
            expect(res.body.data.subdomain).toBe('acme');
            expect(res.body.data.expiresIn).toBe('15m');
            expect(handoffMocks.issueImpersonationHandoff).toHaveBeenCalledWith(expect.objectContaining({
                godSecurityVersion: 4,
                companyId: 't-1',
                user: expect.objectContaining({ id: 'tenant-admin-1', role: 'ADMIN' }),
            }));
            expect(mockJwt.sign).not.toHaveBeenCalled();
            expect(mockPrisma.godAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'IMPERSONATE',
                        targetUserId: 'tenant-admin-1',
                        description: expect.stringContaining('Reason: Ticket 42: pump alarm'),
                        metadata: expect.objectContaining({ reason: 'Ticket 42: pump alarm' })})})
            );
            // D-9: issuing a code is not access; the tenant row is written when the code is exchanged.
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
        });

        it.each([undefined, '', '  ab ', 'x'.repeat(501), 42])('requires a 3-500 character reason (%s) before checking the password', async (reason) => {
            const req = buildImpersonateReq({ params: { id: 't-1' }, body: { confirmPassword: 'admin-password', reason } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('IMPERSONATE_REASON_REQUIRED');
            expect(mockBcrypt.compare).not.toHaveBeenCalled();
            expect(handoffMocks.issueImpersonationHandoff).not.toHaveBeenCalled();
        });

        it('lets any role holding tenant.impersonate (SUPER_ADMIN) impersonate', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw', securityVersion: 1 });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue(company);
            mockPrisma.user.findFirst.mockResolvedValue(targetUser);

            // Default MOCK_ADMIN_USER is SUPER_ADMIN; the route gate is the permission matrix.
            const req = buildAdminReq({ method: 'POST', params: { id: 't-1' }, body: { confirmPassword: 'pw', reason: 'Ticket 42' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.url).toContain('#code=');
        });

        it('returns 503 when the handoff store is unavailable', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw', securityVersion: 1 });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue(company);
            mockPrisma.user.findFirst.mockResolvedValue(targetUser);
            handoffMocks.issueImpersonationHandoff.mockRejectedValueOnce(new handoffMocks.ImpersonationHandoffUnavailableError());

            const req = buildImpersonateReq({ params: { id: 't-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body.error.code).toBe('IMPERSONATE_HANDOFF_UNAVAILABLE');
        });

        it('should return 400 when confirmPassword missing', async () => {
            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                adminUser: { ...MOCK_ADMIN_USER, role: 'PLATFORM_ADMIN' },
                body: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('IMPERSONATE_PASSWORD_REQUIRED');
        });

        it('should return 403 when password verification fails', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(false);

            const req = buildImpersonateReq({ params: { id: 't-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('IMPERSONATE_PASSWORD_INVALID');
            // Should log failed re-auth attempt
            expect(mockPrisma.godAuditLog.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        action: 'IMPERSONATE_FAILED'})})
            );
            // No access happened, so the tenant log records none.
            expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
        });

        it('should return 404 when company not found', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue(null);

            const req = buildImpersonateReq({ params: { id: 'nonexistent' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('TENANT_NOT_FOUND');
        });

        it('should return 404 when no active admin found for tenant', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockResolvedValue({ id: 't-1', name: 'Corp' });
            mockPrisma.user.findFirst.mockResolvedValue(null);

            const req = buildImpersonateReq({ params: { id: 't-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('TENANT_ADMIN_NOT_FOUND');
        });

        it('should return 500 on internal error', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue({ passwordHash: 'hashed-admin-pw' });
            mockBcrypt.compare.mockResolvedValue(true);
            mockPrisma.company.findUnique.mockRejectedValue(new Error('DB error'));

            const req = buildImpersonateReq({ params: { id: 't-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('IMPERSONATE_FAILED');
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
            const req = createMockReq({ params: { id: 't-1' }, body: { domain: 'app.acme.com' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
        });

        it('should add a custom domain to a tenant', async () => {
            const company = { id: 't-1', name: 'Acme Corp' };
            mockPrisma.company.findUnique.mockResolvedValue(company);
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null); // domain not taken

            const createdDomain = {
                id: 'dom-1',
                domain: 'maintenance.acme.com',
                type: 'custom',
                isPrimary: false,
                verified: false,
                dnsChallenge: 'verify-abc123',
                companyId: 't-1'};
            mockPrisma.tenantDomain.create.mockResolvedValue(createdDomain);

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: { domain: 'maintenance.acme.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.domain).toBe('maintenance.acme.com');
            expect(res.body.data.verified).toBe(false);
            expect(res.body.instructions).toBeDefined();
            expect(res.body.instructions.record.type).toBe('CNAME');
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
            expect(res.body.error).toBe('Tenant not found');
        });

        it('should return 409 when domain is already registered', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: 't-1' });
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({ id: 'existing-dom', domain: 'taken.com' });

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: { domain: 'taken.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toBe('Domain already registered');
        });

        it('should return 500 on database error during domain creation', async () => {
            mockPrisma.company.findUnique.mockResolvedValue({ id: 't-1' });
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);
            mockPrisma.tenantDomain.create.mockRejectedValue(new Error('DB error'));

            const req = buildAdminReq({
                method: 'POST',
                params: { id: 't-1' },
                body: { domain: 'fail.example.com' }});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to add domain');
        });
    });

    describe('domain mutation audit atomicity', () => {
        beforeEach(() => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
        });

        afterEach(() => {
            delete process.env.ENABLE_CUSTOM_DOMAINS;
        });

        it('verifies a domain and persists the bounded audit in the same transaction', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-1', domain: 'maintenance.acme.com', companyId: 't-1', verified: false,
                company: { id: 't-1', isActive: true },
            });
            mockPrisma.tenantDomain.findFirst.mockResolvedValue({
                id: 'dom-1', companyId: 't-1', verified: true,
            });
            const req = buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-1' } });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    action: 'DOMAIN_VERIFY',
                    targetCompanyId: 't-1',
                    result: { outcome: 'success' },
                }),
            }));
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toContain('maintenance.acme.com');
        });

        it('requires the tenant-bound TXT ownership challenge before verification', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-2', domain: 'maintenance.acme.com', companyId: 't-1', verified: false,
                challengeHash: digestOwnershipChallenge('challenge-token', 't-1', 'maintenance.acme.com'),
                challengeExpiresAt: new Date(Date.now() + 60_000),
                company: { id: 't-1', isActive: true },
            });
            mockPrisma.tenantDomain.findFirst.mockResolvedValue({
                id: 'dom-2', companyId: 't-1', verified: true, status: 'OWNERSHIP_VERIFIED',
            });
            const req = buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-2' } });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockResolveTxt).toHaveBeenCalledWith('_neryth-challenge.maintenance.acme.com', expect.any(Function));
            expect(mockPrisma.tenantDomain.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ status: 'OWNERSHIP_VERIFIED' }),
            }));
        });

        it('fails closed before DNS verification when the ownership challenge has expired', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-expired', domain: 'maintenance.acme.com', companyId: 't-1', verified: false,
                challengeHash: digestOwnershipChallenge('challenge-token', 't-1', 'maintenance.acme.com'),
                challengeExpiresAt: new Date(Date.now() - 1_000),
                company: { id: 't-1', isActive: true },
            });
            const req = buildAdminReq({
                method: 'POST', params: { id: 't-1', domainId: 'dom-expired' },
            });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('OWNERSHIP_CHALLENGE_EXPIRED');
            expect(mockResolveCname).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    action: 'DOMAIN_VERIFY',
                    result: { outcome: 'failure', code: 'OWNERSHIP_CHALLENGE_EXPIRED' },
                }),
            }));
        });

        it('deletes a domain and persists the audit in the same transaction', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-1', domain: 'maintenance.acme.com', companyId: 't-1', verified: true, isPrimary: false,
            });
            const req = buildAdminReq({ method: 'DELETE', params: { id: 't-1', domainId: 'dom-1' } });
            const res = createMockRes();

            await getHandler('delete', '/tenants/:id/domains/:domainId')(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.tenantDomain.deleteMany).toHaveBeenCalledWith({
                where: { id: 'dom-1', companyId: 't-1' },
            });
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ action: 'DOMAIN_DELETE', targetCompanyId: 't-1' }),
            }));
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toContain('maintenance.acme.com');
        });

        it('does not commit a domain deletion when its audit write fails', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-1', companyId: 't-1', verified: true, isPrimary: false,
            });
            let committed = false;
            const tx = {
                tenantDomain: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
                adminAuditLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) },
            };
            mockPrisma.$transaction.mockImplementationOnce(async (callback: Function) => {
                const result = await callback(tx);
                committed = true;
                return result;
            });
            const res = createMockRes();

            await getHandler('delete', '/tenants/:id/domains/:domainId')(
                buildAdminReq({ method: 'DELETE', params: { id: 't-1', domainId: 'dom-1' } }),
                res,
            );

            expect(tx.tenantDomain.deleteMany).toHaveBeenCalledOnce();
            expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
            expect(committed).toBe(false);
            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        });
    });

    describe('admin user mutation audit atomicity', () => {
        it('creates an admin with a bounded audit and never records identity or credential material', async () => {
            mockPrisma.adminUser.findUnique.mockResolvedValue(null);
            mockPrisma.adminUser.create.mockResolvedValue({
                id: '22222222-2222-4222-8222-222222222222', email: 'new-admin@neryth.com', name: 'New Admin',
                role: 'PLATFORM_ADMIN', isActive: true, createdAt: new Date(),
            });
            const req = buildAdminReq({
                method: 'POST',
                body: { email: 'new-admin@neryth.com', name: 'New Admin', password: 'SecretPassword123', role: 'PLATFORM_ADMIN' },
            });
            const res = createMockRes();

            await getHandler('post', '/users')(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            const serializedAudit = JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls);
            expect(serializedAudit).toContain('ADMIN_USER_CREATE');
            expect(serializedAudit).not.toContain('new-admin@neryth.com');
            expect(serializedAudit).not.toContain('SecretPassword123');
            expect(serializedAudit).not.toContain('hashed-password');
        });

        it.each([
            ['patch', '/users/:id', 'ADMIN_USER_UPDATE', { role: 'PLATFORM_SUPPORT' }],
            ['post', '/users/:id/reset-password', 'ADMIN_USER_PASSWORD_RESET', { newPassword: 'AnotherSecret123' }],
            ['delete', '/users/:id', 'ADMIN_USER_DELETE', {}],
        ])('couples %s %s with %s audit', async (method, path, action, body) => {
            const targetId = '22222222-2222-4222-8222-222222222222';
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: targetId, email: 'target@neryth.com', role: 'PLATFORM_ADMIN', isActive: true,
            });
            mockPrisma.adminUser.update.mockResolvedValue({
                id: targetId,
                email: 'target@neryth.com',
                role: ('role' in body ? body.role : undefined) || 'PLATFORM_ADMIN',
                isActive: method !== 'delete',
                name: 'Target', lastLoginAt: null, createdAt: new Date(),
            });
            const req = buildAdminReq({ method: method.toUpperCase(), params: { id: targetId }, body });
            const res = createMockRes();

            await getHandler(method, path)(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ action, targetUserId: targetId }),
            }));
            const serializedAudit = JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls);
            expect(serializedAudit).not.toContain('target@neryth.com');
            expect(serializedAudit).not.toContain('AnotherSecret123');
            expect(serializedAudit).not.toContain('hashed-password');
        });

        it('does not commit a password reset when its audit write fails', async () => {
            const targetId = '22222222-2222-4222-8222-222222222222';
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: targetId, email: 'target@neryth.com', role: 'PLATFORM_ADMIN', isActive: true,
            });
            let committed = false;
            const tx = {
                adminUser: { update: vi.fn().mockResolvedValue({ id: targetId }) },
                adminSession: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
                adminAuditLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) },
            };
            mockPrisma.$transaction.mockImplementationOnce(async (callback: Function) => {
                const result = await callback(tx);
                committed = true;
                return result;
            });
            const res = createMockRes();

            await getHandler('post', '/users/:id/reset-password')(
                buildAdminReq({
                    method: 'POST', params: { id: targetId }, body: { newPassword: 'AnotherSecret123' },
                }),
                res,
            );

            expect(tx.adminUser.update).toHaveBeenCalledOnce();
            expect(tx.adminSession.updateMany).toHaveBeenCalledOnce();
            expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
            expect(committed).toBe(false);
            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        });

        it('rotates the credential epoch and revokes every live session in the audited reset transaction', async () => {
            const targetId = '22222222-2222-4222-8222-222222222222';
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: targetId, email: 'target@neryth.com', role: 'PLATFORM_ADMIN', isActive: true,
            });
            mockPrisma.adminSession.updateMany.mockResolvedValue({ count: 3 });
            const res = createMockRes();

            await getHandler('post', '/users/:id/reset-password')(
                buildAdminReq({
                    method: 'POST', params: { id: targetId }, body: { newPassword: 'AnotherSecret123' },
                }),
                res,
            );

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.adminUser.update).toHaveBeenCalledWith({
                where: { id: targetId },
                data: {
                    passwordHash: 'hashed-password',
                    passwordChangedAt: expect.any(Date),
                    securityVersion: { increment: 1 },
                },
            });
            expect(mockPrisma.adminSession.updateMany).toHaveBeenCalledWith({
                where: { adminUserId: targetId, revokedAt: null },
                data: {
                    revokedAt: expect.any(Date),
                    revokeReason: 'password_reset',
                },
            });
            const passwordChangedAt = mockPrisma.adminUser.update.mock.calls.at(-1)?.[0].data.passwordChangedAt;
            const revokedAt = mockPrisma.adminSession.updateMany.mock.calls.at(-1)?.[0].data.revokedAt;
            expect(revokedAt).toBe(passwordChangedAt);
        });
    });

    describe('adversarial admin mutation failures', () => {
        const targetId = '22222222-2222-4222-8222-222222222222';

        beforeEach(() => {
            process.env.ENABLE_CUSTOM_DOMAINS = 'true';
        });

        afterEach(() => {
            delete process.env.ENABLE_CUSTOM_DOMAINS;
        });

        it('audits an already-verified domain without mutating it or recording the hostname', async () => {
            const hostname = 'private-vessel.example.test';
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-verified', domain: hostname, companyId: 't-1', verified: true,
                company: { id: 't-1', isActive: true },
            });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(
                buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-verified' } }),
                res,
            );

            expect(res.statusCode).toBe(200);
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.tenantDomain.updateMany).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    action: 'DOMAIN_VERIFY',
                    result: { outcome: 'success' },
                }),
            }));
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toContain(hostname);
        });

        it('does not expose success when a no-op domain verification cannot be audited', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-verified', domain: 'private-vessel.example.test', companyId: 't-1', verified: true,
                company: { id: 't-1', isActive: true },
            });
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(
                buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-verified' } }),
                res,
            );

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('fails closed when DNS denial auditing is unavailable and redacts the hostname', async () => {
            const hostname = 'private-vessel.example.test';
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-unverified', domain: hostname, companyId: 't-1', verified: false,
                company: { id: 't-1', isActive: true },
            });
            mockResolveCname.mockImplementationOnce((_domain, callback) => {
                callback(null, ['attacker-controlled.example.test']);
            });
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(
                buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-unverified' } }),
                res,
            );

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toContain(hostname);
        });

        it('rolls domain verification back when its success audit cannot be persisted', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-unverified', domain: 'private-vessel.example.test', companyId: 't-1', verified: false,
                company: { id: 't-1', isActive: true },
            });
            let committed = false;
            const tx = {
                tenantDomain: {
                    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
                    findFirst: vi.fn().mockResolvedValue({ id: 'dom-unverified', companyId: 't-1', verified: true }),
                },
                adminAuditLog: { create: vi.fn().mockRejectedValue(new Error('audit unavailable')) },
            };
            mockPrisma.$transaction.mockImplementationOnce(async (callback: (client: typeof tx) => unknown) => {
                const result = await callback(tx);
                committed = true;
                return result;
            });
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(
                buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-unverified' } }),
                res,
            );

            expect(tx.tenantDomain.updateMany).toHaveBeenCalledOnce();
            expect(tx.adminAuditLog.create).toHaveBeenCalledOnce();
            expect(committed).toBe(false);
            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        });

        it('fails closed when a missing domain denial cannot be audited', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const res = createMockRes();

            await getHandler('delete', '/tenants/:id/domains/:domainId')(
                buildAdminReq({ method: 'DELETE', params: { id: 't-1', domainId: 'dom-missing' } }),
                res,
            );

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        });

        it('fails closed before DNS lookup when a domain belongs to another tenant and denial auditing fails', async () => {
            mockPrisma.tenantDomain.findUnique.mockResolvedValue({
                id: 'dom-cross-tenant', domain: 'private-other-tenant.example.test',
                companyId: 'other-tenant', verified: false,
                company: { id: 'other-tenant', isActive: true },
            });
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const res = createMockRes();

            await getHandler('post', '/tenants/:id/domains/:domainId/verify')(
                buildAdminReq({ method: 'POST', params: { id: 't-1', domainId: 'dom-cross-tenant' } }),
                res,
            );

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(mockResolveCname).not.toHaveBeenCalled();
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls))
                .not.toContain('private-other-tenant.example.test');
        });

        it('audits duplicate admin denial without recording identity or credential material', async () => {
            const email = 'private-admin@example.test';
            const password = 'SecretPassword123';
            mockPrisma.adminUser.findUnique.mockResolvedValue({ id: targetId, email });
            const res = createMockRes();

            await getHandler('post', '/users')(
                buildAdminReq({
                    method: 'POST',
                    body: { email, name: 'Private Admin', password, role: 'PLATFORM_ADMIN' },
                }),
                res,
            );

            expect(res.statusCode).toBe(409);
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            const auditJson = JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls);
            expect(auditJson).toContain('EMAIL_EXISTS');
            expect(auditJson).not.toContain(email);
            expect(auditJson).not.toContain(password);
            expect(auditJson).not.toContain('Private Admin');
        });

        it.each([
            [{ role: 'PLATFORM_SUPPORT' }, 'role'],
            [{ isActive: false }, 'isActive'],
        ])('audits self-modification denial for %s without entering a mutation transaction', async (body, changedField) => {
            const res = createMockRes();

            await getHandler('patch', '/users/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: MOCK_ADMIN_USER.id }, body }),
                res,
            );

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('CANNOT_MODIFY_SELF');
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(mockPrisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    action: 'ADMIN_USER_UPDATE',
                    result: { outcome: 'failure', code: 'CANNOT_MODIFY_SELF' },
                    metadata: expect.objectContaining({
                        target: expect.objectContaining({ metadata: { changedFields: [changedField] } }),
                    }),
                }),
            }));
        });

        it('fails closed when a missing-admin update denial cannot be audited or leak the proposed name', async () => {
            const proposedName = 'Private Proposed Name';
            mockPrisma.adminUser.findUnique.mockResolvedValue(null);
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const res = createMockRes();

            await getHandler('patch', '/users/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: targetId }, body: { name: proposedName } }),
                res,
            );

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(mockPrisma.$transaction).not.toHaveBeenCalled();
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toContain(proposedName);
        });

        it('returns audit-unavailable when both an admin update and its failure audit fail', async () => {
            const proposedName = 'Private Proposed Name';
            mockPrisma.adminUser.findUnique.mockResolvedValue({
                id: targetId, email: 'private-admin@example.test', role: 'PLATFORM_ADMIN', isActive: true,
            });
            mockPrisma.adminUser.update.mockRejectedValueOnce(new Error('database unavailable'));
            mockPrisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
            const res = createMockRes();

            await getHandler('patch', '/users/:id')(
                buildAdminReq({ method: 'PATCH', params: { id: targetId }, body: { name: proposedName } }),
                res,
            );

            expect(mockPrisma.$transaction).toHaveBeenCalledOnce();
            expect(mockPrisma.adminUser.update).toHaveBeenCalledOnce();
            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(JSON.stringify(mockPrisma.adminAuditLog.create.mock.calls)).not.toContain(proposedName);
        });
    });

    // ==========================================
    // GET /audit-logs
    // ==========================================
    describe('GET /audit-logs', () => {
        const handler = getHandler('get', '/audit-logs');

        it('requires the security permission and caps the page size', async () => {
            expect((getHandlers('get', '/audit-logs')[0] as { permission?: string }).permission).toBe('security.read');
            mockPrisma.adminAuditLog.findMany.mockResolvedValue([]);
            mockPrisma.adminAuditLog.count.mockResolvedValue(0);
            const res = createMockRes();
            await handler(buildAdminReq({ method: 'GET', query: { page: '-3', pageSize: '100000' } }), res);
            expect(mockPrisma.adminAuditLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 100 }));
            expect(res.body.pageSize).toBe(100);
        });

        it('should return paginated audit logs', async () => {
            const logs = [
                {
                    id: 'log-1',
                    adminUserId: 'admin-1',
                    action: 'TENANT_CREATE',
                    description: 'Created tenant',
                    createdAt: new Date(),
                    adminUser: { id: 'admin-1', name: 'Admin', email: 'admin@platform.com' }},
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
                query: { companyId: 't-1', action: 'TENANT_SUSPEND' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockPrisma.adminAuditLog.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: {
                        targetCompanyId: 't-1',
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
