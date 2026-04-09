import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth';
import { broadcastComment } from '../socket/socketServer';
import {
    createComment,
    getCommentsByWorkOrder,
    deleteComment,
    updateComment
} from '../services/workOrderCommentService';
import { UserRole } from '@prisma/client';

const router = Router();

// All routes require authentication
router.use(authenticate);

// GET /api/work-orders/:id/comments — Get comment history
router.get('/:id/comments', async (req, res, next) => {
    try {
        const { id: workOrderId } = req.params;
        const companyId = req.user!.companyId;

        // Parse pagination params
        const limit = Math.min(parseInt(req.query.limit as string) || 50, 100);
        const offset = parseInt(req.query.offset as string) || 0;

        const { comments, total } = await getCommentsByWorkOrder(
            companyId,
            workOrderId,
            { limit, offset }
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
    authorize(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.TECHNICIAN),
    async (req, res, next) => {
        try {
            const { id: workOrderId } = req.params;
            const companyId = req.user!.companyId;
            const userId = req.user!.id;

            const { content, attachments } = req.body;

            // Validate content
            if (!content || typeof content !== 'string' || content.trim().length === 0) {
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

            // Validate attachments if provided
            if (attachments && !Array.isArray(attachments)) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_ATTACHMENTS', message: 'Attachments must be an array' }
                });
                return;
            }

            const comment = await createComment({
                companyId,
                workOrderId,
                userId,
                content: content.trim(),
                attachments: attachments || []
            });

            // Broadcast to Socket.io room for real-time updates
            broadcastComment(workOrderId, comment);

            res.status(201).json({
                success: true,
                data: comment
            });
        } catch (error) {
            next(error);
        }
    }
);

// PUT /api/work-orders/:id/comments/:commentId — Update comment
router.put(
    '/:id/comments/:commentId',
    authorize(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.TECHNICIAN),
    async (req, res, next) => {
        try {
            const { id: workOrderId, commentId } = req.params;
            const companyId = req.user!.companyId;
            const userId = req.user!.id;
            const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;

            const { content, attachments } = req.body;

            // Validate content
            if (!content || typeof content !== 'string' || content.trim().length === 0) {
                res.status(400).json({
                    success: false,
                    error: { code: 'INVALID_CONTENT', message: 'Comment content is required' }
                });
                return;
            }

            const comment = await updateComment(
                companyId,
                commentId,
                userId,
                isAdmin,
                content.trim(),
                attachments
            );

            // Broadcast update to Socket.io room
            broadcastComment(workOrderId, { ...comment, isUpdate: true });

            res.json({
                success: true,
                data: comment
            });
        } catch (error: any) {
            if (error.message === 'Comment not found') {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Comment not found' }
                });
                return;
            }
            if (error.message === 'Not authorized to edit this comment') {
                res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Not authorized to edit this comment' }
                });
                return;
            }
            next(error);
        }
    }
);

// DELETE /api/work-orders/:id/comments/:commentId — Delete comment
router.delete(
    '/:id/comments/:commentId',
    async (req, res, next) => {
        try {
            const { id: workOrderId, commentId } = req.params;
            const companyId = req.user!.companyId;
            const userId = req.user!.id;
            const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;

            await deleteComment(companyId, commentId, userId, isAdmin);

            // Broadcast deletion to Socket.io room
            broadcastComment(workOrderId, { id: commentId, isDeleted: true });

            res.json({
                success: true,
                message: 'Comment deleted successfully'
            });
        } catch (error: any) {
            if (error.message === 'Comment not found') {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: 'Comment not found' }
                });
                return;
            }
            if (error.message === 'Not authorized to delete this comment') {
                res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Not authorized to delete this comment' }
                });
                return;
            }
            next(error);
        }
    }
);

export default router;
