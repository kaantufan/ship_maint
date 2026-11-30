import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma, mockTx, mockTenantDb, mockGetTenantPrisma, mockWriteAdminAudit } = vi.hoisted(() => {
    const mockTx = {
        supportThread: {
            findFirst: vi.fn().mockResolvedValue(null),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        supportMessage: {
            create: vi.fn().mockResolvedValue({ id: 'message-1' }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        notification: { create: vi.fn().mockResolvedValue({ id: 'notification-1' }) },
        adminUser: { findFirst: vi.fn().mockResolvedValue({ id: 'admin-2' }) },
        feedback: {
            findFirst: vi.fn().mockResolvedValue(null),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
    };
    const mockPrisma = {
        supportThread: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            count: vi.fn().mockResolvedValue(0),
        },
        feedback: { count: vi.fn().mockResolvedValue(0) },
        supportMessage: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        adminUser: { findFirst: vi.fn().mockResolvedValue(null) },
        $transaction: vi.fn(async (callback: (tx: typeof mockTx) => unknown) => callback(mockTx)),
    };
    const mockTenantDb = {
        supportMessage: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            create: vi.fn().mockResolvedValue({ id: 'message-1' }),
        },
        supportThread: { update: vi.fn().mockResolvedValue({ id: 'thread-1' }) },
        notification: { create: vi.fn().mockResolvedValue({ id: 'notification-1' }) },
        $transaction: vi.fn().mockResolvedValue([
            { id: 'message-1' },
            { id: 'thread-1' },
            { id: 'notification-1' },
        ]),
    };
    return {
        mockPrisma,
        mockTx,
        mockTenantDb,
        mockGetTenantPrisma: vi.fn(() => mockTenantDb),
        mockWriteAdminAudit: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    };
});

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mockWriteAdminAudit }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdminStepUp: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAuditedAdminPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAuditedAdminStepUp: () => (_req: unknown, _res: unknown, next: () => void) => next(),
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
    return { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role };
}

