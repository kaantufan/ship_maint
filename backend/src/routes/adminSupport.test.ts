import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma, mockTenantDb, mockGetTenantPrisma } = vi.hoisted(() => {
    const mockPrisma = {
        supportThread: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
        },
        supportMessage: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        adminUser: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    const mockTenantDb = {
        supportMessage: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            create: vi.fn().mockResolvedValue({ id: 'message-1' }),
        },
        supportThread: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        notification: { create: vi.fn().mockResolvedValue({ id: 'notification-1' }) },
        adminAuditLog: { create: vi.fn().mockResolvedValue({ id: 'audit-1' }) },
        $transaction: vi.fn().mockResolvedValue([
            { id: 'message-1' },
            { id: '00000000-0000-4000-8000-000000000105' },
            { id: 'notification-1' },
        ]),
    };
    return { mockPrisma, mockTenantDb, mockGetTenantPrisma: vi.fn(() => mockTenantDb) };
});

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdminStepUp: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from './adminSupport';

function getHandler(method: string, path: string): Function {
    const layer = (router as any).stack.find((entry: any) =>
        entry.route?.path === path && entry.route?.methods[method],
    );
    if (!layer) throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    const handlers = layer.route.stack.map((entry: any) => entry.handle);
    return handlers[handlers.length - 1];
}

function admin(role: 'PLATFORM_SUPPORT' | 'PLATFORM_ADMIN' = 'PLATFORM_SUPPORT') {
    return { id: '00000000-0000-4000-8000-000000000101', email: 'admin@example.invalid', name: 'Admin', role };
}

