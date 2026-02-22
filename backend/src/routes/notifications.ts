import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import logger from '../config/logger';
import { NotificationType } from '@prisma/client';

const router = Router();

// Get notifications for the current user
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { unreadOnly, type, limit = 20, page = 1 } = req.query;

        const whereClause: any = { userId: user.id };
        if (unreadOnly === 'true') {
            whereClause.isRead = false;
        }
        if (typeof type === 'string') {
            if (!(type in NotificationType)) {
                res.status(400).json({ success: false, error: 'Invalid notification type' });
                return;
            }
            whereClause.type = type as NotificationType;
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [notifications, total, unreadCount] = await Promise.all([
            db.notification.findMany({
                where: whereClause,
                orderBy: { createdAt: 'desc' },
                skip,
                take: Number(limit)
            }),
            db.notification.count({ where: whereClause }),
            db.notification.count({ where: { userId: user.id, isRead: false } })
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
        res.status(500).json({ success: false, error: 'Failed to fetch notifications' });
    }
});

// Get unread count
router.get('/unread-count', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const count = await db.notification.count({
            where: { userId: req.user!.id, isRead: false }
        });
        res.json({ success: true, data: { count } });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to get unread count' });
    }
});

// Mark notification as read
router.patch('/:id/read', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const notification = await db.notification.findFirst({
            where: { id: req.params.id, userId: req.user!.id }
        });

        if (!notification) {
            res.status(404).json({ success: false, error: 'Notification not found' });
            return;
        }

        await db.notification.update({
            where: { id: req.params.id },
            data: { isRead: true }
        });

        res.json({ success: true, message: 'Notification marked as read' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to update notification' });
    }
});

// Mark all notifications as read
router.patch('/read-all', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        await db.notification.updateMany({
            where: { userId: req.user!.id, isRead: false },
            data: { isRead: true }
        });

        res.json({ success: true, message: 'All notifications marked as read' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to update notifications' });
    }
});

// Delete a notification
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const notification = await db.notification.findFirst({
            where: { id: req.params.id, userId: req.user!.id }
        });

        if (!notification) {
            res.status(404).json({ success: false, error: 'Notification not found' });
            return;
        }

        await db.notification.delete({ where: { id: req.params.id } });

        res.json({ success: true, message: 'Notification deleted' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to delete notification' });
    }
});

export default router;
