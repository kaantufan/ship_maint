import { Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { NotificationType, SupportThreadStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';

const router = Router();
const invalid = (req: any, res: any) => { const errors = validationResult(req); if (errors.isEmpty()) return false; res.status(400).json({ error: { code: 'INVALID_SUPPORT_REQUEST', message: 'Support request is invalid.' } }); return true; };

router.get('/threads', requireAdminPermission('support.read'), query('companyId').optional().isUUID(), query('status').optional().isIn(Object.values(SupportThreadStatus)), async (req, res) => {
    if (invalid(req, res)) return;
    const threads = await prisma.supportThread.findMany({ where: { companyId: req.query.companyId as string || undefined, status: req.query.status as SupportThreadStatus || undefined }, orderBy: { lastMessageAt: 'desc' }, take: 200, include: { company: { select: { id: true, name: true } }, createdByUser: { select: { id: true, name: true, email: true } }, messages: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    res.json({ data: threads });
});

router.get('/threads/:id', requireAdminPermission('support.read'), param('id').isUUID(), async (req, res) => {
    if (invalid(req, res)) return;
    const thread = await prisma.supportThread.findUnique({ where: { id: req.params.id }, include: { company: { select: { id: true, name: true } }, createdByUser: { select: { id: true, name: true, email: true } }, messages: { orderBy: { createdAt: 'asc' }, include: { senderUser: { select: { id: true, name: true } } } } } });
    if (!thread) { res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_FOUND', message: 'Support thread not found.' } }); return; }
    await prisma.supportMessage.updateMany({ where: { threadId: thread.id, senderAdminId: null, readAt: null }, data: { readAt: new Date() } });
    res.json({ data: thread });
});

router.post('/threads/:id/reply', requireAdminPermission('support.reply'), requireAdminStepUp(), param('id').isUUID(), body('body').isString().trim().isLength({ min: 2, max: 5000 }), async (req, res) => {
    if (invalid(req, res)) return;
    const thread = await prisma.supportThread.findUnique({ where: { id: req.params.id }, select: { id: true, companyId: true, createdByUserId: true, status: true } });
    if (!thread || thread.status === SupportThreadStatus.CLOSED) { res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_AVAILABLE', message: 'This support thread is not available.' } }); return; }
    const [message] = await prisma.$transaction([
        prisma.supportMessage.create({ data: { threadId: thread.id, companyId: thread.companyId, senderAdminId: req.adminUser!.id, body: String(req.body.body).trim() } }),
        prisma.supportThread.update({ where: { id: thread.id }, data: { status: SupportThreadStatus.WAITING_FOR_USER, lastMessageAt: new Date() } }),
    ]);
    await prisma.notification.create({ data: { userId: thread.createdByUserId, companyId: thread.companyId, type: NotificationType.SYSTEM_ALERT, title: 'Support reply', message: 'An admin replied to your support message.', metadata: { source: 'SUPPORT_THREAD', threadId: thread.id } } });
    res.status(201).json({ data: message });
});

router.patch('/threads/:id', requireAdminPermission('support.reply'), requireAdminStepUp(), param('id').isUUID(), body('status').isIn(Object.values(SupportThreadStatus)), async (req, res) => {
    if (invalid(req, res)) return;
    const updated = await prisma.supportThread.updateMany({ where: { id: req.params.id }, data: { status: req.body.status } });
    if (!updated.count) { res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_FOUND', message: 'Support thread not found.' } }); return; }
    res.status(204).send();
});

export default router;
