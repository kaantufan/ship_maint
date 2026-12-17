import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockReq, createMockRes, createMockNext, createMockUser } from '../__tests__/helpers';

// ─── Hoisted mocks ──────────────────────────────────────────────
const { mockPrisma, mockPlanService, mockBcrypt } = vi.hoisted(() => ({
    mockPrisma: {
        company: { findUnique: vi.fn() },
        tenantDomain: { findUnique: vi.fn() },
        activityLog: { create: vi.fn() },
        apiKey: {
            findFirst: vi.fn(),
            update: vi.fn().mockResolvedValue({}),
        },
    },
    mockPlanService: {
        canUseFeature: vi.fn(),
    },
    mockBcrypt: {
        compare: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

vi.mock('../services/apiKeyScope', () => ({
    companyIdFromApiKey: (rawKey: string) => rawKey.startsWith('gemi_') ? 'c-1' : null,
    prefixFromApiKey: (rawKey: string) => rawKey.startsWith('gemi_') ? 'gemi_abc1234' : null,
    normalizeApiKeyScope: (value: unknown) => ({
        version: 1,
        permissions: Array.isArray(value) ? value : [],
        facilityIds: [],
    }),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../config', () => ({
    config: {
        appDomain: 'example.com',
        jwtSecret: 'test-secret-key-at-least-16-chars',
    },
}));

vi.mock('../services/planService', () => ({
    planService: mockPlanService,
}));

vi.mock('bcryptjs', () => ({
    default: mockBcrypt,
    compare: (...args: any[]) => mockBcrypt.compare(...args),
}));

// ─── Import modules under test ──────────────────────────────────
import { resolveTenant } from './tenantResolver';
import { authenticateApiKey, authenticateAny, requireApiPermission, API_PERMISSIONS } from './apiKeyAuth';
import { logActivity, getClientIp, auditMiddleware } from './audit';

// ═════════════════════════════════════════════════════════════════
// TENANT MIDDLEWARE
// ═════════════════════════════════════════════════════════════════
describe('resolveTenant middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('skips resolution when hostname is localhost', async () => {
        const req = createMockReq({ hostname: 'localhost' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
    });

    it('skips resolution when hostname is 127.0.0.1', async () => {
        const req = createMockReq({ hostname: '127.0.0.1' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('skips resolution when hostname starts with 192.168.', async () => {
        const req = createMockReq({ hostname: '192.168.1.100' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('skips resolution when bare domain matches appDomain', async () => {
        const req = createMockReq({ hostname: 'example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(mockPrisma.company.findUnique).not.toHaveBeenCalled();
    });

    it('sets isAdminDomain for admin subdomain', async () => {
        const req = createMockReq({ hostname: 'admin.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.isAdminDomain).toBe(true);
    });

    it('returns 400 for empty subdomain', async () => {
        // This would be ".example.com" leading to empty string
        const req = createMockReq({ hostname: '.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        // The host ".example.com" endsWith ".example.com" -> subdomain is ""
        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Invalid subdomain');
        expect(next).not.toHaveBeenCalled();
    });

    it('returns 400 for subdomain containing dots', async () => {
        const req = createMockReq({ hostname: 'sub.sub.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Invalid subdomain');
    });

    it('resolves tenant from valid subdomain', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'company-1',
            subdomain: 'firma1',
            isActive: true,
            status: 'active',
            plan: 'pro',
            subscriptionEndDate: null,
            trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.tenantId).toBe('company-1');
        expect(req.tenantSubdomain).toBe('firma1');
    });

    it('queries prisma with correct subdomain', async () => {
        const req = createMockReq({ hostname: 'mycompany.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-2', subdomain: 'mycompany', isActive: true, status: 'active',
            plan: 'basic', subscriptionEndDate: null, trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(
            expect.objectContaining({ where: { subdomain: 'mycompany' } })
        );
    });

    it('returns 404 when subdomain company not found', async () => {
        const req = createMockReq({ hostname: 'unknown.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue(null);

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('Company not found');
    });

    it('returns 403 when company is inactive', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-1', subdomain: 'firma1', isActive: false, status: 'active',
            plan: 'pro', subscriptionEndDate: null, trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('TENANT_SUSPENDED');
    });

    it('returns 403 when company status is suspended', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-1', subdomain: 'firma1', isActive: true, status: 'suspended',
            plan: 'pro', subscriptionEndDate: null, trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('TENANT_SUSPENDED');
    });

    it('returns 403 when subscription has expired', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 10);

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-1', subdomain: 'firma1', isActive: true, status: 'active',
            plan: 'pro', subscriptionEndDate: pastDate, trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('SUBSCRIPTION_EXPIRED');
    });

    it('allows active subscription that has not expired', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + 30);

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-1', subdomain: 'firma1', isActive: true, status: 'active',
            plan: 'pro', subscriptionEndDate: futureDate, trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.tenantId).toBe('c-1');
    });

    it('returns 403 when trial has expired', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 5);

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-1', subdomain: 'firma1', isActive: true, status: 'trial',
            plan: 'basic', subscriptionEndDate: null, trialEndsAt: pastDate,
        });

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('TRIAL_EXPIRED');
    });

    it('allows active trial that has not expired', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + 14);

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-1', subdomain: 'firma1', isActive: true, status: 'trial',
            plan: 'basic', subscriptionEndDate: null, trialEndsAt: futureDate,
        });

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('resolves tenant from Company.customDomain', async () => {
        const req = createMockReq({ hostname: 'custom.mycorp.io' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue({
            id: 'c-custom', subdomain: 'mycorp', isActive: true, status: 'active',
            plan: 'enterprise', subscriptionEndDate: null, trialEndsAt: null,
        });

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.tenantId).toBe('c-custom');
        expect(mockPrisma.company.findUnique).toHaveBeenCalledWith(
            expect.objectContaining({ where: { customDomain: 'custom.mycorp.io' } })
        );
    });

    it('resolves tenant from TenantDomain table when customDomain not found', async () => {
        const req = createMockReq({ hostname: 'verified.domain.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        // First call (customDomain lookup) returns null
        mockPrisma.company.findUnique.mockResolvedValue(null);
        // TenantDomain lookup
        mockPrisma.tenantDomain.findUnique.mockResolvedValue({
            domain: 'verified.domain.com',
            verified: true,
            company: {
                id: 'c-td', subdomain: 'tdcompany', isActive: true, status: 'active',
                plan: 'pro', subscriptionEndDate: null, trialEndsAt: null,
            },
        });

        await resolveTenant(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.tenantId).toBe('c-td');
    });

    it('returns 404 for unverified TenantDomain', async () => {
        const req = createMockReq({ hostname: 'unverified.domain.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.tenantDomain.findUnique.mockResolvedValue({
            domain: 'unverified.domain.com',
            verified: false,
            company: {
                id: 'c-td2', subdomain: 'unv', isActive: true, status: 'active',
                plan: 'pro', subscriptionEndDate: null, trialEndsAt: null,
            },
        });

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('Domain not yet verified');
    });

    it('returns 404 when custom domain has no match at all', async () => {
        const req = createMockReq({ hostname: 'totally-unknown.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockResolvedValue(null);
        mockPrisma.tenantDomain.findUnique.mockResolvedValue(null);

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('Company not found');
    });

    it('returns 500 when prisma throws an error', async () => {
        const req = createMockReq({ hostname: 'firma1.example.com' });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.company.findUnique.mockRejectedValue(new Error('DB down'));

        await resolveTenant(req, res as any, next);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Tenant resolution failed');
    });
});

// ═════════════════════════════════════════════════════════════════
// API KEY AUTH MIDDLEWARE
// ═════════════════════════════════════════════════════════════════
describe('authenticateApiKey middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 when no authorization header present', async () => {
        const req = createMockReq({ headers: {} });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.message).toContain('API key required');
    });

    it('returns 401 when authorization header does not start with Bearer gemi_', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer some-jwt-token' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.message).toContain('API key required');
    });

    it('returns 401 when API key not found in database', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue(null);

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.message).toBe('Invalid API key');
    });

    it('returns 403 when company is inactive', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1',
            prefix: 'gemi_abc1234',
            keyHash: 'hash',
            companyId: 'c-1',
            name: 'Test Key',
            rateLimit: 1000,
            expiresAt: null,
            permissions: ['read:facilities'],
            company: { id: 'c-1', name: 'TestCo', isActive: false, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.message).toContain('suspended');
    });

    it.each([
        ['suspended', { status: 'suspended' }],
        ['subscription expired', { subscriptionEndDate: new Date(Date.now() - 86_400_000) }],
        ['trial expired', { status: 'trial', trialEndsAt: new Date(Date.now() - 86_400_000) }],
    ])('returns 403 for a %s company even with a valid key', async (_label, lifecycle) => {
        const req = createMockReq({ headers: { authorization: 'Bearer gemi_abc1234defgh' } });
        const res = createMockRes();
        const { next } = createMockNext();
        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1', prefix: 'gemi_abc1234', keyHash: 'hash', companyId: 'c-1',
            name: 'Test Key', rateLimit: 1000, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {}, ...lifecycle },
        });

        await authenticateApiKey(req, res as never, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('TENANT_SUSPENDED');
        expect(next).not.toHaveBeenCalled();
    });

    it('returns 403 when plan does not include apiAccess feature', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1', prefix: 'gemi_abc1234', keyHash: 'hash', companyId: 'c-1',
            name: 'Test Key', rateLimit: 1000, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'basic', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(false);

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.message).toContain('API access is not available');
    });

    it('returns 401 when API key has expired', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - 1);

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1', prefix: 'gemi_abc1234', keyHash: 'hash', companyId: 'c-1',
            name: 'Test Key', rateLimit: 1000, expiresAt: pastDate, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.message).toContain('expired');
    });

    it('returns 401 when bcrypt compare fails (key hash mismatch)', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1', prefix: 'gemi_abc1234', keyHash: '$2a$10$invalid', companyId: 'c-1',
            name: 'Test Key', rateLimit: 1000, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(false);

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.message).toBe('Invalid API key');
    });

    it('passes authentication with valid API key and sets req.user', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'My API Key', rateLimit: 1000, expiresAt: null,
            permissions: ['read:facilities', 'write:facilities'],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.user).toBeDefined();
        expect(req.user!.id).toBe('apikey:ak-1');
        expect(req.user!.companyId).toBe('c-1');
        expect(req.user!.name).toBe('My API Key');
    });

    it('sets apiKeyId and apiKeyPermissions on the request', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-1', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'Key', rateLimit: 1000, expiresAt: null,
            permissions: ['read:facilities', 'read:systems'],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(req.apiKeyId).toBe('ak-1');
        expect(req.apiKeyPermissions).toEqual(['read:facilities', 'read:systems']);
    });

    it('sets rate limit headers on successful auth', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-headers', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'Key', rateLimit: 500, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(res.headers['X-RateLimit-Limit']).toBe(500);
    });

    it('calls prisma.apiKey.update to track lastUsedAt', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-track', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'Key', rateLimit: 1000, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);
        // The update returns a promise with a .catch, so mock it properly
        mockPrisma.apiKey.update.mockReturnValue(Promise.resolve({}));

        await authenticateApiKey(req, res as any, next);

        expect(mockPrisma.apiKey.update).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: 'ak-track' },
                data: expect.objectContaining({ lastUsedAt: expect.any(Date) }),
            })
        );
    });

    it('returns 429 when rate limit is exceeded', async () => {
        // We need to exhaust the rate limit for a specific key
        const keyId = 'ak-rate-limited-key';
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        const apiKeyData = {
            id: keyId, prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'Key', rateLimit: 1, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        };

        mockPrisma.apiKey.findFirst.mockResolvedValue(apiKeyData);
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);
        mockPrisma.apiKey.update.mockReturnValue(Promise.resolve({}));

        // First request should succeed (uses up the rate limit of 1)
        await authenticateApiKey(req, res as any, next);
        expect(next).toHaveBeenCalled();

        // Second request should be rate limited
        const req2 = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res2 = createMockRes();
        const { next: next2 } = createMockNext();

        await authenticateApiKey(req2, res2 as any, next2);

        expect(res2.statusCode).toBe(429);
        expect(res2.body.error.message).toContain('Rate limit exceeded');
        expect(res2.body.error.details.retryAfterSeconds).toBe(3600);
    });

    it('returns 500 when an unexpected error occurs', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockRejectedValue(new Error('DB connection error'));

        await authenticateApiKey(req, res as any, next);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.message).toBe('Authentication error');
    });

    it('synthesizes correct email from company name', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-email', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'IntegrationKey', rateLimit: 1000, expiresAt: null, permissions: [],
            company: { id: 'c-1', name: 'Acme Corp', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(req.user!.email).toBe('api-key@neryth.invalid');
    });

    it('handles null permissions gracefully', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-null-perms', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'Key', rateLimit: 1000, expiresAt: null, permissions: null,
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.apiKeyPermissions).toEqual([]);
    });

    it('allows non-expired key with future expiresAt', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        const futureDate = new Date();
        futureDate.setFullYear(futureDate.getFullYear() + 1);

        mockPrisma.apiKey.findFirst.mockResolvedValue({
            id: 'ak-future', prefix: 'gemi_abc1234', keyHash: '$2a$10$valid', companyId: 'c-1',
            name: 'Key', rateLimit: 1000, expiresAt: futureDate, permissions: [],
            company: { id: 'c-1', name: 'TestCo', isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null, plan: 'enterprise', features: {} },
        });
        mockPlanService.canUseFeature.mockResolvedValue(true);
        mockBcrypt.compare.mockResolvedValue(true);

        await authenticateApiKey(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });
});

