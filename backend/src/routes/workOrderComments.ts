import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { broadcastComment } from '../socket/socketServer';
import { UserRole } from '@prisma/client';
import { isAdminRole } from '../config/rbac';
import { withLockedWorkOrderAccess } from '../socket/middleware/socketAuth';
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors';

const router = Router();

const MAX_COMMENT_ATTACHMENTS = 10;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INVALID_ATTACHMENTS = 'INVALID_ATTACHMENTS';

type AccessTransaction = Parameters<Parameters<typeof withLockedWorkOrderAccess>[3]>[0];

/**
 * A comment attachment is a reference to a document already uploaded to this work order
 * (POST /documents/upload/wo/:id), never a client-supplied URL. Returns null when malformed.
 */
function parseAttachmentIds(value: unknown): string[] | null {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > MAX_COMMENT_ATTACHMENTS) return null;
    const ids = value.map((item: unknown) => (
        item && typeof item === 'object' ? (item as { documentId?: unknown }).documentId : undefined
    ));
    if (!ids.every((id): id is string => typeof id === 'string' && UUID_PATTERN.test(id))) return null;
    return [...new Set(ids)];
}

/** Store name and type from the document row so a client cannot spoof them. */
async function resolveAttachments(tx: AccessTransaction, companyId: string, workOrderId: string, ids: string[]) {
    if (ids.length === 0) return [];
    const documents = await tx.document.findMany({
        where: { companyId, workOrderId, id: { in: ids } },
        select: { id: true, fileName: true, fileType: true },
    });
    if (documents.length !== ids.length) {
        throw new BadRequestError('Attachments must be documents of this work order', INVALID_ATTACHMENTS);
    }
    const byId = new Map(documents.map((document) => [document.id, document]));
    return ids.map((id) => {
        const document = byId.get(id)!;
        return { documentId: document.id, name: document.fileName, type: document.fileType };
    });
}

// All routes require authentication
router.use(authenticate);

function workOrderIdentity(req: Parameters<typeof authenticate>[0]) {
    const user = req.user!;
    return { userId: user.id, companyId: user.companyId, role: user.role };
}

// GET /api/work-orders/:id/comments — Get comment history
router.get('/:id/comments', async (req, res, next) => {
    try {
        const { id: workOrderId } = req.params;
        const companyId = req.user!.companyId;

        // Parse pagination params
        const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 100);
        const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);

        const { comments, total } = await withLockedWorkOrderAccess(
            workOrderIdentity(req),
            workOrderId,
            UserRole.REQUESTER,
            async (tx) => {
                const [comments, total] = await Promise.all([
                    tx.workOrderComment.findMany({
                        where: { companyId, workOrderId },
                        include: {
                            // Name only: REQUESTER reads this list, and an e-mail is personnel data.
                            user: { select: { id: true, name: true } },
                        },
                        orderBy: { createdAt: 'asc' },
                        take: limit,
                        skip: offset,
                    }),
                    tx.workOrderComment.count({ where: { companyId, workOrderId } }),
                ]);
                return { comments, total };
            },
        );

        res.json({
            success: true,
            data: {
                comments,
                pagination: {
                    total,
                    limit,
                    offset,
                    hasMore: offset + comments.length < total
                }
            }
        });
    } catch (error) {
        next(error);
    }
});

// POST /api/work-orders/:id/comments — Add comment
// VIEWER and REQUESTER cannot post comments
router.post(
    '/:id/comments',
    requireRole('TECHNICIAN'),
    async (req, res, next) => {
        try {
            const { id: workOrderId } = req.params;
            const companyId = req.user!.companyId;
            const { content = '', attachments } = req.body;

            const attachmentIds = parseAttachmentIds(attachments);
            if (!attachmentIds) {
                res.status(400).json({
                    success: false,
                    error: { code: INVALID_ATTACHMENTS, message: 'Attachments must be a list of work-order document ids' }
                });
                return;
            }

            // Validate content; a photo-only comment needs no text.
            if (typeof content !== 'string' || (content.trim().length === 0 && attachmentIds.length === 0)) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CONTENT', message: 'Comment content is required' }
                });
                return;
            }

            if (content.length > 5000) {
                res.status(400).json({
                    success: false,
                    error: { code: 'CONTENT_TOO_LONG', message: 'Comment exceeds 5000 characters' }
                });
                return;
            }

            const result = await withLockedWorkOrderAccess(
                workOrderIdentity(req),
                workOrderId,
                UserRole.TECHNICIAN,
                async (tx, access) => ({
                    facilityId: access.facilityId,
                    comment: await tx.workOrderComment.create({
                        data: {
                            companyId,
                            workOrderId,
                            userId: access.actor.id,
                            userNameSnapshot: access.actor.name,
                            content: content.trim(),
                            attachments: await resolveAttachments(tx, companyId, workOrderId, attachmentIds),
                        },
                        include: {
                            user: { select: { id: true, name: true } },
                        },
                    }),
                }),
            );

            // Broadcast to Socket.io room for real-time updates
            broadcastComment(companyId, result.facilityId, workOrderId, result.comment);

            res.status(201).json({
                success: true,
                data: result.comment
            });
        } catch (error) {
            next(error);
        }
    }
);

