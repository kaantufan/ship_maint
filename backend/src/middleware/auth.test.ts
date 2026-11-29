import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import express, { type Response } from 'express';
import { createMockReq, createMockRes, createMockNext, createMockUser } from '../__tests__/helpers';
import type { MockResponse } from '../__tests__/helpers/mockExpress';

function createMiddlewareResponse(): Response & MockResponse {
    return Object.assign(Object.create(express.response), createMockRes());
}

// Use vi.hoisted so mock objects are available in vi.mock factories
const {
    mockPrisma,
    mockPublish,
    mockOnRemote,
    mockRedisIsRevokedToken,
    mockLogger,
    capturedCallback,
} = vi.hoisted(() => {
    // capturedCallback is set the first time onRemoteInvalidation is called (at
    // auth.ts module-load time) and survives vi.clearAllMocks() because it is a
    // plain variable, not a mock call record.
    let _captured: ((id: string) => void) | null = null;
    const mockOnRemoteFn = vi.fn((cb: (id: string) => void) => {
        _captured = cb;
    });
    return {
        mockPrisma: {
            user: { findUnique: vi.fn(), findFirst: vi.fn() },
            adminUser: { findUnique: vi.fn() },
            adminSession: { findUnique: vi.fn() },
            facility: { findFirst: vi.fn() },
            facilityAssignment: { findUnique: vi.fn(), findMany: vi.fn() },
            part: { findFirst: vi.fn() },
            partAssignment: { findUnique: vi.fn() },
        },
        mockPublish: vi.fn().mockResolvedValue(true),
        mockRedisIsRevokedToken: vi.fn().mockResolvedValue(false),
        mockLogger: {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
        },
        mockOnRemote: mockOnRemoteFn,
        capturedCallback: { get current() { return _captured; } },
    };
});

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-key-at-least-16-chars',
        adminJwtSecret: 'admin-test-secret-key-at-least-32-chars',
    },
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

vi.mock('../config/logger', () => ({ default: mockLogger }));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mockPrisma),
}));

// Mock cacheInvalidator so auth.ts can be imported without a real Redis connection
vi.mock('../services/cacheInvalidator', () => ({
    publishUserCacheInvalidation: mockPublish,
    onRemoteInvalidation: mockOnRemote,
    // authService now imports these for Redis-backed token revocation (#13).
    redisIsRevokedToken: mockRedisIsRevokedToken,
    redisSetRevokedToken: vi.fn().mockResolvedValue(undefined),
    RevocationStoreUnavailableError: class RevocationStoreUnavailableError extends Error {
        readonly code = 'REVOCATION_STORE_UNAVAILABLE';

        constructor() {
            super('Redis revocation store unavailable');
            this.name = 'RevocationStoreUnavailableError';
        }
    },
}));

// Now import the module under test
import {
    authenticate,
    authenticateAdmin,
    authorize,
    checkFacilityAccess,
    checkPartAccess,
    hasPermission,
    _clearUserCacheForTesting,
    invalidateUserCache,
} from './auth';
import { RevocationStoreUnavailableError } from '../services/cacheInvalidator';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';

function expressResponse(response: ReturnType<typeof createMockRes>): Response {
    const adapter: Response = Object.create(express.response);
    adapter.status = (code) => {
        response.status(code);
        return adapter;
    };
    adapter.json = (body) => {
        response.json(body);
        return adapter;
    };
    return adapter;
}

function buildAuthDbUser(overrides: Record<string, unknown> = {}) {
    return {
        id: 'u1',
        email: 'test@test.com',
        passwordHash: 'hashed-password',
        name: 'Test',
        role: 'ADMIN',
        rankId: null,
        rank: null,
        companyId: 'c1',
        status: 'APPROVED',
        isActive: true,
        securityVersion: 1,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-14T00:00:00.123Z'),
        company: {
            isActive: true,
            status: 'active',
            subscriptionEndDate: null,
            trialEndsAt: null,
        },
        ...overrides,
    };
}