// ═════════════════════════════════════════════════════════════════
// authenticateAny
// ═════════════════════════════════════════════════════════════════
describe('authenticateAny middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('delegates to authenticateApiKey when header starts with Bearer gemi_', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer gemi_abc1234defgh' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        // Will fail at API key lookup, but that proves the delegation path
        mockPrisma.apiKey.findFirst.mockResolvedValue(null);

        await authenticateAny(req, res as any, next);

        expect(mockPrisma.apiKey.findFirst).toHaveBeenCalled();
        expect(res.statusCode).toBe(401);
    });

    it('delegates to JWT auth when header does not contain gemi_ prefix', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer some.jwt.token' },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        // JWT auth will fail because it's not a valid JWT
        await authenticateAny(req, res as any, next);

        // It should NOT try the API key path
        expect(mockPrisma.apiKey.findFirst).not.toHaveBeenCalled();
    });
});

// ═════════════════════════════════════════════════════════════════
// requireApiPermission
// ═════════════════════════════════════════════════════════════════
describe('requireApiPermission middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('allows through if not an API key request (JWT user)', () => {
        const req = createMockReq({
            user: createMockUser(),
        });
        // no apiKeyId set
        const res = createMockRes();
        const { next } = createMockNext();

        requireApiPermission('read:facilities')(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('allows through when API key has all required permissions', () => {
        const req = createMockReq({
            user: createMockUser(),
        }) as any;
        req.apiKeyId = 'ak-1';
        req.apiKeyPermissions = ['read:facilities', 'write:facilities', 'read:systems'];
        const res = createMockRes();
        const { next } = createMockNext();

        requireApiPermission('read:facilities', 'write:facilities')(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('returns 403 when API key is missing required permissions', () => {
        const req = createMockReq({
            user: createMockUser(),
        }) as any;
        req.apiKeyId = 'ak-1';
        req.apiKeyPermissions = ['read:facilities'];
        const res = createMockRes();
        const { next } = createMockNext();

        requireApiPermission('read:facilities', 'write:facilities')(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.missing).toEqual(['write:facilities']);
    });

    it('returns 403 with all missing permissions listed', () => {
        const req = createMockReq() as any;
        req.apiKeyId = 'ak-1';
        req.apiKeyPermissions = [];
        const res = createMockRes();
        const { next } = createMockNext();

        requireApiPermission('read:facilities', 'write:facilities', 'read:systems')(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.missing).toEqual(['read:facilities', 'write:facilities', 'read:systems']);
        expect(res.body.error.details.required).toEqual(['read:facilities', 'write:facilities', 'read:systems']);
    });

    it('handles undefined apiKeyPermissions gracefully', () => {
        const req = createMockReq() as any;
        req.apiKeyId = 'ak-1';
        // apiKeyPermissions is undefined
        const res = createMockRes();
        const { next } = createMockNext();

        requireApiPermission('read:facilities')(req, res as any, next);

        expect(res.statusCode).toBe(403);
    });
});

// ═════════════════════════════════════════════════════════════════
// API_PERMISSIONS constant
// ═════════════════════════════════════════════════════════════════
describe('API_PERMISSIONS', () => {
    it('is a non-empty array', () => {
        expect(API_PERMISSIONS.length).toBeGreaterThan(0);
    });

    it('contains expected permission strings', () => {
        expect(API_PERMISSIONS).toContain('read:facilities');
        expect(API_PERMISSIONS).toContain('write:facilities');
        expect(API_PERMISSIONS).toContain('read:maintenance');
        expect(API_PERMISSIONS).toContain('read:fleet');
    });
});

// ═════════════════════════════════════════════════════════════════
// AUDIT MIDDLEWARE
// ═════════════════════════════════════════════════════════════════
describe('logActivity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('creates an activity log entry', async () => {
        mockPrisma.activityLog.create.mockResolvedValue({});

        await logActivity('user-1', 'CREATE' as any, 'WorkOrder', 'wo-1', 'Created WO', { foo: 'bar' }, 'company-1', '1.2.3.4');

        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                userId: 'user-1',
                action: 'CREATE',
                entityType: 'WorkOrder',
                entityId: 'wo-1',
                description: 'Created WO',
                metadata: { foo: 'bar' },
                companyId: 'company-1',
                ipAddress: '1.2.3.4',
            }),
        });
    });

    it('uses empty string for companyId when not provided', async () => {
        mockPrisma.activityLog.create.mockResolvedValue({});

        await logActivity('user-1', 'UPDATE' as any, 'Part', 'p-1', 'Updated part');

        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: '',
            }),
        });
    });

    it('does not throw when prisma fails', async () => {
        mockPrisma.activityLog.create.mockRejectedValue(new Error('DB error'));

        // Should not throw
        await expect(
            logActivity('user-1', 'DELETE' as any, 'Part', 'p-1', 'Deleted part')
        ).resolves.toBeUndefined();
    });

    it('passes undefined for metadata when not provided', async () => {
        mockPrisma.activityLog.create.mockResolvedValue({});

        await logActivity('user-1', 'CREATE' as any, 'Facility', 'f-1', 'Created facility');

        expect(mockPrisma.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                metadata: undefined,
            }),
        });
    });
});

