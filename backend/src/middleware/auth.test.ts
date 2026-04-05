import { describe, it, expect, vi, beforeEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { createMockReq, createMockRes, createMockNext, createMockUser } from '../__tests__/helpers';

// Use vi.hoisted so mock objects are available in vi.mock factories
const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        user: { findUnique: vi.fn() },
        adminUser: { findUnique: vi.fn() },
    },
}));

vi.mock('../config', () => ({
    config: {
        jwtSecret: 'test-secret-key-at-least-16-chars',
    },
}));

vi.mock('../config/database', () => ({
    prisma: mockPrisma,
}));

// Now import the module under test
import { authenticate, authenticateAdmin, authorize, hasPermission, _clearUserCacheForTesting } from './auth';

describe('authenticate middleware', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        _clearUserCacheForTesting();
    });

    it('returns 401 when no token provided', async () => {
        const req = createMockReq({ headers: {}, cookies: {} });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('No token');
    });

    it('accepts token from Authorization header', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'SYSTEM_ADMIN', companyId: 'c1', type: 'user' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findUnique.mockResolvedValue({
            id: 'u1', email: 'test@test.com', name: 'Test', role: 'SYSTEM_ADMIN',
            rankId: null, rank: null, companyId: 'c1', isActive: true,
        });

        await authenticate(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.user?.id).toBe('u1');
    });

    it('accepts token from cookies', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'SYSTEM_ADMIN', companyId: 'c1', type: 'user' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({
            headers: {},
            cookies: { access_token: token },
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findUnique.mockResolvedValue({
            id: 'u1', email: 'test@test.com', name: 'Test', role: 'SYSTEM_ADMIN',
            rankId: null, rank: null, companyId: 'c1', isActive: true,
        });

        await authenticate(req, res as any, next);

        expect(next).toHaveBeenCalled();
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
        expect(res.body.error).toContain('Invalid token type');
    });

    it('returns 401 for inactive user', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'SYSTEM_ADMIN', companyId: 'c1', type: 'user' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findUnique.mockResolvedValue({
            id: 'u1', email: 'test@test.com', name: 'Test', role: 'SYSTEM_ADMIN',
            rankId: null, rank: null, companyId: 'c1', isActive: false,
        });

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('not found or inactive');
    });

    it('returns 403 when tenant-token cross-validation fails', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'SYSTEM_ADMIN', companyId: 'c1', type: 'user' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({
            headers: { authorization: `Bearer ${token}` },
            cookies: {},
        });
        (req as any).tenantId = 'different-company';
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.user.findUnique.mockResolvedValue({
            id: 'u1', email: 'test@test.com', name: 'Test', role: 'SYSTEM_ADMIN',
            rankId: null, rank: null, companyId: 'c1', isActive: true,
        });

        await authenticate(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toContain('does not match');
    });

    it('returns 401 for expired token', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'SYSTEM_ADMIN', companyId: 'c1', type: 'user' },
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
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticateAdmin(req, res as any, next);

        expect(res.statusCode).toBe(401);
    });

    it('rejects non-admin type tokens', async () => {
        const token = jwt.sign(
            { userId: 'u1', email: 'test@test.com', role: 'SYSTEM_ADMIN', companyId: 'c1', type: 'user' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMockRes();
        const { next } = createMockNext();

        await authenticateAdmin(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(res.body.error).toContain('Invalid token type');
    });

    it('accepts valid admin token', async () => {
        const token = jwt.sign(
            { adminId: 'a1', email: 'admin@test.com', role: 'SUPER_ADMIN', type: 'admin' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.adminUser.findUnique.mockResolvedValue({
            id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'SUPER_ADMIN', isActive: true,
        });

        await authenticateAdmin(req, res as any, next);

        expect(next).toHaveBeenCalled();
        expect(req.adminUser?.id).toBe('a1');
    });

    it('returns 401 for inactive admin', async () => {
        const token = jwt.sign(
            { adminId: 'a1', email: 'admin@test.com', role: 'SUPER_ADMIN', type: 'admin' },
            'test-secret-key-at-least-16-chars'
        );
        const req = createMockReq({ headers: { authorization: `Bearer ${token}` } });
        const res = createMockRes();
        const { next } = createMockNext();

        mockPrisma.adminUser.findUnique.mockResolvedValue({
            id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'SUPER_ADMIN', isActive: false,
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

        authorize('SYSTEM_ADMIN' as any)(req, res as any, next);

        expect(res.statusCode).toBe(401);
    });

    it('returns 403 when user role not in allowed list', () => {
        const req = createMockReq({
            user: createMockUser({ role: 'PERSONNEL' as any }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        authorize('SYSTEM_ADMIN' as any)(req, res as any, next);

        expect(res.statusCode).toBe(403);
    });

    it('calls next when user role is allowed', () => {
        const req = createMockReq({
            user: createMockUser({ role: 'SYSTEM_ADMIN' as any }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        authorize('SYSTEM_ADMIN' as any)(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });
});

describe('hasPermission middleware', () => {
    it('lets SYSTEM_ADMIN through regardless of permissions', () => {
        const req = createMockReq({
            user: createMockUser({ role: 'SYSTEM_ADMIN' as any }),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        hasPermission('SOME_PERMISSION')(req, res as any, next);

        expect(next).toHaveBeenCalled();
    });

    it('checks rank permissions for PERSONNEL', () => {
        const req = createMockReq({
            user: createMockUser({
                role: 'PERSONNEL' as any,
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
                role: 'PERSONNEL' as any,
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
    });
});