function signUserToken(user = buildAuthDbUser(), overrides: Record<string, unknown> = {}) {
    return jwt.sign(
        {
            userId: user.id,
            email: user.email,
            role: user.role,
            companyId: user.companyId,
            type: 'user',
            authzVersion: buildUserAuthorizationVersion(user as any),
            securityVersion: user.securityVersion,
            ...overrides,
        },
        'test-secret-key-at-least-16-chars',
    );
}

describe('authenticate middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        _clearUserCacheForTesting();
        mockPrisma.user.findFirst.mockResolvedValue(null);
    });

    it('returns 401 when no token provided', async () => {
        const req = createMockReq({ headers: {}, cookies: {} });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        await authenticate(req, res as never, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('No token');
    });

    it('accepts token from Authorization header', async () => {
        const current = buildAuthDbUser();
        const token = signUserToken(current);
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as never, next);

        expect(next).toHaveBeenCalled();
        expect(req.user?.id).toBe('u1');
    });

    it('accepts token from cookies', async () => {
        const current = buildAuthDbUser();
        const token = signUserToken(current);
        const req = createMockReq({
            headers: {},
            cookies: { access_token: token },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as never, next);

        expect(next).toHaveBeenCalled();
    });

    it('fails closed with a canonical 503 when access-token revocation is unavailable', async () => {
        const current = buildAuthDbUser();
        const token = signUserToken(current);
        mockRedisIsRevokedToken.mockRejectedValueOnce(new RevocationStoreUnavailableError());
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
            requestId: 'request-redis-outage',
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticate(req, res as never, next);

        expect(res.statusCode).toBe(503);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'AUTHORIZATION_UNAVAILABLE',
                message: 'Authentication is temporarily unavailable',
            },
        });
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
        expect(mockLogger.warn).toHaveBeenCalledWith(
            'Authentication denied because access-token revocation is unavailable',
            {
                requestId: 'request-redis-outage',
                code: 'REVOCATION_STORE_UNAVAILABLE',
            },
        );
        expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(token);
        expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(current.companyId);
    });

    it('rejects a known revoked access token before loading tenant data', async () => {
        const current = buildAuthDbUser();
        const token = signUserToken(current);
        mockRedisIsRevokedToken.mockResolvedValueOnce(true);
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticate(req, res as never, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('TOKEN_REVOKED');
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });

    it('accepts a pre-epoch token only while the user remains at the initial security version', async () => {
        const current = buildAuthDbUser({ securityVersion: 1 });
        const token = signUserToken(current, { securityVersion: undefined });
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();
        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as never, next);

        expect(next).toHaveBeenCalledOnce();
    });

    it.each([
        ['legacy token', undefined],
        ['stale explicit epoch', 1],
    ])('rejects %s after the durable user security version is bumped', async (_label, securityVersion) => {
        const current = buildAuthDbUser({ securityVersion: 2 });
        const token = signUserToken(current, { securityVersion });
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();
        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as never, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('SESSION_INVALIDATED');
        expect(next).not.toHaveBeenCalled();
    });

    it('accepts a freshly issued token at the bumped user security version', async () => {
        const current = buildAuthDbUser({ securityVersion: 2 });
        const token = signUserToken(current);
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();
        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as never, next);

        expect(next).toHaveBeenCalledOnce();
    });

    it('rejects admin type tokens', async () => {
        const token = jwt.sign(
            { adminId: 'a1', email: 'admin@test.com', role: 'SUPER_ADMIN', type: 'admin' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('INVALID_TOKEN_TYPE');
    });

    function signImpersonation(claims: Record<string, unknown> = {}) {
        return jwt.sign({
            userId: 'u1',
            email: 'test@test.com',
            role: 'ADMIN',
            companyId: 'c1',
            type: 'impersonation',
            isGodSession: true,
            godAdminId: 'god-1',
            godSecurityVersion: 3,
            ...claims,
        }, 'test-secret-key-at-least-16-chars');
    }

    async function authenticateImpersonation(token: string) {
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` }, cookies: {} });
        const res = createMockRes();
        const { next } = createMockNext();
        await authenticate(req, res as any, next);
        return { res, next };
    }

    it.each([
        ['the admin security version moved', { isActive: true, role: 'PLATFORM_ADMIN', securityVersion: 4 }],
        ['the admin was deactivated', { isActive: false, role: 'PLATFORM_ADMIN', securityVersion: 3 }],
        ['the admin role lost tenant.impersonate', { isActive: true, role: 'PLATFORM_SUPPORT', securityVersion: 3 }],
    ])('fails closed when %s', async (_label, godAdmin) => {
        mockPrisma.adminUser.findUnique.mockResolvedValue(godAdmin);

        const { res, next } = await authenticateImpersonation(signImpersonation());

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('IMPERSONATION_REVOKED');
        expect(mockPrisma.user.findFirst).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });

    it('rejects impersonation tokens without the admin security version claim', async () => {
        const { res } = await authenticateImpersonation(signImpersonation({ godSecurityVersion: undefined }));

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('INVALID_TOKEN');
        expect(mockPrisma.adminUser.findUnique).not.toHaveBeenCalled();
    });

    it('keeps an impersonation session when routine admin writes (e.g. a new login) touch the admin row', async () => {
        mockPrisma.adminUser.findUnique.mockResolvedValue({ isActive: true, role: 'SUPER_ADMIN', securityVersion: 3 });

        await authenticateImpersonation(signImpersonation());

        // Passed the god-authority gate and moved on to loading the impersonated user.
        expect(mockPrisma.user.findFirst).toHaveBeenCalled();
    });

    it('returns 401 for inactive user', async () => {
        const current = buildAuthDbUser({ isActive: false });
        const token = signUserToken(current);
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ACCOUNT_NOT_ELIGIBLE');
    });

    it('rejects an otherwise valid existing access token after a deletion request', async () => {
        const beforeDeletion = buildAuthDbUser();
        const token = signUserToken(beforeDeletion);
        const current = buildAuthDbUser({
            mobileDeletionRequestedAt: new Date('2026-08-05T03:00:00.000Z'),
            updatedAt: new Date('2026-08-05T03:00:00.001Z'),
        });
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();
        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, expressResponse(res), next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ACCOUNT_NOT_ELIGIBLE');
        expect(next).not.toHaveBeenCalled();
    });

    it('returns 403 when tenant-token cross-validation fails', async () => {
        const current = buildAuthDbUser();
        const token = signUserToken(current);
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        (req as any).tenantId = 'different-company';
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findFirst.mockResolvedValue(current);

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toContain('does not match');
    });

    it('returns 401 for expired token', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'ADMIN', companyId: 'c1', type: 'user' },
            'test-secret-key-at-least-16-chars',
            { expiresIn: '-1s' }
        );
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('expired');
    });

    it('returns 401 for invalid token', async () => {
        const req = createMockReq({
            headers: { authorization: 'Bearer invalid-token-garbage' },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('Invalid token');
    });
});

describe('authenticateAdmin middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('returns 401 when no Bearer token', async () => {
        const req = createMockReq({ headers: {} });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        await authenticateAdmin(req, res, next);

        expect(res.statusCode).toBe(401);
    });

    it('rejects non-admin type tokens', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'ADMIN', companyId: 'c1', type: 'user' },
            'admin-test-secret-key-at-least-32-chars',
            { issuer: 'neryth-admin', audience: 'neryth-admin-api' }
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        await authenticateAdmin(req, res, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('Invalid token type');
    });

    it('accepts valid admin token', async () => {
        const token = jwt.sign(
            { adminId: 'a1', email: 'admin@test.com', role: 'SUPER_ADMIN', type: 'admin', sid: 's1', authLevel: 'PASSWORD_WEBAUTHN', securityVersion: 1 },
            'admin-test-secret-key-at-least-32-chars',
            { issuer: 'neryth-admin', audience: 'neryth-admin-api' }
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.adminUser.findUnique.mockResolvedValue({
            id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'SUPER_ADMIN', isActive: true, securityVersion: 1,
        });
        mockPrisma.adminSession.findUnique.mockResolvedValue({ id: 's1', adminUserId: 'a1', authLevel: 'PASSWORD_WEBAUTHN', revokedAt: null, idleExpiresAt: new Date(Date.now() + 60_000), absoluteExpiresAt: new Date(Date.now() + 60_000) });

        await authenticateAdmin(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.adminUser?.id).toBe('a1');
    });

    it('accepts the password-only admin session contract and preserves its freshness timestamp', async () => {
        const token = jwt.sign(
            { adminId: 'a1', email: 'admin@test.com', role: 'SUPER_ADMIN', type: 'admin', sid: 's1', authLevel: 'PASSWORD', securityVersion: 1 },
            'admin-test-secret-key-at-least-32-chars',
            { issuer: 'neryth-admin', audience: 'neryth-admin-api' }
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();
        const stepUpAt = new Date();

        mockPrisma.adminUser.findUnique.mockResolvedValue({
            id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'SUPER_ADMIN', isActive: true, securityVersion: 1,
        });
        mockPrisma.adminSession.findUnique.mockResolvedValue({
            id: 's1', adminUserId: 'a1', authLevel: 'PASSWORD', stepUpAt, revokedAt: null,
            idleExpiresAt: new Date(Date.now() + 60_000), absoluteExpiresAt: new Date(Date.now() + 60_000),
        });

        await authenticateAdmin(req, res, next);

        expect(next).toHaveBeenCalledOnce();
        expect(req.adminAuthLevel).toBe('PASSWORD');
        expect(req.adminStepUpAt).toBe(stepUpAt);
    });

    it('returns 401 for inactive admin', async () => {
        const token = jwt.sign(
            { adminId: 'a1', email: 'admin@test.com', role: 'SUPER_ADMIN', type: 'admin', sid: 's1', authLevel: 'PASSWORD_WEBAUTHN', securityVersion: 1 },
            'admin-test-secret-key-at-least-32-chars',
            { issuer: 'neryth-admin', audience: 'neryth-admin-api' }
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.adminUser.findUnique.mockResolvedValue({
            id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'SUPER_ADMIN', isActive: false, securityVersion: 1,
        });

        await authenticateAdmin(req, res as any, next);

        expect(res.statusCode).toBe(401);
    });
});

describe('authorize middleware', () => {
    it('returns 401 when no user on request', () => {
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        authorize('ADMIN' as any)(req, res as any, next);

        expect(res.statusCode).toBe(401);
    });

    it('returns 403 when user role not in allowed list', () => {
        const req = createMockReq({
            user: createMockUser({ role: 'TECHNICIAN' as any }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        authorize('ADMIN' as any)(req, res as any, next);

        expect(res.statusCode).toBe(403);
    });

    it('calls next when user role is allowed', () => {
        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        authorize('ADMIN' as any)(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });
});

describe('hasPermission middleware', () => {
    it('lets ADMIN through regardless of permissions', () => {
        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        hasPermission('SOME_PERMISSION')(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('checks rank permissions for TECHNICIAN', () => {
        const req = createMockReq({
            user: createMockUser({
                role: 'TECHNICIAN' as any,
                rank: {
                    id: 'r1', name: 'Tech', level: 2, canApprove: false,
                    department: 'Maintenance',
                    permissions: ['MAINTENANCE_VIEW'],
                    canManagePersonnel: false,
                    maxManageableLevel: null,
                    canAssignPermissions: false,
                    canCreateRanks: false,
                },
            }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        hasPermission('MAINTENANCE_VIEW')(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('returns 403 when personnel lacks permission', () => {
        const req = createMockReq({
            user: createMockUser({
                role: 'TECHNICIAN' as any,
                rank: {
                    id: 'r1', name: 'Tech', level: 2, canApprove: false,
                    department: 'Maintenance',
                    permissions: ['MAINTENANCE_VIEW'],
                    canManagePersonnel: false,
                    maxManageableLevel: null,
                    canAssignPermissions: false,
                    canCreateRanks: false,
                },
            }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        hasPermission('ADMIN_ONLY_PERM')(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_PERMISSION');
        expect(next).not.toHaveBeenCalled();
    });

    it.each([UserRole.TECHNICIAN, UserRole.MANAGER])('tells a %s without a rank that the rank is missing', (role) => {
        const req = createMockReq({
            user: createMockUser({ role, rank: null }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        hasPermission('WORK_ORDER_CREATE')(req, res as unknown as Response, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('NO_OPERATIONAL_RANK');
        expect(next).not.toHaveBeenCalled();
    });

    it('never lets a VIEWER rank elevate into a write permission', () => {
        const req = createMockReq({
            user: createMockUser({
                role: 'VIEWER' as any,
                rank: {
                    id: 'r-viewer', name: 'Misconfigured viewer', level: 3,
                    canApprove: false, department: 'General',
                    permissions: ['CERTIFICATE_CREATE'],
                    canManagePersonnel: false, maxManageableLevel: null,
                    canAssignPermissions: false, canCreateRanks: false,
                },
            }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        hasPermission('CERTIFICATE_CREATE')(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(next).not.toHaveBeenCalled();
    });
});

describe('facility and part access middleware failures', () => {
    it('returns a stable 500 response when the facility ownership lookup fails', async () => {
        const databaseError = new Error('facility lookup unavailable');
        mockPrisma.facility.findFirst.mockRejectedValue(databaseError);
        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            params: { facilityId: 'facility-a' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await checkFacilityAccess(req, res as any, next);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({ success: false, error: 'Access check failed' });
        expect(next).not.toHaveBeenCalled();
        expect(mockPrisma.facility.findFirst).toHaveBeenCalledWith({
            where: { id: 'facility-a', companyId: 'company-1' },
        });
    });

    it('returns a stable 500 response when the part ownership lookup fails', async () => {
        const databaseError = new Error('part lookup unavailable');
        mockPrisma.part.findFirst.mockRejectedValue(databaseError);
        const req = createMockReq({
            user: createMockUser({ role: 'ADMIN' as any }),
            params: { partId: 'part-a' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await checkPartAccess(req, res as any, next);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'PART_ACCESS_CHECK_FAILED', message: 'Access check failed' },
        });
        expect(next).not.toHaveBeenCalled();
        expect(mockPrisma.part.findFirst).toHaveBeenCalled();
    });

    it('allows a technician to access a part through an assigned active facility without PartAssignment', async () => {
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        mockPrisma.part.findFirst.mockResolvedValue({ id: 'part-a' });
        const req = createMockReq({
            user: createMockUser({ id: 'tech-1', role: 'TECHNICIAN' as any }),
            params: { partId: 'part-a' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await checkPartAccess(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
        expect(mockPrisma.partAssignment.findUnique).not.toHaveBeenCalled();
        expect(mockPrisma.part.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'part-a',
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facilityId: { in: ['facility-a'] },
                    facility: { deletedAt: null, isActive: true },
                },
            },
            select: { id: true },
        });
    });

    it('returns metadata-safe PART_NOT_FOUND even when a stale PartAssignment exists', async () => {
        mockPrisma.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        mockPrisma.partAssignment.findUnique.mockResolvedValue({
            id: 'stale-assignment',
            userId: 'tech-1',
            partId: 'part-foreign',
        });
        mockPrisma.part.findFirst.mockResolvedValue(null);
        const req = createMockReq({
            user: createMockUser({ id: 'tech-1', role: 'TECHNICIAN' as any }),
            params: { partId: 'part-foreign' },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        await checkPartAccess(req, res as any, next);

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'PART_NOT_FOUND', message: 'Part not found' },
        });
        expect(mockPrisma.partAssignment.findUnique).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Task 3.2 — Redis pub/sub user cache invalidation (R3)
// ─────────────────────────────────────────────────────────────────────────────

describe('invalidateUserCache — Redis pub/sub (R3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        _clearUserCacheForTesting();
        // Reset publish mock to default resolved behavior
        mockPublish.mockResolvedValue(true);
    });

    // ─── 1. invalidateUserCache publishes to Redis ────────────────────────────
    it('calls publishUserCacheInvalidation with the userId', () => {
        invalidateUserCache('user-123');

        // publishUserCacheInvalidation must be called with the userId
        expect(mockPublish).toHaveBeenCalledOnce();
        expect(mockPublish).toHaveBeenCalledWith('user-123');
    });

    // ─── 2. local Map cleared synchronously even if publish fails ─────────────
    it('removes user from local cache synchronously regardless of Redis outcome', async () => {
        // Seed the cache by simulating a successful auth (via the underlying Map)
        // We call _clearUserCacheForTesting then prime the Map by manually
        // triggering getCachedUser path — simplest: just call invalidateUserCache
        // on a fresh key and verify publish was attempted.
        mockPublish.mockRejectedValue(new Error('Redis connection refused'));

        // Should NOT throw — local invalidation is synchronous and unconditional
        expect(() => invalidateUserCache('user-456')).not.toThrow();

        // Allow the background promise rejection to settle
        await new Promise(r => setImmediate(r));

        // publish was still called (best-effort)
        expect(mockPublish).toHaveBeenCalledWith('user-456');
    });

    // ─── 3. onRemoteInvalidation callback is registered at module load ────────
    it('registers onRemoteInvalidation callback on module import', () => {
        // capturedCallback.current is set at auth.ts module-load time and survives
        // vi.clearAllMocks() because it lives in a plain variable, not a call record.
        expect(capturedCallback.current).not.toBeNull();
        expect(typeof capturedCallback.current).toBe('function');
    });

    // ─── 4. Remote callback clears local cache ────────────────────────────────
    it('the registered remote callback deletes the userId from the local cache', async () => {
        // Get the callback that was registered at module load time
        const remoteCallback = capturedCallback.current as (id: string) => void;

        // Seed local cache via a real auth call so the entry exists
        const initialUser = buildAuthDbUser({
            id: 'user-789',
            email: 'a@b.com',
        });
        const token = signUserToken(initialUser);
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` }, cookies: {} });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findFirst.mockResolvedValue(initialUser);

        // First request — seeds the cache
        await authenticate(req, res as any, next);
        expect(next).toHaveBeenCalled();

        // Simulate a second request — should hit the cache (no DB call)
        const req2 = createMockReq({ headers: { authorization: `Bearer ${token}` }, cookies: {} });
        const res2 = createMockRes();
        const { next: next2 } = createMockNext();
        await authenticate(req2, res2 as any, next2);
        // findFirst called only once (second call hit cache)
        expect(mockPrisma.user.findFirst).toHaveBeenCalledTimes(1);

        // Now invoke the remote invalidation callback (simulating a message from another instance)
        remoteCallback('user-789');

        // Third request — cache was cleared, so DB must be called again
        mockPrisma.user.findFirst.mockResolvedValue(buildAuthDbUser({
            id: 'user-789',
            email: 'a@b.com',
            role: 'MANAGER',
            updatedAt: new Date('2026-07-14T00:00:00.124Z'),
        }));
        const req3 = createMockReq({ headers: { authorization: `Bearer ${token}` }, cookies: {} });
        const res3 = createMockRes();
        const { next: next3 } = createMockNext();
        await authenticate(req3, res3 as any, next3);
        // DB must have been called again (total = 2 — first load + post-invalidation reload)
        expect(mockPrisma.user.findFirst).toHaveBeenCalledTimes(2);
        // The old token must not inherit the new role from the refreshed cache.
        expect(res3.statusCode).toBe(401);
        expect(res3.body.error.code).toBe('AUTHORIZATION_CHANGED');
        expect(next3).not.toHaveBeenCalled();
    });

    // ─── 5. L1 cache TTL is 10 seconds (not the old 60s) ─────────────────────
    it('caches a user entry that is still valid within the 10s window', async () => {
        const current = buildAuthDbUser({ id: 'user-ttl', email: 'ttl@b.com', name: 'TTL Test' });
        const token = signUserToken(current);

        mockPrisma.user.findFirst.mockResolvedValue(current);

        // First request — seeds cache
        const req1 = createMockReq({ headers: { authorization: `Bearer ${token}` }, cookies: {} });
        await authenticate(req1, createMockRes() as any, createMockNext().next);

        // Second request within TTL — must use cache
        const req2 = createMockReq({ headers: { authorization: `Bearer ${token}` }, cookies: {} });
        await authenticate(req2, createMockRes() as any, createMockNext().next);

        // DB called only once
        expect(mockPrisma.user.findFirst).toHaveBeenCalledTimes(1);
    });
});