describe('admin support authorization and tenant writes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.supportThread.findMany.mockResolvedValue([]);
        mockPrisma.supportThread.findFirst.mockResolvedValue(null);
        mockPrisma.adminUser.findFirst.mockResolvedValue(null);
        mockPrisma.$transaction.mockImplementation(async (callback: (tx: typeof mockTx) => unknown) => callback(mockTx));
        mockTx.supportThread.findFirst.mockResolvedValue(null);
        mockTx.supportThread.updateMany.mockResolvedValue({ count: 1 });
        mockTx.supportMessage.create.mockResolvedValue({ id: 'message-1' });
        mockTx.supportMessage.updateMany.mockResolvedValue({ count: 0 });
        mockTx.notification.create.mockResolvedValue({ id: 'notification-1' });
        mockTx.adminUser.findFirst.mockResolvedValue({ id: 'admin-2' });
        mockWriteAdminAudit.mockResolvedValue({ id: 'audit-1' });
        mockTenantDb.$transaction.mockResolvedValue([
            { id: 'message-1' },
            { id: 'thread-1' },
            { id: 'notification-1' },
        ]);
    });

    it('limits PLATFORM_SUPPORT thread lists to the assigned admin', async () => {
        const handler = getHandler('get', '/threads');
        const req = createMockReq({ adminUser: admin(), query: {} });
        const res = createMockRes();

        await handler(req, res);

        expect(mockPrisma.supportThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { assignedAdminId: 'admin-1', companyId: undefined, status: undefined },
        }));
    });

    it('does not reveal an unassigned thread to PLATFORM_SUPPORT', async () => {
        const handler = getHandler('get', '/threads/:id');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: 'thread-1' },
        });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('SUPPORT_THREAD_NOT_FOUND');
        expect(mockGetTenantPrisma).not.toHaveBeenCalled();
    });

    it('lets a platform admin read any thread without exposing an assignment filter', async () => {
        mockTx.supportThread.findFirst.mockResolvedValueOnce({
            id: 'thread-1',
            companyId: 'company-1',
            createdByUserId: 'user-1',
            company: { id: 'company-1', name: 'Company' },
            createdByUser: { id: 'user-1', name: 'User', email: 'user@example.invalid' },
            messages: [],
        });
        mockTx.supportMessage.updateMany.mockResolvedValueOnce({ count: 2 });
        const handler = getHandler('get', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: 'thread-1' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(mockTx.supportThread.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'thread-1' },
        }));
        expect(mockTx.supportMessage.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { threadId: 'thread-1', companyId: 'company-1', senderAdminId: null, readAt: null },
        }));
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'SUPPORT_THREAD_MARK_READ', after: { markedReadCount: 2 },
        }), mockTx);
    });

    it('writes replies, notifications, and audit through one explicitly scoped transaction', async () => {
        mockTx.supportThread.findFirst.mockResolvedValueOnce({
            id: 'thread-1',
            companyId: 'company-1',
            createdByUserId: 'user-1',
            status: 'OPEN',
        });
        const handler = getHandler('post', '/threads/:id/reply');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: 'thread-1' },
            body: { body: 'We are investigating this.' },
        });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler(req, res);

        expect(mockTx.supportMessage.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ companyId: 'company-1', threadId: 'thread-1', senderAdminId: 'admin-1' }),
        }));
        expect(mockTx.notification.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: 'company-1',
                userId: 'user-1',
                title: 'Neryth support replied',
                message: 'Neryth support replied to your support message.',
                metadata: { source: 'SUPPORT_THREAD', threadId: 'thread-1', actionUrl: '/support', i18nKey: 'notifications.events.supportReply', i18nParams: {} },
            }),
        }));
        expect(mockTx.supportThread.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'thread-1', companyId: 'company-1' }),
        }));
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'SUPPORT_THREAD_REPLY',
            target: expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
            after: expect.objectContaining({ messageId: 'message-1', notificationId: 'notification-1' }),
        }), mockTx);
        expect(mockWriteAdminAudit.mock.calls[0][0].request.body).toBeUndefined();
        expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(201);
    });

    it('fails the reply transaction when the durable audit write fails', async () => {
        mockTx.supportThread.findFirst.mockResolvedValueOnce({
            id: 'thread-1', companyId: 'company-1', createdByUserId: 'user-1', status: 'OPEN',
        });
        mockWriteAdminAudit.mockRejectedValueOnce(new Error('audit unavailable'));
        const handler = getHandler('post', '/threads/:id/reply');
        const req = createMockReq({ adminUser: admin(), params: { id: 'thread-1' }, body: { body: 'secret support message' } });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(JSON.stringify(mockWriteAdminAudit.mock.calls)).not.toContain('secret support message');
        expect(mockWriteAdminAudit.mock.calls[0][1]).toBe(mockTx);
    });

    it('does not let PLATFORM_SUPPORT change thread assignment', async () => {
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin(),
            params: { id: 'thread-1' },
            body: { assignedAdminId: 'admin-2' },
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
        expect(mockPrisma.supportThread.findFirst).not.toHaveBeenCalled();
        expect(mockGetTenantPrisma).not.toHaveBeenCalled();
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'SUPPORT_THREAD_UPDATE', result: { outcome: 'denied', code: 'ADMIN_PERMISSION_DENIED' },
        }), undefined);
    });

    it('atomically audits status and assignment changes with redacted before/after state', async () => {
        mockTx.supportThread.findFirst.mockResolvedValueOnce({
            id: 'thread-1', companyId: 'company-1', createdByUserId: 'user-1', status: 'OPEN', assignedAdminId: null,
        });
        const handler = getHandler('patch', '/threads/:id');
        const req = createMockReq({
            adminUser: admin('PLATFORM_ADMIN'),
            params: { id: 'thread-1' },
            body: { status: 'IN_PROGRESS', assignedAdminId: 'admin-2' },
        });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler(req, res);

        expect(res.statusCode).toBe(204);
        expect(mockTx.supportThread.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'thread-1', companyId: 'company-1' },
        }));
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'SUPPORT_THREAD_UPDATE',
            before: { status: 'OPEN', assignedAdminId: null },
            after: { status: 'IN_PROGRESS', assignedAdminId: 'admin-2' },
            result: { outcome: 'success' },
        }), mockTx);
    });
    it('counts open and unread threads in the caller scope, and new feedback only for platform admins', async () => {
        mockPrisma.supportThread.count.mockResolvedValueOnce(3).mockResolvedValueOnce(2);
        mockPrisma.feedback.count.mockResolvedValueOnce(5);
        const res = createMockRes();
        await getHandler('get', '/summary')(createMockReq({ adminUser: admin('PLATFORM_ADMIN') }), res);

        expect(res.body.data).toEqual({ openThreads: 3, unreadThreads: 2, newFeedback: 5 });
        expect(mockPrisma.supportThread.count).toHaveBeenNthCalledWith(1, { where: { status: 'OPEN' } });
        expect(mockPrisma.supportThread.count).toHaveBeenNthCalledWith(2, { where: { messages: { some: { senderAdminId: null, readAt: null } } } });
        expect(mockPrisma.feedback.count).toHaveBeenCalledWith({ where: { status: 'NEW' } });

        vi.clearAllMocks();
        mockPrisma.supportThread.count.mockResolvedValue(1);
        const supportRes = createMockRes();
        await getHandler('get', '/summary')(createMockReq({ adminUser: admin() }), supportRes);
        expect(supportRes.body.data).toEqual({ openThreads: 1, unreadThreads: 1, newFeedback: null });
        expect(mockPrisma.supportThread.count).toHaveBeenNthCalledWith(1, { where: { status: 'OPEN', assignedAdminId: 'admin-1' } });
        expect(mockPrisma.feedback.count).not.toHaveBeenCalled();
    });

    it('answers summary and list failures with a stable error instead of hanging', async () => {
        mockPrisma.supportThread.count.mockRejectedValueOnce(new Error('db down'));
        const summary = createMockRes();
        await getHandler('get', '/summary')(createMockReq({ adminUser: admin('PLATFORM_ADMIN') }), summary);
        expect(summary.statusCode).toBe(500);
        expect(summary.body.error.code).toBe('SUPPORT_SUMMARY_FAILED');

        mockPrisma.supportThread.findMany.mockRejectedValueOnce(new Error('db down'));
        const list = createMockRes();
        await getHandler('get', '/threads')(createMockReq({ adminUser: admin('PLATFORM_ADMIN'), query: {} }), list);
        expect(list.statusCode).toBe(500);
        expect(list.body.error.code).toBe('SUPPORT_THREAD_LIST_FAILED');
    });

    it('lists threads newest first, one page at a time, with the unread tenant-message count', async () => {
        const res = createMockRes();
        await getHandler('get', '/threads')(createMockReq({ adminUser: admin('PLATFORM_ADMIN'), query: { status: 'OPEN' } }), res);

        expect(mockPrisma.supportThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ status: 'OPEN' }),
            orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
            skip: 0,
            take: 51,
            include: expect.objectContaining({
                _count: { select: { messages: { where: { senderAdminId: null, readAt: null } } } },
            }),
        }));
    });

    describe('thread paging', () => {
        async function list(query: Record<string, string>) {
            type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...args: unknown[]) => unknown }> } };
            const layer = (router as unknown as { stack: Layer[] }).stack.find((entry) => entry.route?.path === '/threads' && entry.route?.methods.get)!;
            const req = createMockReq({ adminUser: admin('PLATFORM_ADMIN'), query });
            const res = createMockRes();
            // Run the validators too: getHandler skips them.
            for (const entry of layer.route!.stack) {
                let next = false;
                await entry.handle(req, res, () => { next = true; });
                if (!next) break;
            }
            return res;
        }

        it('reports a next page from one extra row and keeps the filters on every page', async () => {
            const rows = Array.from({ length: 3 }, (_, index) => ({ id: `thread-${index}` }));
            mockPrisma.supportThread.findMany.mockResolvedValueOnce(rows);

            const res = await list({ companyId: '11111111-1111-4111-8111-111111111111', page: '3', pageSize: '2' });

            expect(mockPrisma.supportThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ companyId: '11111111-1111-4111-8111-111111111111' }),
                skip: 4,
                take: 3,
            }));
            expect(res.body).toEqual({ data: rows.slice(0, 2), pagination: { page: 3, pageSize: 2, hasMore: true } });
        });

        it('says there is no next page when the extra row is missing', async () => {
            mockPrisma.supportThread.findMany.mockResolvedValueOnce([{ id: 'thread-1' }]);

            const res = await list({});

            expect(res.body.pagination).toEqual({ page: 1, pageSize: 50, hasMore: false });
        });

        it.each<Record<string, string>>([{ page: '0' }, { page: '10001' }, { pageSize: '0' }, { pageSize: '101' }, { page: 'x' }])(
            'rejects out-of-bounds paging %o before querying',
            async (query) => {
                const res = await list(query);

                expect(res.statusCode).toBe(400);
                expect(res.body.error.code).toBe('INVALID_SUPPORT_REQUEST');
                expect(mockPrisma.supportThread.findMany).not.toHaveBeenCalled();
            },
        );
    });

    it('changes feedback status and audits it in the same transaction', async () => {
        mockTx.feedback.findFirst.mockResolvedValueOnce({ id: 'feedback-1', companyId: 'company-1', userId: 'user-1', status: 'NEW' });
        const res = createMockRes();
        Object.assign(res, { send: vi.fn(() => res) });

        await getHandler('patch', '/feedback/:id')(createMockReq({
            adminUser: admin('PLATFORM_ADMIN'), params: { id: 'feedback-1' }, body: { status: 'RESOLVED' },
        }), res);

        expect(res.statusCode).toBe(204);
        expect(mockTx.feedback.updateMany).toHaveBeenCalledWith({ where: { id: 'feedback-1', companyId: 'company-1' }, data: { status: 'RESOLVED' } });
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'FEEDBACK_UPDATE',
            target: expect.objectContaining({ companyId: 'company-1', userId: 'user-1', metadata: { feedbackId: 'feedback-1' } }),
            before: { status: 'NEW' },
            after: { status: 'RESOLVED' },
            result: { outcome: 'success' },
        }), mockTx);
    });

    it('denies feedback changes to the support role and records the denial', async () => {
        const res = createMockRes();
        await getHandler('patch', '/feedback/:id')(createMockReq({
            adminUser: admin(), params: { id: 'feedback-1' }, body: { status: 'RESOLVED' },
        }), res);

        expect(res.statusCode).toBe(403);
        expect(mockPrisma.$transaction).not.toHaveBeenCalled();
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'FEEDBACK_UPDATE', result: { outcome: 'denied', code: 'ADMIN_PERMISSION_DENIED' },
        }), undefined);
    });

    it('answers 404 for unknown feedback and audits the failure', async () => {
        const res = createMockRes();
        await getHandler('patch', '/feedback/:id')(createMockReq({
            adminUser: admin('PLATFORM_ADMIN'), params: { id: 'feedback-1' }, body: { status: 'RESOLVED' },
        }), res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('FEEDBACK_NOT_FOUND');
        expect(mockWriteAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'FEEDBACK_UPDATE', result: { outcome: 'failure', code: 'FEEDBACK_NOT_FOUND' },
        }), undefined);
    });

    it('fails closed when the feedback change cannot be audited', async () => {
        mockTx.feedback.findFirst.mockResolvedValueOnce({ id: 'feedback-1', companyId: 'company-1', userId: null, status: 'NEW' });
        mockWriteAdminAudit.mockRejectedValue(new Error('audit unavailable'));
        const res = createMockRes();
        await getHandler('patch', '/feedback/:id')(createMockReq({
            adminUser: admin('PLATFORM_ADMIN'), params: { id: 'feedback-1' }, body: { status: 'RESOLVED' },
        }), res);
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');

        const denied = createMockRes();
        await getHandler('patch', '/feedback/:id')(createMockReq({
            adminUser: admin(), params: { id: 'feedback-1' }, body: { status: 'RESOLVED' },
        }), denied);
        expect(denied.statusCode).toBe(500);
        expect(denied.body.error.code).toBe('ADMIN_AUDIT_FAILED');
    });
});
