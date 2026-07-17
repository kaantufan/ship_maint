import { Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { NotificationType, SupportThreadStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { requireAdminPermission, requireAdminStepUp } from '../middleware/adminAuthorization';
import { writeAdminAudit } from '../services/adminAuditService';

const router = Router();

function invalid(req: any, res: any): boolean {
    const errors = validationResult(req);
    if (errors.isEmpty()) return false;
    res.status(400).json({ error: { code: 'INVALID_SUPPORT_REQUEST', message: 'Support message is invalid.' } });
    return true;
}

function isPlatformSupport(req: any): boolean {
    return req.adminUser?.role === 'PLATFORM_SUPPORT';
}

/**
 * Platform support is intentionally assignment-scoped. A missing assignment
 * must behave like a missing thread so it cannot be used as an existence oracle.
 */
function visibleThreadWhere(req: any, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ...extra,
        ...(isPlatformSupport(req) ? { assignedAdminId: req.adminUser!.id } : {}),
    };
}

const threadInclude = {
    company: { select: { id: true, name: true } },
    createdByUser: { select: { id: true, name: true, email: true } },
    messages: { orderBy: { createdAt: 'desc' as const }, take: 1 },
};

router.get(
    '/threads',
    requireAdminPermission('support.read'),
    query('companyId').optional().isUUID(),
    query('status').optional().isIn(Object.values(SupportThreadStatus)),
    async (req, res) => {
        if (invalid(req, res)) return;

        const threads = await prisma.supportThread.findMany({
            where: visibleThreadWhere(req, {
                companyId: (req.query.companyId as string) || undefined,
                status: (req.query.status as SupportThreadStatus) || undefined,
            }),
            orderBy: { lastMessageAt: 'desc' },
            take: 200,
            include: threadInclude,
        });
        res.json({ data: threads });
    },
);

router.get(
    '/threads/:id',
    requireAdminPermission('support.read'),
    param('id').isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;

        const thread = await prisma.supportThread.findFirst({
            where: visibleThreadWhere(req, { id: req.params.id }),
            include: {
                company: { select: { id: true, name: true } },
                createdByUser: { select: { id: true, name: true, email: true } },
                messages: {
                    orderBy: { createdAt: 'asc' },
                    include: { senderUser: { select: { id: true, name: true } } },
                },
            },
        });
        if (!thread) {
            res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_FOUND', message: 'Support thread not found.' } });
            return;
        }

        // Message read state is tenant-scoped even though the admin lookup is
        // platform-wide. This keeps the write path behind the tenant guard.
        const db = getTenantPrisma(thread.companyId);
        await db.supportMessage.updateMany({
            where: { threadId: thread.id, senderAdminId: null, readAt: null },
            data: { readAt: new Date() },
        });
        res.json({ data: thread });
    },
);

