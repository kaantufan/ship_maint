import { Router, Request, Response } from 'express';
import { body, query, validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { FeedbackType, FeedbackStatus, UserRole } from '@prisma/client';
import {authenticate, requireRole} from '../middleware';
import { sendMail } from '../config/email';
import { safeEmailErrorMetadata } from '../utils/emailSafety';
import logger from '../config/logger';

const router = Router();

// All feedback routes require authentication
router.use(authenticate);

// ============================================
// CREATE FEEDBACK — Any authenticated user
// ============================================
router.post('/',
    body('type').isIn(['BUG', 'FEATURE_REQUEST', 'IMPROVEMENT', 'OTHER']),
    body('title').isString().trim().isLength({ min: 3, max: 200 }),
    body('description').isString().trim().isLength({ min: 10, max: 5000 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const { type, title, description } = req.body;
            const db = getTenantPrisma(req.user!.companyId);

            // userNameSnapshot column added in V7.2 migration — cast until Prisma client is regenerated.
            const feedback = await db.feedback.create({
                data: {
                    type: type as FeedbackType,
                    title,
                    description,
                    userId: req.user!.id,
                    companyId: req.user!.companyId,
                    ...({ userNameSnapshot: req.user!.name } as any)},
                include: {
                    user: { select: { id: true, name: true, email: true } }}});

            // Notify admin via email (non-blocking)
            notifyAdminOfFeedback(req.user!.companyId, feedback, req.user!.name).catch((error) => {
                logger.warn('Admin feedback notification failed', {
                    feedbackId: feedback.id,
                    ...safeEmailErrorMetadata(error),
                });
            });

            logger.info('Feedback created', { feedbackId: feedback.id, type, userId: req.user!.id });

            res.status(201).json({ success: true, data: feedback });
        } catch (error) {
            logger.error('Create feedback error', { error });
            res.status(500).json({ success: false, error: 'Failed to submit feedback' });
        }
    }
);

// ============================================
// LIST FEEDBACK — Admin sees all, user sees own
// ============================================
router.get('/',
    query('status').optional().isIn(['NEW', 'REVIEWED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED']),
    query('type').optional().isIn(['BUG', 'FEATURE_REQUEST', 'IMPROVEMENT', 'OTHER']),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const isAdminUser = req.user!.role === UserRole.ADMIN;
            const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));
            const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 20));
            const skip = (page - 1) * limit;

            const where: any = {};

            // Non-admin users can only see their own feedback
            if (!isAdminUser) {
                where.userId = req.user!.id;
            }

            if (req.query.status) {
                where.status = req.query.status as FeedbackStatus;
            }
            if (req.query.type) {
                where.type = req.query.type as FeedbackType;
            }

            const [feedback, total] = await Promise.all([
                db.feedback.findMany({
                    where,
                    include: {
                        user: { select: { id: true, name: true, email: true, role: true } }},
                    orderBy: { createdAt: 'desc' },
                    skip,
                    take: limit}),
                db.feedback.count({ where }),
            ]);

            res.json({
                success: true,
                data: feedback,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit)}});
        } catch (error) {
            logger.error('List feedback error', { error });
            res.status(500).json({ success: false, error: 'Failed to load feedback' });
        }
    }
);

// ============================================
// GET FEEDBACK STATS — Admin only
// ============================================
router.get('/stats',
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);

            const [byStatus, byType, total] = await Promise.all([
                db.feedback.groupBy({
                    by: ['status'],
                    _count: true}) as Promise<Array<{ status: string; _count: number }>>,
                db.feedback.groupBy({
                    by: ['type'],
                    _count: true}) as Promise<Array<{ type: string; _count: number }>>,
                db.feedback.count(),
            ]);

            res.json({
                success: true,
                data: {
                    total,
                    byStatus: Object.fromEntries(byStatus.map(s => [s.status, s._count])),
                    byType: Object.fromEntries(byType.map(t => [t.type, t._count]))}});
        } catch (error) {
            logger.error('Feedback stats error', { error });
            res.status(500).json({ success: false, error: 'Failed to load stats' });
        }
    }
);