describe('admin support authorization and tenant writes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.supportThread.findMany.mockResolvedValue([]);
        mockPrisma.supportThread.findFirst.mockResolvedValue(null);
        mockPrisma.adminUser.findFirst.mockResolvedValue(null);
        mockTenantDb.$transaction.mockImplementation(async (operation: unknown) => (
            typeof operation === 'function'
                ? (operation as (tx: typeof mockTenantDb) => Promise<unknown>)(mockTenantDb)
                : operation
        ));
    });

    it('limits PLATFORM_SUPPORT thread lists to the assigned admin', async () => {
        const handler = getHandler('get', '/threads');
        const req = createMockReq({ adminUser: admin(), query: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(mockPrisma.supportThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { assignedAdminId: '00000000-0000-4000-8000-000000000101', companyId: undefined, status: undefined },
        }));
    });

    it('does not reveal an unassigned thread to PLATFORM_SUPPORT', async () => {
        const handler = getHandler('get', '/threads/:id');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: '00000000-0000-4000-8000-000000000105' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('SUPPORT_THREAD_NOT_FOUND');
        expect(mockGetTenantPrisma).not.toHaveBeenCalled();
    });

    it('lets a platform admin read any thread without exposing an assignment filter', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            company: { id: '00000000-0000-4000-8000-000000000102', name: 'Company' },
            createdByUser: { id: '00000000-0000-4000-8000-000000000103', name: 'User', email: 'user@example.invalid' },
            messages: [],
        });
        const handler = getHandler('get', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: '00000000-0000-4000-8000-000000000105' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(mockPrisma.supportThread.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: '00000000-0000-4000-8000-000000000105' },
        }));
        expect(mockGetTenantPrisma).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000102');
        expect(mockTenantDb.supportMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { threadId: '00000000-0000-4000-8000-000000000105', senderAdminId: null, readAt: null },
        }));
    });

    it('writes replies and notifications through the resolved tenant client', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            status: 'OPEN',
        });
        const handler = getHandler('post', '/threads/:id/reply');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { body: 'We are investigating this.' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(mockGetTenantPrisma).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000102');
        expect(mockTenantDb.supportMessage.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: '00000000-0000-4000-8000-000000000102', threadId: '00000000-0000-4000-8000-000000000105', senderAdminId: '00000000-0000-4000-8000-000000000101' }),
        }));
        expect(mockTenantDb.notification.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: '00000000-0000-4000-8000-000000000102', userId: '00000000-0000-4000-8000-000000000103' }),
        }));
        expect(mockTenantDb.adminAuditLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                adminUserId: '00000000-0000-4000-8000-000000000101',
                action: 'ADMIN_SUPPORT_REPLY',
                targetCompanyId: '00000000-0000-4000-8000-000000000102',
                targetUserId: '00000000-0000-4000-8000-000000000103',
                description: 'ADMIN_SUPPORT_REPLY',
                metadata: expect.objectContaining({ target: { threadId: '00000000-0000-4000-8000-000000000105' } }),
            }),
        });
        expect(mockTenantDb.supportThread.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: '00000000-0000-4000-8000-000000000105' }),
        }));
        expect(mockTenantDb.$transaction).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(201);
    });

    it('fails closed when the reply and its audit record cannot commit atomically', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            status: 'OPEN',
        });
        mockTenantDb.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        const handler = getHandler('post', '/threads/:id/reply');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { body: 'Do not log this private message.', token: 'do-not-log-this-token' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('SUPPORT_AUDIT_UNAVAILABLE');
        expect(mockTenantDb.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.not.objectContaining({ body: expect.anything() }),
        }));
        expect(JSON.stringify(mockTenantDb.adminAuditLog.create.mock.calls[0])).not.toContain('Do not log this private message.');
        expect(JSON.stringify(mockTenantDb.adminAuditLog.create.mock.calls[0])).not.toContain('do-not-log-this-token');
        expect(res.body).not.toEqual(expect.objectContaining({ data: expect.anything() }));
    });

    it('updates a thread and writes its actor, tenant, and target in the same transaction', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            status: 'OPEN',
            assignedAdminId: null,
        });
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { status: 'CLOSED' },
        });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler(req, res);

        expect(mockTenantDb.adminAuditLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                adminUserId: '00000000-0000-4000-8000-000000000101',
                action: 'ADMIN_SUPPORT_THREAD_UPDATE',
                targetCompanyId: '00000000-0000-4000-8000-000000000102',
                targetUserId: '00000000-0000-4000-8000-000000000103',
                description: 'ADMIN_SUPPORT_THREAD_UPDATE',
                metadata: expect.objectContaining({
                    target: {
                        threadId: '00000000-0000-4000-8000-000000000105',
                        changedFields: ['status'],
                    },
                }),
            }),
        });
        expect(mockTenantDb.supportThread.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: '00000000-0000-4000-8000-000000000105',
                status: 'OPEN',
                assignedAdminId: null,
            },
        }));
        expect(mockTenantDb.$transaction).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(204);
    });

    it('fails closed when a thread update and its audit record cannot commit atomically', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            status: 'OPEN',
            assignedAdminId: null,
        });
        mockTenantDb.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { status: 'CLOSED' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('SUPPORT_AUDIT_UNAVAILABLE');
        expect(mockTenantDb.adminAuditLog.create).toHaveBeenCalledOnce();
        expect(res.body).not.toEqual(expect.objectContaining({ data: expect.anything() }));
    });

    it('does not write false change evidence for a no-op patch', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            status: 'CLOSED',
            assignedAdminId: null,
        });
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { status: 'CLOSED' },
        });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler(req, res);

        expect(res.statusCode).toBe(204);
        expect(mockTenantDb.$transaction).not.toHaveBeenCalled();
        expect(mockTenantDb.supportThread.updateMany).not.toHaveBeenCalled();
        expect(mockTenantDb.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('fails closed without an audit record when the optimistic update matches no thread', async () => {
        mockPrisma.supportThread.findFirst.mockResolvedValueOnce({
            id: '00000000-0000-4000-8000-000000000105',
            companyId: '00000000-0000-4000-8000-000000000102',
            createdByUserId: '00000000-0000-4000-8000-000000000103',
            status: 'OPEN',
            assignedAdminId: null,
        });
        mockTenantDb.supportThread.updateMany.mockResolvedValueOnce({ count: 0 });
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { status: 'CLOSED' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('SUPPORT_AUDIT_UNAVAILABLE');
        expect(mockTenantDb.adminAuditLog.create).not.toHaveBeenCalled();
    });

    it('does not let PLATFORM_SUPPORT change thread assignment', async () => {
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: '00000000-0000-4000-8000-000000000105' },
            body: { assignedAdminId: 'admin-2' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
        expect(mockPrisma.supportThread.findFirst).not.toHaveBeenCalled();
        expect(mockGetTenantPrisma).not.toHaveBeenCalled();
        expect(mockTenantDb.adminAuditLog.create).not.toHaveBeenCalled();
    });
});
