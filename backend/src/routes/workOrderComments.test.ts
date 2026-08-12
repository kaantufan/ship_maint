import type { NextFunction, Request, Response } from 'express';
import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers/mockExpress';

const mocks = vi.hoisted(() => ({
    withLockedWorkOrderAccess: vi.fn(),
    broadcastComment: vi.fn(),
    commentFindMany: vi.fn(),
    commentCount: vi.fn(),
    commentFindFirst: vi.fn(),
    commentCreate: vi.fn(),
    commentUpdate: vi.fn(),
    commentDelete: vi.fn(),
    legacyCreate: vi.fn(),
    legacyList: vi.fn(),
    legacyUpdate: vi.fn(),
    legacyDelete: vi.fn(),
}));

vi.mock('../middleware/auth', () => ({
    authenticate: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

vi.mock('../middleware/requireRole', () => ({
    requireRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

vi.mock('../socket/middleware/socketAuth', () => ({
    withLockedWorkOrderAccess: mocks.withLockedWorkOrderAccess,
}));

vi.mock('../socket/socketServer', () => ({
    broadcastComment: mocks.broadcastComment,
}));

vi.mock('../services/workOrderCommentService', () => ({
    createComment: mocks.legacyCreate,
    getCommentsByWorkOrder: mocks.legacyList,
    updateComment: mocks.legacyUpdate,
    deleteComment: mocks.legacyDelete,
}));

import workOrderCommentsRouter from './workOrderComments';

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;
type RouterLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: Handler }>;
    };
};

function handler(method: string, path: string): Handler {
    const layers = (workOrderCommentsRouter as unknown as { stack: RouterLayer[] }).stack;
    const layer = layers.find((candidate) => candidate.route?.path === path && candidate.route.methods[method]);
    if (!layer?.route) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function invoke(
    method: string,
    path: string,
    req: unknown,
    res: unknown,
    next: NextFunction,
): Promise<unknown> {
    return handler(method, path)(req as Request, res as Response, next);
}

function transactionClient() {
    return {
        workOrderComment: {
            findMany: mocks.commentFindMany,
            count: mocks.commentCount,
            findFirst: mocks.commentFindFirst,
            create: mocks.commentCreate,
            update: mocks.commentUpdate,
            delete: mocks.commentDelete,
        },
    };
}

describe('work-order comment live authorization boundary', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.commentFindMany.mockResolvedValue([{ id: 'comment-1', content: 'hello' }]);
        mocks.commentCount.mockResolvedValue(1);
        mocks.commentFindFirst.mockResolvedValue({ id: 'comment-1', userId: 'user-1' });
        mocks.commentCreate.mockResolvedValue({ id: 'comment-1', content: 'hello' });
        mocks.commentUpdate.mockResolvedValue({ id: 'comment-1', content: 'updated' });
        mocks.commentDelete.mockResolvedValue({ id: 'comment-1' });
        mocks.withLockedWorkOrderAccess.mockImplementation((_identity, workOrderId, _role, operation) => operation(
            transactionClient(),
            {
                workOrderId,
                facilityId: 'facility-1',
                actor: { id: 'user-1', name: 'User One', role: UserRole.TECHNICIAN },
            },
        ));
    });

    it('reads comment history inside the locked current-access transaction', async () => {
        const req = createMockReq({
            user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }),
            params: { id: '11111111-1111-4111-8111-111111111111' },
            query: { limit: '20', offset: '0' },
        });
        const res = createMockRes();
        const next = vi.fn();

        await invoke('get', '/:id/comments', req, res, next);

        expect(mocks.withLockedWorkOrderAccess).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'user-1', companyId: 'company-1' }),
            req.params.id,
            UserRole.REQUESTER,
            expect.any(Function),
        );
        expect(mocks.commentFindMany).toHaveBeenCalledOnce();
        expect(mocks.commentCount).toHaveBeenCalledOnce();
        expect(mocks.legacyList).not.toHaveBeenCalled();
        expect(res.body.data.pagination).toMatchObject({ total: 1, limit: 20, offset: 0 });
    });

    it('creates and broadcasts only after the locked callback succeeds', async () => {
        const req = createMockReq({
            user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }),
            params: { id: '11111111-1111-4111-8111-111111111111' },
            body: { content: ' hello ' },
        });
        const res = createMockRes();
        const next = vi.fn();

        await invoke('post', '/:id/comments', req, res, next);

        expect(mocks.commentCreate).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: 'company-1',
                workOrderId: req.params.id,
                userId: 'user-1',
                userNameSnapshot: 'User One',
                content: 'hello',
            }),
        }));
        expect(mocks.legacyCreate).not.toHaveBeenCalled();
        expect(mocks.broadcastComment).toHaveBeenCalledWith(
            'company-1',
            'facility-1',
            req.params.id,
            expect.objectContaining({ id: 'comment-1' }),
        );
        expect(res.statusCode).toBe(201);
    });

    it('does not broadcast when a live authorization recheck rejects the write', async () => {
        mocks.withLockedWorkOrderAccess.mockRejectedValueOnce(new Error('assignment revoked'));
        const req = createMockReq({
            user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }),
            params: { id: '11111111-1111-4111-8111-111111111111' },
            body: { content: 'must not persist' },
        });
        const res = createMockRes();
        const next = vi.fn();

        await invoke('post', '/:id/comments', req, res, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'assignment revoked' }));
        expect(mocks.commentCreate).not.toHaveBeenCalled();
        expect(mocks.broadcastComment).not.toHaveBeenCalled();
    });

    it('denies a non-owner technician from updating another user comment inside the lock', async () => {
        mocks.commentFindFirst.mockResolvedValueOnce({ id: 'comment-1', userId: 'user-2' });
        const req = createMockReq({
            user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }),
            params: {
                id: '11111111-1111-4111-8111-111111111111',
                commentId: 'comment-1',
            },
            body: { content: 'unauthorized edit' },
        });
        const res = createMockRes();
        const next = vi.fn();

        await invoke('put', '/:id/comments/:commentId', req, res, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            code: 'COMMENT_FORBIDDEN',
            statusCode: 403,
        }));
        expect(mocks.commentUpdate).not.toHaveBeenCalled();
        expect(mocks.broadcastComment).not.toHaveBeenCalled();
    });

    it('uses the locked live admin role for cross-owner deletion', async () => {
        mocks.commentFindFirst.mockResolvedValueOnce({ id: 'comment-1', userId: 'user-2' });
        mocks.withLockedWorkOrderAccess.mockImplementationOnce(
            (_identity, workOrderId, _role, operation) => operation(
                transactionClient(),
                {
                    workOrderId,
                    facilityId: 'facility-1',
                    actor: { id: 'admin-1', name: 'Admin One', role: UserRole.ADMIN },
                },
            ),
        );
        const req = createMockReq({
            user: createMockUser({ id: 'admin-1', role: UserRole.ADMIN }),
            params: {
                id: '11111111-1111-4111-8111-111111111111',
                commentId: 'comment-1',
            },
        });
        const res = createMockRes();
        const next = vi.fn();

        await invoke('delete', '/:id/comments/:commentId', req, res, next);

        expect(mocks.commentDelete).toHaveBeenCalledWith({ where: { id: 'comment-1' } });
        expect(mocks.broadcastComment).toHaveBeenCalledWith(
            'company-1',
            'facility-1',
            req.params.id,
            { id: 'comment-1', isDeleted: true },
        );
        expect(next).not.toHaveBeenCalled();
    });
});
