import { NextFunction, Request, Response, Router } from 'express';
import { body, param, validationResult } from 'express-validator';
import { NotificationType, SupportThreadStatus, UserRole } from '@prisma/client';
import { authenticate } from '../middleware';
import rateLimit from 'express-rate-limit';
import { getTenantPrisma } from '../config/tenantPrisma';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { queueSupportThreadOperatorNotice } from '../services/supportOperatorNotice';

const router = Router();
router.use(authenticate);
// Express 4 does not catch rejected async handlers; forward them to the error handler.
const handle = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const invalid = (req: any, res: any) => { const errors = validationResult(req); if (errors.isEmpty()) return false; res.status(400).json({ error: { code: 'INVALID_SUPPORT_REQUEST', message: 'Support message is invalid.' } }); return true; };

router.get('/threads', handle(async (req, res) => {
    const db = getTenantPrisma(req.user!.companyId);
    const threads = await db.supportThread.findMany({ where: { createdByUserId: req.user!.id }, orderBy: { lastMessageAt: 'desc' }, include: { messages: { orderBy: { createdAt: 'asc' }, take: 100, include: { senderUser: { select: { id: true, name: true } } } } } });
    res.json({ data: threads });
}));

// One user must not be able to flood the operator inbox (it lists the newest 200 threads).
export const supportThreadCreateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    keyGenerator: (req: Request) => req.user!.id,
    store: createRateLimitStore('support-thread-create'),
    message: { error: { code: 'SUPPORT_THREAD_RATE_LIMITED', message: 'Too many support requests. Please try again later.' } },
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
});

router.post('/threads', supportThreadCreateLimiter, body('subject').isString().trim().isLength({ min: 3, max: 160 }), body('body').isString().trim().isLength({ min: 2, max: 5000 }), handle(async (req, res) => {
    if (invalid(req, res)) return;
    const db = getTenantPrisma(req.user!.companyId);
    const thread = await db.supportThread.create({ data: { companyId: req.user!.companyId, createdByUserId: req.user!.id, subject: String(req.body.subject).trim(), messages: { create: { companyId: req.user!.companyId, senderUserId: req.user!.id, body: String(req.body.body).trim() } } }, include: { messages: true } });
    const admins = await db.user.findMany({ where: { companyId: req.user!.companyId, role: UserRole.ADMIN, isActive: true }, select: { id: true } });
    if (admins.length) await db.notification.createMany({ data: admins.map((admin) => ({ userId: admin.id, companyId: req.user!.companyId, type: NotificationType.SYSTEM_ALERT, title: thread.subject, message: 'A new support message is waiting.', metadata: { source: 'SUPPORT_THREAD', threadId: thread.id } })) });
    await queueSupportThreadOperatorNotice(thread);
    res.status(201).json({ data: thread });
}));

router.get('/threads/:id', param('id').isUUID(), handle(async (req, res) => {
    if (invalid(req, res)) return;
    const db = getTenantPrisma(req.user!.companyId);
    const threadId = String(req.params?.id ?? '');
    const thread = await db.supportThread.findFirst({ where: { id: threadId, createdByUserId: req.user!.id }, include: { messages: { orderBy: { createdAt: 'asc' }, include: { senderUser: { select: { id: true, name: true } } } } } });
    if (!thread) { res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_FOUND', message: 'Support thread not found.' } }); return; }
    await db.supportMessage.updateMany({ where: { threadId: thread.id, senderUserId: null, readAt: null }, data: { readAt: new Date() } });
    res.json({ data: thread });
}));

router.post('/threads/:id/messages', param('id').isUUID(), body('body').isString().trim().isLength({ min: 2, max: 5000 }), handle(async (req, res) => {
    if (invalid(req, res)) return;
    const db = getTenantPrisma(req.user!.companyId);
    const threadId = String(req.params?.id ?? '');
    const thread = await db.supportThread.findFirst({ where: { id: threadId, createdByUserId: req.user!.id } });
    if (!thread || thread.status === SupportThreadStatus.CLOSED) { res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_AVAILABLE', message: 'This support thread is not available.' } }); return; }
    const [message] = await db.$transaction([
        db.supportMessage.create({ data: { threadId: thread.id, companyId: req.user!.companyId, senderUserId: req.user!.id, body: String(req.body.body).trim() } }),
        db.supportThread.update({ where: { id: thread.id }, data: { status: SupportThreadStatus.OPEN, lastMessageAt: new Date() } }),
    ]);
    res.status(201).json({ data: message });
}));

export default router;
