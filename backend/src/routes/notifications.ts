import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import logger from '../config/logger';
import { NotificationType } from '@prisma/client';
import { errorResponse } from '../utils/errors';
import { HttpError } from '../utils/errors';
import { reconcileGenericEmailOutbox } from '../services/emailOutboxReconciliationService';
import {
    authorizeNotificationAction,
    NotificationActionAuthorizationError,
} from '../services/notificationActionAuthorizationService';

const router = Router();

// Get notifications for the current user
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { unreadOnly, type } = req.query;
        const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20) || 20));
        const page = Math.max(1, Number(req.query.page ?? 1) || 1);

        const whereClause: any = { userId: user.id };
        if (unreadOnly === 'true') {
            whereClause.isRead = false;
        }
        if (typeof type === 'string') {
            if (!Object.values(NotificationType).includes(type as NotificationType)) {
                errorResponse(res, 400, 'Invalid notification type', 'INVALID_NOTIFICATION_TYPE');
                return;
            }
            whereClause.type = type as NotificationType;
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [notifications, total, unreadCount] = await Promise.all([
            db.notification.findMany({
            where: { ...whereClause, companyId: user.companyId },
                orderBy: { createdAt: 'desc' },
                skip,
                take: Number(limit)
            }),
            db.notification.count({ where: { ...whereClause, companyId: user.companyId } }),
            db.notification.count({ where: { userId: user.id, companyId: user.companyId, isRead: false } })
        ]);

        res.json({
            success: true,
            data: notifications,
            unreadCount,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        logger.error('Error fetching notifications', { error });
        errorResponse(res, 500, 'Failed to fetch notifications', 'NOTIFICATIONS_FETCH_FAILED');
    }
});

// Get unread count
router.get('/unread-count', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const count = await db.notification.count({
            where: { userId: req.user!.id, companyId: req.user!.companyId, isRead: false }
        });
        res.json({ success: true, data: { count } });
    } catch {
        errorResponse(res, 500, 'Failed to get unread count', 'NOTIFICATIONS_UNREAD_COUNT_FAILED');
    }
});

router.post('/outbox/:id/email-reconciliation', authenticate, async (req: Request, res: Response) => {
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? req.body as Record<string, unknown>
            : {};
        const unknownFields = Object.keys(body).filter((field) => ![
            'expectedOutboxVersion',
            'decision',
            'reasonCode',
        ].includes(field));
        if (unknownFields.length > 0) {
            errorResponse(res, 400, 'Unsupported email reconciliation fields', 'EMAIL_RECONCILIATION_INVALID');
            return;
        }
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const data = await reconcileGenericEmailOutbox(db, {
            id: user.id,
            companyId: user.companyId,
            name: user.name,
            role: user.role,
        }, req.params.id, {
            expectedOutboxVersion: body.expectedOutboxVersion,
            decision: body.decision,
            reasonCode: body.reasonCode,
        });
        res.json({ success: true, data });
    } catch (error) {
        if (error instanceof HttpError) {
            errorResponse(res, error.statusCode, error.message, error.code);
            return;
        }
        logger.error('Email outbox reconciliation failed', {
            companyId: req.user?.companyId,
            outboxId: req.params.id,
            errorType: error instanceof Error ? error.name : typeof error,
        });
        errorResponse(res, 500, 'Failed to reconcile email delivery', 'EMAIL_RECONCILIATION_FAILED');
    }
});

// Re-authorize notification deep links at action time. Push/in-app payloads are
// snapshots and must never be treated as durable proof of role or facility access.
router.post('/:id/authorize-action', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const data = await authorizeNotificationAction(
            getTenantPrisma(user.companyId),
            { id: user.id, companyId: user.companyId, role: user.role },
            req.params.id,
        );
        res.json({ success: true, data });
    } catch (error) {
        if (error instanceof NotificationActionAuthorizationError) {
            errorResponse(res, error.status, error.message, error.code);
            return;
        }
        logger.error('Notification action authorization failed', {
            companyId: req.user?.companyId,
            userId: req.user?.id,
            notificationId: req.params.id,
            errorType: error instanceof Error ? error.name : typeof error,
        });
        errorResponse(res, 500, 'Failed to authorize notification action', 'NOTIFICATION_ACTION_FAILED');
    }
});

// Mark notification as read
router.patch('/:id/read', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const notification = await db.notification.findFirst({
            where: { id: req.params.id, userId: req.user!.id, companyId: req.user!.companyId }
        });

        if (!notification) {
            errorResponse(res, 404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
            return;
        }

        await db.notification.update({
            where: { id: req.params.id },
            data: { isRead: true }
        });

        res.json({ success: true, message: 'Notification marked as read' });
    } catch {
        errorResponse(res, 500, 'Failed to update notification', 'NOTIFICATION_UPDATE_FAILED');
    }
});

// Mark all notifications as read
router.patch('/read-all', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        await db.notification.updateMany({
            where: { userId: req.user!.id, companyId: req.user!.companyId, isRead: false },
            data: { isRead: true }
        });

        res.json({ success: true, message: 'All notifications marked as read' });
    } catch {
        errorResponse(res, 500, 'Failed to update notifications', 'NOTIFICATIONS_UPDATE_FAILED');
    }
});

// Delete a notification
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const notification = await db.notification.findFirst({
            where: { id: req.params.id, userId: req.user!.id, companyId: req.user!.companyId }
        });

        if (!notification) {
            errorResponse(res, 404, 'Notification not found', 'NOTIFICATION_NOT_FOUND');
            return;
        }

        await db.notification.delete({ where: { id: req.params.id } });

        res.json({ success: true, message: 'Notification deleted' });
    } catch {
        errorResponse(res, 500, 'Failed to delete notification', 'NOTIFICATION_DELETE_FAILED');
    }
});

export default router;
