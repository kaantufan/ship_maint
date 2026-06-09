import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Request, Response } from 'express';

// ─── Mocks ────────────────────────────────────────────────────────────
vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() }}));
vi.mock('../middleware', () => ({
    authenticate: (_req: any, _res: any, next: any) => next(),
    authorize: () => (_req: any, _res: any, next: any) => next(),
    canManagePersonnelMiddleware: (_req: any, _res: any, next: any) => next(),
    checkUserLimit: (_req: any, _res: any, next: any) => next(),
    hasPermission: () => (_req: any, _res: any, next: any) => next()}));
// Create a chainable mock that is also a valid Express middleware (callable)
function createValidatorChain(): any {
    const fn: any = (_req: any, _res: any, next: any) => next();
    fn.trim = () => createValidatorChain();
    fn.isLength = () => createValidatorChain();
    fn.isEmail = () => createValidatorChain();
    fn.normalizeEmail = () => createValidatorChain();
    fn.optional = () => createValidatorChain();
    fn.isUUID = () => createValidatorChain();
    fn.isArray = () => createValidatorChain();
    fn.isBoolean = () => createValidatorChain();
    fn.isInt = () => createValidatorChain();
    fn.isIn = () => createValidatorChain();
    fn.isFloat = () => createValidatorChain();
    fn.isISO8601 = () => createValidatorChain();
    fn.isURL = () => createValidatorChain();
    fn.matches = () => createValidatorChain();
    fn.isString = () => createValidatorChain();
    fn.notEmpty = () => createValidatorChain();
    fn.toInt = () => createValidatorChain();
    fn.toFloat = () => createValidatorChain();
    fn.withMessage = () => createValidatorChain();
    fn.custom = () => createValidatorChain();
    fn.run = vi.fn();
    return fn;
}

vi.mock('express-validator', () => ({
    validationResult: vi.fn(),
    body: () => createValidatorChain()}));
vi.mock('bcryptjs', () => ({
    default: { hash: vi.fn().mockResolvedValue('hashed-password') }}));
vi.mock('../utils/password', () => ({
    generateSecurePassword: vi.fn().mockReturnValue('SecurePass123!')}));
vi.mock('../utils/usernameGenerator', () => ({
    generateUsername: vi.fn().mockResolvedValue('john.doe')}));
vi.mock('../utils/emailVerifier', () => ({
    verifyEmailMx: vi.fn().mockResolvedValue(true)}));
vi.mock('../services/emailService', () => ({
    sendVerificationEmail: vi.fn().mockResolvedValue(undefined),
    sendPasswordEmail: vi.fn().mockResolvedValue(undefined),
    sendWelcomeEmail: vi.fn().mockResolvedValue(undefined)}));

import { getTenantPrisma } from '../config/tenantPrisma';
import { validationResult } from 'express-validator';
import { createMockReq, createMockRes, createMockUser, createMockPersonnel } from '../__tests__/helpers';
import { createMockPrisma } from '../__tests__/helpers/mockPrisma';
import { buildUser, buildPersonnel } from '../__tests__/helpers/factories';

// ─── Router import and handler extraction ─────────────────────────────
import router from './personnel';

function getRouteHandler(r: any, method: string, path: string) {
    for (const layer of r.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

// ─── Shared state ─────────────────────────────────────────────────────
let mockPrisma: ReturnType<typeof createMockPrisma>;

function validRequest() {
    (validationResult as any).mockReturnValue({ isEmpty: () => true, array: () => [] });
}

function invalidRequest(errors: any[] = [{ msg: 'Invalid', path: 'name' }]) {
    (validationResult as any).mockReturnValue({ isEmpty: () => false, array: () => errors });
}

beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = createMockPrisma();
    (getTenantPrisma as any).mockReturnValue(mockPrisma);
    validRequest();
});

// =====================================================================
// GET / - List all personnel
// =====================================================================
describe('GET / - list personnel', () => {
    const handler = getRouteHandler(router, 'get', '/');

    it('should return all personnel successfully', async () => {
        const personnelList = [
            buildPersonnel({ id: 'p1', name: 'Alice' }),
            buildPersonnel({ id: 'p2', name: 'Bob' }),
        ];
        mockPrisma.user.findMany.mockResolvedValue(personnelList);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual(personnelList);
        expect(mockPrisma.user.findMany).toHaveBeenCalledTimes(1);
    });

    it('should return empty array when no personnel exist', async () => {
        mockPrisma.user.findMany.mockResolvedValue([]);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([]);
    });

    it('should return 500 when database throws', async () => {
        mockPrisma.user.findMany.mockRejectedValue(new Error('DB connection error'));

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toBe('Failed to fetch personnel');
    });

    it('should query with TECHNICIAN role filter', async () => {
        mockPrisma.user.findMany.mockResolvedValue([]);

        const req = createMockReq({ user: createMockUser() });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.user.findMany.mock.calls[0][0];
        expect(callArgs.where.role).toBe('TECHNICIAN');
    });
});

