import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { broadcastComment } from '../socket/socketServer';
import {
    createComment,
    getCommentsByWorkOrder,
    deleteComment,
    updateComment
} from '../services/workOrderCommentService';
import { UserRole } from '@prisma/client';
import { assertWorkOrderAccess } from '../middleware/facilityAccess';
import { getTenantPrisma } from '../config/tenantPrisma';

const router = Router();

// All routes require authentication
router.use(authenticate);

// Every comment operation is scoped to a work order. Resolve tenant + facility
// access once for the shared :id parameter before reading or mutating comments.
router.param('id', async (req, res, next, workOrderId) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const workOrder = await db.workOrder.findFirst({
            where: { id: workOrderId, companyId: req.user!.companyId },
            select: { facilityId: true },
        });
        if (!workOrder?.facilityId || !(await assertWorkOrderAccess(req.user!, workOrderId, workOrder.facilityId))) {
            res.status(404).json({
                error: { code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found or inaccessible' }
            });
            return;
        }
        res.locals.workOrderFacilityId = workOrder.facilityId;
        next();
    } catch (error) {
        next(error);
    }
});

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
    requireRole('TECHNICIAN'),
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
            broadcastComment(companyId, res.locals.workOrderFacilityId, workOrderId, comment);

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
    requireRole('TECHNICIAN'),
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
                workOrderId,
                commentId,
                userId,
                isAdmin,
                content.trim(),
                attachments
            );

            // Broadcast update to Socket.io room
            broadcastComment(companyId, res.locals.workOrderFacilityId, workOrderId, { ...comment, isUpdate: true });

            res.json({
                success: true,
                data: comment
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
            const userId = req.user!.id;
            const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;

            await deleteComment(companyId, workOrderId, commentId, userId, isAdmin);

            // Broadcast deletion to Socket.io room
            broadcastComment(companyId, res.locals.workOrderFacilityId, workOrderId, { id: commentId, isDeleted: true });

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
