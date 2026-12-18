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
    documentFindMany: vi.fn(),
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
        document: { findMany: mocks.documentFindMany },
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

    it('never selects the author e-mail, on the history a REQUESTER reads or on any write', async () => {
        const id = '11111111-1111-4111-8111-111111111111';
        await invoke('get', '/:id/comments', createMockReq({
            user: createMockUser({ id: 'requester-1', role: UserRole.REQUESTER }), params: { id }, query: {},
        }), createMockRes(), vi.fn());
        await invoke('post', '/:id/comments', createMockReq({
            user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }), params: { id }, body: { content: 'hello' },
        }), createMockRes(), vi.fn());
        await invoke('put', '/:id/comments/:commentId', createMockReq({
            user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }),
            params: { id, commentId: '22222222-2222-4222-8222-222222222222' },
            body: { content: 'updated' },
        }), createMockRes(), vi.fn());

        const authorSelect = { user: { select: { id: true, name: true } } };
        expect(mocks.commentFindMany).toHaveBeenCalledWith(expect.objectContaining({ include: authorSelect }));
        expect(mocks.commentCreate).toHaveBeenCalledWith(expect.objectContaining({ include: authorSelect }));
        expect(mocks.commentUpdate).toHaveBeenCalledWith(expect.objectContaining({ include: authorSelect }));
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

    describe('photo attachments are work-order documents', () => {
        const WO = '11111111-1111-4111-8111-111111111111';
        const DOC_A = '22222222-2222-4222-8222-222222222222';
        const DOC_B = '33333333-3333-4333-8333-333333333333';
        const post = async (body: unknown) => {
            const req = createMockReq({ user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }), params: { id: WO }, body });
            const res = createMockRes();
            const next = vi.fn();
            await invoke('post', '/:id/comments', req, res, next);
            return { res, next };
        };

        it('stores name and type from the document rows of this work order, and allows a photo-only comment', async () => {
            mocks.documentFindMany.mockResolvedValue([
                { id: DOC_B, fileName: 'seal.jpg', fileType: 'image/jpeg' },
                { id: DOC_A, fileName: 'pump.png', fileType: 'image/png' },
            ]);
            const { res } = await post({ attachments: [{ documentId: DOC_A, name: 'spoofed.exe', type: 'text/html' }, { documentId: DOC_B }, { documentId: DOC_A }] });

            expect(res.statusCode).toBe(201);
            expect(mocks.documentFindMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { companyId: 'company-1', workOrderId: WO, id: { in: [DOC_A, DOC_B] } },
            }));
            expect(mocks.commentCreate).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    content: '',
                    attachments: [
                        { documentId: DOC_A, name: 'pump.png', type: 'image/png' },
                        { documentId: DOC_B, name: 'seal.jpg', type: 'image/jpeg' },
                    ],
                }),
            }));
        });

        it('rejects a document that does not belong to this work order inside the lock', async () => {
            mocks.documentFindMany.mockResolvedValue([]);
            const { next } = await post({ content: 'see photo', attachments: [{ documentId: DOC_A }] });

            expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_ATTACHMENTS', statusCode: 400 }));
            expect(mocks.commentCreate).not.toHaveBeenCalled();
            expect(mocks.broadcastComment).not.toHaveBeenCalled();
        });

        it.each([
            ['a browser blob URL', [{ url: 'blob:https://app/x', type: 'image/png', name: 'x.png' }]],
            ['a non-array value', { documentId: DOC_A }],
            ['too many attachments', Array.from({ length: 11 }, () => ({ documentId: DOC_A }))],
        ])('rejects %s before touching the database', async (_label, attachments) => {
            const { res } = await post({ content: 'hello', attachments });

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_ATTACHMENTS');
            expect(mocks.withLockedWorkOrderAccess).not.toHaveBeenCalled();
        });

        it('still requires text when there is no attachment', async () => {
            const { res } = await post({ content: '   ', attachments: [] });
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_CONTENT');
        });

        it('keeps stored attachments when an edit sends none and validates them when it does', async () => {
            const put = async (body: unknown) => {
                const req = createMockReq({
                    user: createMockUser({ id: 'user-1', role: UserRole.TECHNICIAN }),
                    params: { id: WO, commentId: 'comment-1' },
                    body,
                });
                const res = createMockRes();
                const next = vi.fn();
                await invoke('put', '/:id/comments/:commentId', req, res, next);
                return { res, next };
            };

            await put({ content: 'text only' });
            expect(mocks.commentUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ data: { content: 'text only' } }));

            const bad = await put({ content: 'x', attachments: [{ url: 'blob:x' }] });
            expect(bad.res.statusCode).toBe(400);

            mocks.documentFindMany.mockResolvedValue([{ id: DOC_A, fileName: 'pump.png', fileType: 'image/png' }]);
            await put({ content: 'with photo', attachments: [{ documentId: DOC_A }] });
            expect(mocks.commentUpdate).toHaveBeenLastCalledWith(expect.objectContaining({
                data: { content: 'with photo', attachments: [{ documentId: DOC_A, name: 'pump.png', type: 'image/png' }] },
            }));
        });
    });
});
