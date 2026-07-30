import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    assertWorkOrderAccess: vi.fn(),
    createComment: vi.fn(),
    getCommentsByWorkOrder: vi.fn(),
    deleteComment: vi.fn(),
    updateComment: vi.fn(),
    broadcastComment: vi.fn(),
}));

vi.mock('../middleware/auth', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/requireRole', () => ({
    requireRole: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
}));
vi.mock('../middleware/facilityAccess', () => ({
    assertWorkOrderAccess: mocks.assertWorkOrderAccess,
}));
vi.mock('../services/workOrderCommentService', () => ({
    createComment: mocks.createComment,
    getCommentsByWorkOrder: mocks.getCommentsByWorkOrder,
    deleteComment: mocks.deleteComment,
    updateComment: mocks.updateComment,
}));
vi.mock('../socket/socketServer', () => ({
    broadcastComment: mocks.broadcastComment,
}));

import router from './workOrderComments';

type Method = 'get' | 'post' | 'put' | 'delete';

function request(overrides: Record<string, unknown> = {}) {
    return {
        user: {
            id: 'user-1',
            companyId: 'company-1',
            role: 'TECHNICIAN',
        },
        params: { id: 'work-order-1' },
        query: {},
        body: {},
        ...overrides,
    };
}

function response() {
    return {
        statusCode: 200,
        body: undefined as unknown,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
    };
}

function handler(method: Method, path: string) {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: any[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer?.route) throw new Error(`${method.toUpperCase()} ${path} missing`);
    return layer.route.stack.at(-1)!.handle;
}

async function call(
    method: Method,
    path: string,
    req = request(),
) {
    const res = response();
    const next = vi.fn();
    await handler(method, path)(req, res, next);
    return { res, next };
}

function idParamHandler() {
    const params = (router as unknown as {
        params: Record<string, Array<(...args: any[]) => unknown>>;
    }).params;
    const callback = params.id?.[0];
    if (!callback) throw new Error('id param handler missing');
    return callback;
}