// =====================================================================
// GET /:id - Get single personnel detail
// =====================================================================
describe('GET /:id - get personnel detail', () => {
    const handler = getRouteHandler(router, 'get', '/:id');

    it('should return personnel details when found', async () => {
        const personnel = buildPersonnel({
            id: 'p1',
            name: 'Alice',
            facilityAssignments: [],
            partAssignments: [],
            maintenanceRecords: []});
        mockPrisma.user.findFirst.mockResolvedValue(personnel);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data).toEqual(personnel);
    });

    it('should return 404 when personnel not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PERSONNEL_NOT_FOUND');
        expect(res.body.error.message).toBe('Personnel not found');
    });

    it('should return 500 when database throws', async () => {
        mockPrisma.user.findFirst.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PERSONNEL_FETCH_FAILED');
        expect(res.body.error.message).toBe('Failed to fetch personnel');
    });

    it('should filter by TECHNICIAN role in the query', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.user.findFirst.mock.calls[0][0];
        expect(callArgs.where.role).toBe('TECHNICIAN');
        expect(callArgs.where.id).toBe('p1');
    });
});

// =====================================================================
// POST / - Create personnel
// =====================================================================
describe('POST / - create personnel', () => {
    const handler = getRouteHandler(router, 'post', '/');

    it('should create personnel successfully with minimal fields', async () => {
        const newUser = buildPersonnel({ id: 'new-1', name: 'Jane Doe', email: 'jane@test.com', username: 'john.doe', rankId: null });
        mockPrisma.user.findFirst.mockResolvedValue(null); // no existing email
        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock = { ...mockPrisma };
            txMock.user = { ...mockPrisma.user, create: vi.fn().mockResolvedValue(newUser) };
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane Doe', email: 'jane@test.com' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.data.name).toBe('Jane Doe');
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest([{ msg: 'name too short', path: 'name' }]);

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'J', email: 'bad' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toBe('Validation failed');
    });

    it('should return 400 (generic, anti-enumeration) when email already in use', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(buildUser({ email: 'existing@test.com' }));

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'existing@test.com' }});
        const res = createMockRes();

        await handler(req, res);

        // V7.2: duplicate email returns the SAME generic 400 'Validation failed'
        // as a syntactically-invalid email, so a tenant member cannot enumerate
        // which emails already belong to the company.
        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Validation failed');
    });

    it('should return 400 when invalid rank is provided', async () => {
        // First call: check email uniqueness -> null (no dup)
        // Second call: check rank -> null (not found)
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.rank.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', rankId: 'bad-rank' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Invalid rank');
    });

    it('should return 400 when invalid facility assignments provided', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.facility.count.mockResolvedValue(1); // only 1 found but 2 requested

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', facilityIds: ['f1', 'f2'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Invalid facility assignments');
    });

    it('should return 400 when invalid part assignments provided', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.part.count.mockResolvedValue(0); // none found

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', partIds: ['p1'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Invalid part assignments');
    });

    it('should create facility and part assignments in transaction', async () => {
        const newUser = buildPersonnel({ id: 'new-1', name: 'Jane', email: 'jane@test.com', username: 'jane.doe', rankId: null });
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.facility.count.mockResolvedValue(2);
        mockPrisma.part.count.mockResolvedValue(1);

        const txCreateMany = vi.fn().mockResolvedValue({ count: 2 });
        const txPartCreateMany = vi.fn().mockResolvedValue({ count: 1 });

        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock: any = {
                user: { create: vi.fn().mockResolvedValue(newUser) },
                facilityAssignment: { createMany: txCreateMany },
                partAssignment: { createMany: txPartCreateMany }};
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com', facilityIds: ['f1', 'f2'], partIds: ['p1'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(201);
        expect(txCreateMany).toHaveBeenCalledTimes(1);
        expect(txPartCreateMany).toHaveBeenCalledTimes(1);
    });

    it('should return 500 when transaction fails', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);
        mockPrisma.$transaction.mockRejectedValue(new Error('Transaction error'));

        const req = createMockReq({
            user: createMockUser(),
            body: { name: 'Jane', email: 'jane@test.com' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to create personnel');
    });
});