describe('getClientIp', () => {
    it('extracts IP from x-forwarded-for header (string)', () => {
        const req = createMockReq({
            headers: { 'x-forwarded-for': '10.0.0.1, 10.0.0.2' },
        });

        const ip = getClientIp(req);

        expect(ip).toBe('10.0.0.1');
    });

    it('extracts IP from x-forwarded-for header (array)', () => {
        const req = createMockReq({
            headers: { 'x-forwarded-for': ['203.0.113.50', '198.51.100.178'] as any },
        });

        const ip = getClientIp(req);

        expect(ip).toBe('203.0.113.50');
    });

    it('falls back to req.ip when no forwarded header', () => {
        const req = createMockReq({
            headers: {},
            ip: '192.168.1.1',
        });

        const ip = getClientIp(req);

        expect(ip).toBe('192.168.1.1');
    });

    it('returns "unknown" when no IP available', () => {
        const req = createMockReq({
            headers: {},
            ip: undefined as any,
        });
        // Remove socket reference
        (req as any).socket = undefined;

        const ip = getClientIp(req);

        expect(ip).toBe('unknown');
    });
});

describe('auditMiddleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls next for all request methods', () => {
        const req = createMockReq({ method: 'GET' });
        const res = createMockRes();
        const { next } = createMockNext();

        auditMiddleware(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('does not intercept res.json for GET requests', () => {
        const req = createMockReq({ method: 'GET' });
        const originalJson = vi.fn();
        const res = { json: originalJson, statusCode: 200 } as any;
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        // json should not have been reassigned for GET
        expect(res.json).toBe(originalJson);
    });

    it('intercepts res.json for POST requests', () => {
        const req = createMockReq({ method: 'POST' });
        const originalJson = vi.fn().mockReturnThis();
        const res = { json: originalJson, statusCode: 200 } as any;
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        // json should have been replaced
        expect(res.json).not.toBe(originalJson);
    });

    it('intercepts res.json for PUT requests', () => {
        const req = createMockReq({ method: 'PUT' });
        const originalJson = vi.fn().mockReturnThis();
        const res = { json: originalJson, statusCode: 200 } as any;
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        expect(res.json).not.toBe(originalJson);
    });

    it('intercepts res.json for DELETE requests', () => {
        const req = createMockReq({ method: 'DELETE' });
        const originalJson = vi.fn().mockReturnThis();
        const res = { json: originalJson, statusCode: 200 } as any;
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        expect(res.json).not.toBe(originalJson);
    });

    it('intercepts res.json for PATCH requests', () => {
        const req = createMockReq({ method: 'PATCH' });
        const originalJson = vi.fn().mockReturnThis();
        const res = { json: originalJson, statusCode: 200 } as any;
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        expect(res.json).not.toBe(originalJson);
    });

    it('still calls the original json when intercepted for mutating request', () => {
        const req = createMockReq({
            method: 'POST',
            user: createMockUser(),
        });
        (req as any).baseUrl = '/api';
        (req as any).path = '/facilities';
        (req as any).originalUrl = '/api/facilities';

        const originalJsonFn = vi.fn().mockReturnValue({ some: 'response' });
        const res = {
            json: originalJsonFn,
            statusCode: 201,
        } as any;
        // Bind json so it can be reassigned
        res.json = res.json.bind(res);
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        // Call the intercepted json
        const result = res.json({ data: 'test' });

        // The response should still be returned
        expect(result).toBeDefined();
    });

    it('does not log when user is not present on the request', () => {
        const req = createMockReq({ method: 'POST' });
        // No user set
        const originalJsonFn = vi.fn().mockReturnThis();
        const res = {
            json: originalJsonFn,
            statusCode: 201,
        } as any;
        res.json = res.json.bind(res);
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        // Call intercepted json
        res.json({ ok: true });

        // logActivity should NOT be called since req.user is undefined
        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
    });

    it('does not log for non-2xx status codes', () => {
        const req = createMockReq({
            method: 'POST',
            user: createMockUser(),
        });
        const originalJsonFn = vi.fn().mockReturnThis();
        const res = {
            json: originalJsonFn,
            statusCode: 400, // client error
        } as any;
        res.json = res.json.bind(res);
        const { next } = createMockNext();

        auditMiddleware(req, res, next);

        res.json({ error: 'bad request' });

        // logActivity should NOT be called for error status
        expect(mockPrisma.activityLog.create).not.toHaveBeenCalled();
    });

    // U1: rows say which record of which resource was touched, without per-route code.
    type AuditRequest = Parameters<typeof auditMiddleware>[0];
    // An earlier test's deferred write can land after clearAllMocks; read the newest row.
    const lastActivityRow = () => mockPrisma.activityLog.create.mock.calls.at(-1)![0].data;

    function respondTo(req: AuditRequest, statusCode: number, body: unknown) {
        const res = { json: vi.fn().mockReturnThis(), statusCode } as unknown as Parameters<typeof auditMiddleware>[1];
        auditMiddleware(req, res, vi.fn());
        res.json(body);
        return new Promise((resolve) => setImmediate(resolve));
    }

    it('derives resource and record id from the matched route and its params', async () => {
        mockPrisma.activityLog.create.mockResolvedValueOnce({});
        const req = createMockReq({
            method: 'POST',
            user: createMockUser(),
            params: { id: 'wo-42' },
        });
        req.baseUrl = '/api/v1/work-orders';
        req.route = { path: '/:id/complete' };

        await respondTo(req, 200, { success: true, data: { id: 'wo-42', facilityId: '3c2d1e0f-5a6b-4c7d-8e9f-0a1b2c3d4e07' } });

        const data = lastActivityRow();
        expect(data).toMatchObject({
            eventCode: 'GENERIC_MUTATION',
            entityType: 'work-orders',
            entityId: 'wo-42',
            facilityId: '3c2d1e0f-5a6b-4c7d-8e9f-0a1b2c3d4e07',
            outcome: 'SUCCESS',
        });
        expect(data.metadata.routePattern).toBe('/api/v1/work-orders/:id/complete');
    });

    it('takes the created record id from the response when the route has no params', async () => {
        mockPrisma.activityLog.create.mockResolvedValueOnce({});
        const req = createMockReq({ method: 'POST', user: createMockUser() });
        req.baseUrl = '/api/parts';
        req.route = { path: '/' };

        await respondTo(req, 201, { data: { id: 'part-9', name: 'Filter' } });

        const data = lastActivityRow();
        expect(data).toMatchObject({ entityType: 'parts', entityId: 'part-9', facilityId: null });
        expect(data.metadata.routePattern).toBe('/api/parts');
    });

    it('keeps a route-set context and only fills its missing record id', async () => {
        mockPrisma.activityLog.create.mockResolvedValueOnce({});
        const req = createMockReq({
            method: 'DELETE',
            user: createMockUser(),
            params: { sessionId: 'session-3' },
        });
        req.baseUrl = '/api/auth';
        req.route = { path: '/sessions/:sessionId' };
        req.activityContext = { eventCode: 'SESSION_REVOKED', category: 'USER_SESSION', entityType: 'Session' };

        await respondTo(req, 200, { success: true });

        expect(lastActivityRow()).toMatchObject({
            eventCode: 'SESSION_REVOKED',
            entityType: 'Session',
            entityId: 'session-3',
        });
    });

    it('falls back to a generic row when no route matched', async () => {
        mockPrisma.activityLog.create.mockResolvedValueOnce({});
        const req = createMockReq({ method: 'POST', user: createMockUser() });

        await respondTo(req, 200, ['not', 'a', 'record']);

        expect(lastActivityRow()).toMatchObject({
            entityType: 'Mutation',
            entityId: null,
        });
    });
});