describe('work-order comment route coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.assertWorkOrderAccess.mockResolvedValue(true);
        mocks.getCommentsByWorkOrder.mockResolvedValue({
            comments: [{ id: 'comment-1' }],
            total: 2,
        });
        mocks.createComment.mockResolvedValue({ id: 'comment-1', content: 'Ready' });
        mocks.updateComment.mockResolvedValue({ id: 'comment-1', content: 'Updated' });
        mocks.deleteComment.mockResolvedValue(undefined);
    });

    it('allows an accessible work order through the shared param guard', async () => {
        const req = request();
        const res = response();
        const next = vi.fn();

        await idParamHandler()(req, res, next, 'work-order-1');

        expect(mocks.assertWorkOrderAccess).toHaveBeenCalledWith(
            req.user,
            'work-order-1',
        );
        expect(next).toHaveBeenCalledWith();
    });

    it('conceals inaccessible work orders and forwards guard failures', async () => {
        mocks.assertWorkOrderAccess.mockResolvedValueOnce(false);
        const hiddenRes = response();
        const hiddenNext = vi.fn();
        await idParamHandler()(request(), hiddenRes, hiddenNext, 'hidden-work-order');
        expect(hiddenRes.statusCode).toBe(404);
        expect(hiddenRes.body).toEqual({
            error: {
                code: 'WORK_ORDER_NOT_FOUND',
                message: 'Work order not found or inaccessible',
            },
        });
        expect(hiddenNext).not.toHaveBeenCalled();

        const failure = new Error('scope lookup failed');
        mocks.assertWorkOrderAccess.mockRejectedValueOnce(failure);
        const next = vi.fn();
        await idParamHandler()(request(), response(), next, 'work-order-1');
        expect(next).toHaveBeenCalledWith(failure);
    });

    it('lists paged comments with capped and default pagination', async () => {
        let result = await call('get', '/:id/comments', request({
            query: { limit: '500', offset: '1' },
        }));
        expect(mocks.getCommentsByWorkOrder).toHaveBeenCalledWith(
            'company-1',
            'work-order-1',
            { limit: 100, offset: 1 },
        );
        expect(result.res.body).toEqual({
            success: true,
            data: {
                comments: [{ id: 'comment-1' }],
                pagination: {
                    total: 2,
                    limit: 100,
                    offset: 1,
                    hasMore: false,
                },
            },
        });

        mocks.getCommentsByWorkOrder.mockResolvedValueOnce({
            comments: [{ id: 'comment-1' }],
            total: 3,
        });
        result = await call('get', '/:id/comments', request({
            query: { limit: 'invalid', offset: 'invalid' },
        }));
        expect(mocks.getCommentsByWorkOrder).toHaveBeenLastCalledWith(
            'company-1',
            'work-order-1',
            { limit: 50, offset: 0 },
        );
        expect((result.res.body as any).data.pagination.hasMore).toBe(true);
    });

    it('forwards comment listing failures', async () => {
        const failure = new Error('database failed');
        mocks.getCommentsByWorkOrder.mockRejectedValueOnce(failure);
        const { next } = await call('get', '/:id/comments');
        expect(next).toHaveBeenCalledWith(failure);
    });

    it.each([
        [undefined, 'INVALID_CONTENT'],
        [42, 'INVALID_CONTENT'],
        ['   ', 'INVALID_CONTENT'],
        ['x'.repeat(5001), 'CONTENT_TOO_LONG'],
    ])('rejects invalid comment content', async (content, code) => {
        const { res } = await call('post', '/:id/comments', request({
            body: { content },
        }));
        expect(res.statusCode).toBe(400);
        expect((res.body as any).error.code).toBe(code);
        expect(mocks.createComment).not.toHaveBeenCalled();
    });

    it('rejects non-array attachments', async () => {
        const { res } = await call('post', '/:id/comments', request({
            body: { content: 'Ready', attachments: 'not-an-array' },
        }));
        expect(res.statusCode).toBe(400);
        expect((res.body as any).error.code).toBe('INVALID_ATTACHMENTS');
    });

    it('creates trimmed comments with explicit and default attachments', async () => {
        let result = await call('post', '/:id/comments', request({
            body: { content: '  Ready  ', attachments: [{ id: 'file-1' }] },
        }));
        expect(mocks.createComment).toHaveBeenCalledWith({
            companyId: 'company-1',
            workOrderId: 'work-order-1',
            userId: 'user-1',
            content: 'Ready',
            attachments: [{ id: 'file-1' }],
        });
        expect(mocks.broadcastComment).toHaveBeenCalledWith(
            'work-order-1',
            { id: 'comment-1', content: 'Ready' },
        );
        expect(result.res.statusCode).toBe(201);

        await call('post', '/:id/comments', request({
            body: { content: 'No attachments' },
        }));
        expect(mocks.createComment).toHaveBeenLastCalledWith(
            expect.objectContaining({ attachments: [] }),
        );

        const failure = new Error('create failed');
        mocks.createComment.mockRejectedValueOnce(failure);
        result = await call('post', '/:id/comments', request({
            body: { content: 'Failure' },
        }));
        expect(result.next).toHaveBeenCalledWith(failure);
    });

    it('validates updates and preserves optional attachment semantics', async () => {
        let result = await call('put', '/:id/comments/:commentId', request({
            params: { id: 'work-order-1', commentId: 'comment-1' },
            body: { content: '' },
        }));
        expect(result.res.statusCode).toBe(400);
        expect((result.res.body as any).error.code).toBe('INVALID_CONTENT');

        result = await call('put', '/:id/comments/:commentId', request({
            params: { id: 'work-order-1', commentId: 'comment-1' },
            body: { content: '  Updated  ', attachments: [{ id: 'file-2' }] },
        }));
        expect(mocks.updateComment).toHaveBeenCalledWith(
            'company-1',
            'work-order-1',
            'comment-1',
            'user-1',
            false,
            'Updated',
            [{ id: 'file-2' }],
        );
        expect(mocks.broadcastComment).toHaveBeenCalledWith(
            'work-order-1',
            { id: 'comment-1', content: 'Updated', isUpdate: true },
        );
        expect(result.res.statusCode).toBe(200);
    });

    it.each(['ADMIN', 'SUPER_ADMIN'])(
        'allows %s to update comments as an administrator',
        async (role) => {
            await call('put', '/:id/comments/:commentId', request({
                user: { id: 'admin-1', companyId: 'company-1', role },
                params: { id: 'work-order-1', commentId: 'comment-1' },
                body: { content: 'Admin update' },
            }));
            expect(mocks.updateComment).toHaveBeenCalledWith(
                'company-1',
                'work-order-1',
                'comment-1',
                'admin-1',
                true,
                'Admin update',
                undefined,
            );
        },
    );

    it('forwards update failures', async () => {
        const failure = new Error('update failed');
        mocks.updateComment.mockRejectedValueOnce(failure);
        const { next } = await call('put', '/:id/comments/:commentId', request({
            params: { id: 'work-order-1', commentId: 'comment-1' },
            body: { content: 'Updated' },
        }));
        expect(next).toHaveBeenCalledWith(failure);
    });

    it.each([
        ['TECHNICIAN', false],
        ['ADMIN', true],
        ['SUPER_ADMIN', true],
    ])('deletes as %s with admin flag %s', async (role, isAdmin) => {
        const { res } = await call('delete', '/:id/comments/:commentId', request({
            user: { id: 'user-1', companyId: 'company-1', role },
            params: { id: 'work-order-1', commentId: 'comment-1' },
        }));
        expect(mocks.deleteComment).toHaveBeenCalledWith(
            'company-1',
            'work-order-1',
            'comment-1',
            'user-1',
            isAdmin,
        );
        expect(mocks.broadcastComment).toHaveBeenCalledWith(
            'work-order-1',
            { id: 'comment-1', isDeleted: true },
        );
        expect(res.body).toEqual({
            success: true,
            message: 'Comment deleted successfully',
        });
    });

    it('forwards deletion failures', async () => {
        const failure = new Error('delete failed');
        mocks.deleteComment.mockRejectedValueOnce(failure);
        const { next } = await call('delete', '/:id/comments/:commentId', request({
            params: { id: 'work-order-1', commentId: 'comment-1' },
        }));
        expect(next).toHaveBeenCalledWith(failure);
    });
});