// PUT /api/work-orders/:id/comments/:commentId — Update comment
router.put(
    '/:id/comments/:commentId',
    requireRole('TECHNICIAN'),
    async (req, res, next) => {
        try {
            const { id: workOrderId, commentId } = req.params;
            const companyId = req.user!.companyId;
            const { content, attachments } = req.body;

            // Validate content
            if (!content || typeof content !== 'string' || content.trim().length === 0) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CONTENT', message: 'Comment content is required' }
                });
                return;
            }

            const attachmentIds = attachments === undefined ? null : parseAttachmentIds(attachments);
            if (attachments !== undefined && !attachmentIds) {
                res.status(400).json({
                    success: false,
                    error: { code: INVALID_ATTACHMENTS, message: 'Attachments must be a list of work-order document ids' }
                });
                return;
            }

            const result = await withLockedWorkOrderAccess(
                workOrderIdentity(req),
                workOrderId,
                UserRole.TECHNICIAN,
                async (tx, access) => {
                    const existing = await tx.workOrderComment.findFirst({
                        where: { id: commentId, companyId, workOrderId },
                        select: { id: true, userId: true, attachments: true },
                    });
                    if (!existing) throw new NotFoundError('Comment not found', 'COMMENT_NOT_FOUND');
                    if (existing.userId !== access.actor.id && !isAdminRole(access.actor.role)) {
                        throw new ForbiddenError('Not authorized to edit this comment', 'COMMENT_FORBIDDEN');
                    }
                    const comment = await tx.workOrderComment.update({
                        where: { id: existing.id },
                        data: {
                            content: content.trim(),
                            ...(attachmentIds ? { attachments: await resolveAttachments(tx, companyId, workOrderId, attachmentIds) } : {}),
                        },
                        include: {
                            user: { select: { id: true, name: true } },
                        },
                    });
                    return { facilityId: access.facilityId, comment };
                },
            );

            // Broadcast update to Socket.io room
            broadcastComment(companyId, result.facilityId, workOrderId, { ...result.comment, isUpdate: true });

            res.json({
                success: true,
                data: result.comment
            });
        } catch (error) {
            // Service throws NotFoundError / ForbiddenError — global errorHandler maps them.
            next(error);
        }
    }
);

// DELETE /api/work-orders/:id/comments/:commentId — Delete comment
router.delete(
    '/:id/comments/:commentId',
    requireRole('TECHNICIAN'),
    async (req, res, next) => {
        try {
            const { id: workOrderId, commentId } = req.params;
            const companyId = req.user!.companyId;
            const result = await withLockedWorkOrderAccess(
                workOrderIdentity(req),
                workOrderId,
                UserRole.TECHNICIAN,
                async (tx, access) => {
                    const existing = await tx.workOrderComment.findFirst({
                        where: { id: commentId, companyId, workOrderId },
                        select: { id: true, userId: true },
                    });
                    if (!existing) throw new NotFoundError('Comment not found', 'COMMENT_NOT_FOUND');
                    if (existing.userId !== access.actor.id && !isAdminRole(access.actor.role)) {
                        throw new ForbiddenError('Not authorized to delete this comment', 'COMMENT_FORBIDDEN');
                    }
                    await tx.workOrderComment.delete({ where: { id: existing.id } });
                    return { facilityId: access.facilityId };
                },
            );

            // Broadcast deletion to Socket.io room
            broadcastComment(companyId, result.facilityId, workOrderId, { id: commentId, isDeleted: true });

            res.json({
                success: true,
                message: 'Comment deleted successfully'
            });
        } catch (error) {
            // Service throws NotFoundError / ForbiddenError — global errorHandler maps them.
            next(error);
        }
    }
);

export default router;