// =====================================================================
// PUT /:id - Update personnel
// =====================================================================
describe('PUT /:id - update personnel', () => {
    const handler = getRouteHandler(router, 'put', '/:id');

    it('should update personnel name successfully', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing) // existence check
            .mockResolvedValueOnce({ ...existing, name: 'Updated Name' }); // refetch after update
        mockPrisma.user.update.mockResolvedValue({ ...existing, name: 'Updated Name' });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { name: 'Updated Name' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
    });

    it('should return 404 when personnel not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'non-existent' },
            body: { name: 'Updated' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('Personnel not found');
    });

    it('should return 400 when validation fails', async () => {
        invalidRequest([{ msg: 'name too long', path: 'name' }]);

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { name: 'x'.repeat(200) }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toBe('Validation failed');
    });

    it('should replace facility assignments when facilityIds provided', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, facilityAssignments: [] });

        const txDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
        const txCreateMany = vi.fn().mockResolvedValue({ count: 2 });
        const txUserUpdate = vi.fn().mockResolvedValue(existing);

        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock: any = {
                user: { update: txUserUpdate },
                facilityAssignment: { deleteMany: txDeleteMany, createMany: txCreateMany },
                partAssignment: { deleteMany: vi.fn(), createMany: vi.fn() }};
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { facilityIds: ['f1', 'f2'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(txDeleteMany).toHaveBeenCalledWith({ where: { userId: 'p1' } });
        expect(txCreateMany).toHaveBeenCalledTimes(1);
    });

    it('should replace part assignments when partIds provided', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce({ ...existing, partAssignments: [] });

        const txPartDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
        const txPartCreateMany = vi.fn().mockResolvedValue({ count: 1 });
        const txUserUpdate = vi.fn().mockResolvedValue(existing);

        mockPrisma.$transaction.mockImplementation(async (fn: any) => {
            const txMock: any = {
                user: { update: txUserUpdate },
                facilityAssignment: { deleteMany: vi.fn(), createMany: vi.fn() },
                partAssignment: { deleteMany: txPartDeleteMany, createMany: txPartCreateMany }};
            return fn(txMock);
        });

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { partIds: ['part-1'] }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(txPartDeleteMany).toHaveBeenCalledWith({ where: { userId: 'p1' } });
        expect(txPartCreateMany).toHaveBeenCalledTimes(1);
    });

    it('should return 500 when transaction fails during update', async () => {
        const existing = buildPersonnel({ id: 'p1' });
        mockPrisma.user.findFirst.mockResolvedValueOnce(existing);
        mockPrisma.$transaction.mockRejectedValue(new Error('Tx error'));

        const req = createMockReq({
            user: createMockUser(),
            params: { id: 'p1' },
            body: { name: 'Updated' }});
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to update personnel');
    });
});

// =====================================================================
// DELETE /:id - Deactivate personnel (soft delete)
// =====================================================================
describe('DELETE /:id - deactivate personnel', () => {
    const handler = getRouteHandler(router, 'delete', '/:id');

    it('should deactivate personnel successfully', async () => {
        const existing = buildPersonnel({ id: 'p1', isActive: true });
        mockPrisma.user.findFirst.mockResolvedValue(existing);
        mockPrisma.user.update.mockResolvedValue({ ...existing, isActive: false });

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.message).toBe('Personnel deactivated');
        expect(mockPrisma.user.update).toHaveBeenCalledWith({
            where: { id: 'p1' },
            data: expect.objectContaining({ isActive: false })});
    });

    it('should return 404 when personnel not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('Personnel not found');
    });

    it('should return 500 when database update fails', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(buildPersonnel({ id: 'p1' }));
        mockPrisma.user.update.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to deactivate personnel');
    });

    it('should filter by deletedAt null when looking up the user', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        const callArgs = mockPrisma.user.findFirst.mock.calls[0][0];
        expect(callArgs.where.deletedAt).toBeNull();
    });
});

// =====================================================================
// POST /:id/reset-password - Reset password
// =====================================================================
describe('POST /:id/reset-password - reset password', () => {
    const handler = getRouteHandler(router, 'post', '/:id/reset-password');

    it('should reset password and return success', async () => {
        const user = buildUser({ id: 'p1', email: 'user@test.com', username: 'user1', name: 'User' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockPrisma.user.update.mockResolvedValue({ ...user, passwordHash: 'hashed-password' });

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.message).toContain('Password has been reset');
    });

    it('should return 404 when user not found', async () => {
        mockPrisma.user.findFirst.mockResolvedValue(null);

        const req = createMockReq({ user: createMockUser(), params: { id: 'non-existent' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toBe('User not found');
    });

    it('should call user.update with hashed password', async () => {
        const user = buildUser({ id: 'p1', email: 'user@test.com' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockPrisma.user.update.mockResolvedValue(user);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(mockPrisma.user.update).toHaveBeenCalledWith({
            where: { id: 'p1' },
            data: { passwordHash: 'hashed-password' }});
    });

    it('should return 500 when database fails during password reset', async () => {
        const user = buildUser({ id: 'p1' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockPrisma.user.update.mockRejectedValue(new Error('DB error'));

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toBe('Failed to reset password');
    });

    it('should use email as username fallback when username is null', async () => {
        const { sendPasswordEmail } = await import('../services/emailService');
        const user = buildUser({ id: 'p1', email: 'user@test.com', username: null, name: 'User' });
        mockPrisma.user.findFirst.mockResolvedValue(user);
        mockPrisma.user.update.mockResolvedValue(user);

        const req = createMockReq({ user: createMockUser(), params: { id: 'p1' } });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(200);
        // sendPasswordEmail is called non-blocking; verify it was called with email as username fallback
        expect(sendPasswordEmail).toHaveBeenCalledWith(
            'user@test.com',
            'user@test.com', // fallback: email used as username
            'SecurePass123!',
            'User',
        );
    });
});