// ============================================
// UPDATE FEEDBACK STATUS — Admin only
// ============================================
router.patch('/:id',
    requireRole('ADMIN'),
    body('status').optional().isIn(['NEW', 'REVIEWED', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED']),
    body('adminNote').optional().isString().trim().isLength({ max: 2000 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { id } = req.params;
            const { status, adminNote } = req.body;

            const existing = await db.feedback.findFirst({ where: { id } });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Feedback not found' });
                return;
            }

            const data: any = {};
            if (status) data.status = status as FeedbackStatus;
            if (adminNote !== undefined) data.adminNote = adminNote;

            const updated = await db.feedback.update({
                where: { id },
                data,
                include: {
                    user: { select: { id: true, name: true, email: true } }}});

            logger.info('Feedback updated', { feedbackId: id, status, adminId: req.user!.id });

            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Update feedback error', { error });
            res.status(500).json({ success: false, error: 'Failed to update feedback' });
        }
    }
);

// ============================================
// DELETE FEEDBACK — Admin or owner
// ============================================
router.delete('/:id',
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const { id } = req.params;

            const existing = await db.feedback.findFirst({ where: { id } });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Feedback not found' });
                return;
            }

            // Only admin or the original author can delete
            if (req.user!.role !== UserRole.ADMIN && existing.userId !== req.user!.id) {
                res.status(403).json({ success: false, error: 'Not authorized to delete this feedback' });
                return;
            }

            await db.feedback.delete({ where: { id } });

            logger.info('Feedback deleted', { feedbackId: id, userId: req.user!.id });

            res.json({ success: true, message: 'Feedback deleted' });
        } catch (error) {
            logger.error('Delete feedback error', { error });
            res.status(500).json({ success: false, error: 'Failed to delete feedback' });
        }
    }
);

// ============================================
// Helper: Notify company admin of new feedback
// ============================================
async function notifyAdminOfFeedback(companyId: string, feedback: any, userName: string) {
    try {
        const admins = await prisma.user.findMany({
            where: { companyId, role: UserRole.ADMIN, isActive: true },
            select: { email: true, name: true }});

        const typeLabels: Record<string, string> = {
            BUG: 'Bug Report',
            FEATURE_REQUEST: 'Feature Request',
            IMPROVEMENT: 'Improvement',
            OTHER: 'Other'};

        const APP_NAME = process.env.APP_NAME || 'Neryth';
        const APP_URL = process.env.APP_URL || 'http://localhost:5173';

        for (const admin of admins) {
            await sendMail({
                to: admin.email,
                subject: `${APP_NAME} — New Feedback: ${feedback.title}`,
                html: `
                    <div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 20px auto; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
                        <div style="background: #0f766e; padding: 20px 28px;">
                            <h1 style="color: #fff; font-size: 18px; margin: 0;">${APP_NAME} — New Feedback</h1>
                        </div>
                        <div style="padding: 28px;">
                            <p style="color: #44403c; font-size: 14px; margin: 0 0 12px;">Hi <strong>${admin.name}</strong>,</p>
                            <p style="color: #44403c; font-size: 14px; margin: 0 0 16px;"><strong>${userName}</strong> submitted new feedback:</p>
                            <div style="background: #f5f5f4; border-radius: 8px; padding: 16px; margin: 12px 0;">
                                <p style="margin: 4px 0; font-size: 12px; color: #78716c; text-transform: uppercase; letter-spacing: 0.5px;">Type</p>
                                <p style="margin: 4px 0; font-size: 15px; font-weight: 600; color: #1c1917;">${typeLabels[feedback.type] || feedback.type}</p>
                                <p style="margin: 12px 0 4px; font-size: 12px; color: #78716c; text-transform: uppercase; letter-spacing: 0.5px;">Title</p>
                                <p style="margin: 4px 0; font-size: 15px; font-weight: 600; color: #1c1917;">${feedback.title}</p>
                                <p style="margin: 12px 0 4px; font-size: 12px; color: #78716c; text-transform: uppercase; letter-spacing: 0.5px;">Description</p>
                                <p style="margin: 4px 0; font-size: 14px; color: #44403c;">${feedback.description}</p>
                            </div>
                            <p style="text-align: center; margin: 20px 0 0;">
                                <a href="${APP_URL}/settings?tab=feedback" style="display: inline-block; background: #0f766e; color: #fff; text-decoration: none; padding: 10px 24px; border-radius: 8px; font-weight: 600; font-size: 14px;">View Feedback</a>
                            </p>
                        </div>
                    </div>
                `});
        }
    } catch (error) {
        logger.error('Failed to submit admin feedback notification', {
            companyId,
            feedbackId: feedback.id,
            ...safeEmailErrorMetadata(error),
        });
    }
}

export default router;