router.post(
    '/threads/:id/reply',
    requireAdminPermission('support.reply'),
    requireAdminStepUp(),
    param('id').isUUID(),
    body('body').isString().trim().isLength({ min: 2, max: 5000 }),
    async (req, res) => {
        if (invalid(req, res)) return;

        const thread = await prisma.supportThread.findFirst({
            where: visibleThreadWhere(req, { id: req.params.id }),
            select: { id: true, companyId: true, createdByUserId: true, status: true },
        });
        if (!thread || thread.status === SupportThreadStatus.CLOSED) {
            res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_AVAILABLE', message: 'This support thread is not available.' } });
            return;
        }

        const db = getTenantPrisma(thread.companyId);
        try {
            const message = await db.$transaction(async (tx) => {
                const created = await tx.supportMessage.create({
                    data: {
                        threadId: thread.id,
                        companyId: thread.companyId,
                        senderAdminId: req.adminUser!.id,
                        body: String(req.body.body).trim(),
                    },
                });
                // updateMany stays on the outer tenant transaction. The tenant
                // extension's id-based update() wrapper opens its own batch and
                // would break atomicity with the platform audit write.
                const threadUpdate = await tx.supportThread.updateMany({
                    where: { id: thread.id, status: thread.status },
                    data: { status: SupportThreadStatus.WAITING_FOR_USER, lastMessageAt: new Date() },
                });
                if (threadUpdate.count !== 1) throw new Error('Support thread changed before reply commit');
                await tx.notification.create({
                    data: {
                        userId: thread.createdByUserId,
                        companyId: thread.companyId,
                        type: NotificationType.SYSTEM_ALERT,
                        title: 'Support reply',
                        message: 'An admin replied to your support message.',
                        metadata: { source: 'SUPPORT_THREAD', threadId: thread.id },
                    },
                });
                await writeAdminAudit({
                    actor: { id: req.adminUser!.id, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                    action: 'ADMIN_SUPPORT_REPLY',
                    requestId: req.requestId,
                    sessionId: req.adminSessionId,
                    request: { method: req.method, ipAddress: req.ip },
                    target: {
                        companyId: thread.companyId,
                        userId: thread.createdByUserId,
                        metadata: { threadId: thread.id },
                    },
                    result: { status: 'committed' },
                }, tx as any);
                return created;
            });
            res.status(201).json({ data: message });
        } catch {
            // Privileged support mutations are not allowed to commit without
            // their platform audit record. Prisma rolls this transaction back.
            res.status(503).json({ error: { code: 'SUPPORT_AUDIT_UNAVAILABLE', message: 'Support reply was not committed.' } });
        }
    },
);

router.patch(
    '/threads/:id',
    requireAdminPermission('support.reply'),
    requireAdminStepUp(),
    param('id').isUUID(),
    body('status').optional().isIn(Object.values(SupportThreadStatus)),
    body('assignedAdminId').optional({ nullable: true }).isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;

        const hasAssignmentChange = Object.prototype.hasOwnProperty.call(req.body, 'assignedAdminId');
        const hasStatusChange = Object.prototype.hasOwnProperty.call(req.body, 'status');
        if (!hasAssignmentChange && !hasStatusChange) {
            res.status(400).json({ error: { code: 'INVALID_SUPPORT_REQUEST', message: 'A status or assignment change is required.' } });
            return;
        }
        if (hasAssignmentChange && isPlatformSupport(req)) {
            res.status(403).json({ error: { code: 'ADMIN_PERMISSION_DENIED', message: 'Support admins cannot assign support threads.' } });
            return;
        }

        const thread = await prisma.supportThread.findFirst({
            where: visibleThreadWhere(req, { id: req.params.id }),
            select: { id: true, companyId: true, createdByUserId: true, status: true, assignedAdminId: true },
        });
        if (!thread) {
            res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_FOUND', message: 'Support thread not found.' } });
            return;
        }

        const statusChanged = hasStatusChange && req.body.status !== thread.status;
        const assignmentChanged = hasAssignmentChange && req.body.assignedAdminId !== thread.assignedAdminId;
        if (!statusChanged && !assignmentChanged) {
            res.status(204).send();
            return;
        }

        if (hasAssignmentChange && req.body.assignedAdminId !== null) {
            const assignedAdmin = await prisma.adminUser.findFirst({
                where: { id: String(req.body.assignedAdminId), isActive: true },
                select: { id: true },
            });
            if (!assignedAdmin) {
                res.status(400).json({ error: { code: 'SUPPORT_ADMIN_NOT_FOUND', message: 'Assigned support admin was not found.' } });
                return;
            }
        }

        const db = getTenantPrisma(thread.companyId);
        try {
            await db.$transaction(async (tx) => {
                // See reply route: updateMany avoids the tenant extension's
                // nested id-update transaction and remains in this outer batch.
                const threadUpdate = await tx.supportThread.updateMany({
                    where: {
                        id: thread.id,
                        status: thread.status,
                        assignedAdminId: thread.assignedAdminId,
                    },
                    data: {
                        ...(statusChanged ? { status: req.body.status as SupportThreadStatus } : {}),
                        ...(assignmentChanged ? { assignedAdminId: req.body.assignedAdminId } : {}),
                    },
                });
                if (threadUpdate.count !== 1) throw new Error('Support thread changed before update commit');
                await writeAdminAudit({
                    actor: { id: req.adminUser!.id, role: req.adminUser!.role, authLevel: req.adminAuthLevel, ipAddress: req.ip },
                    action: 'ADMIN_SUPPORT_THREAD_UPDATE',
                    requestId: req.requestId,
                    sessionId: req.adminSessionId,
                    request: { method: req.method, ipAddress: req.ip },
                    target: {
                        companyId: thread.companyId,
                        userId: thread.createdByUserId,
                        metadata: {
                            threadId: thread.id,
                            changedFields: [
                                ...(statusChanged ? ['status'] : []),
                                ...(assignmentChanged ? ['assignedAdminId'] : []),
                            ],
                        },
                    },
                    result: { status: 'committed' },
                }, tx as any);
            });
            res.status(204).send();
        } catch {
            // Keep the state change and its audit evidence atomic.
            res.status(503).json({ error: { code: 'SUPPORT_AUDIT_UNAVAILABLE', message: 'Support thread update was not committed.' } });
        }
    },
);

export default router;
