import { Request, Router } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { AdminAuthLevel, FeedbackStatus, NotificationType, SupportThreadStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { requireAdminPermission, requireAuditedAdminPermission, requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import { AdminAuditClient, writeAdminAudit } from '../services/adminAuditService';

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

class SupportMutationError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        readonly safeMessage: string,
    ) {
        super(code);
    }
}

class AdminAuditPersistenceError extends Error {
    constructor() { super('ADMIN_AUDIT_FAILED'); }
}

async function auditSupportMutation(req: any, details: {
    action: string;
    companyId?: string;
    threadId: string;
    targetUserId?: string;
    targetMetadata?: Record<string, unknown>;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    result: Record<string, unknown>;
}, db?: AdminAuditClient): Promise<void> {
    try {
        await writeAdminAudit({
        actor: {
            id: req.adminUser.id,
            email: req.adminUser.email,
            role: req.adminUser.role,
            authLevel: req.adminAuthLevel as AdminAuthLevel | undefined,
            ipAddress: req.ip,
            userAgent: req.get?.('user-agent'),
        },
        sessionId: req.adminSessionId,
        requestId: req.requestId,
        action: details.action,
        request: {
            method: req.method,
            path: req.originalUrl || req.path,
            ipAddress: req.ip,
            userAgent: req.get?.('user-agent'),
            params: req.params,
            query: req.query,
        },
        target: {
            companyId: details.companyId,
            userId: details.targetUserId,
            description: `${details.action} ${details.threadId}`,
            metadata: details.targetMetadata ?? { threadId: details.threadId },
        },
        before: details.before,
        after: details.after,
        result: details.result,
        }, db);
    } catch (error) {
        if (db) throw new AdminAuditPersistenceError();
        throw error;
    }
}

async function auditSupportFailure(req: Request, action: string, threadId: string, code: string, outcome: 'failure' | 'denied' = 'failure', targetMetadata?: Record<string, unknown>): Promise<boolean> {
    try {
        await auditSupportMutation(req, { action, threadId, targetMetadata, result: { outcome, code } });
        return true;
    } catch {
        return false;
    }
}

function sendSupportMutationError(res: any, error: unknown): void {
    if (error instanceof SupportMutationError) {
        res.status(error.status).json({ error: { code: error.code, message: error.safeMessage } });
        return;
    }
    res.status(500).json({ error: { code: 'SUPPORT_MUTATION_FAILED', message: 'The support operation could not be completed.' } });
}

const threadInclude = {
    company: { select: { id: true, name: true } },
    createdByUser: { select: { id: true, name: true, email: true } },
    messages: { orderBy: { createdAt: 'desc' as const }, take: 1 },
    // Tenant messages the operator has not opened yet (opening a thread marks them read).
    _count: { select: { messages: { where: { senderAdminId: null, readAt: null } } } },
};

const UNREAD_THREAD_WHERE = { messages: { some: { senderAdminId: null, readAt: null } } };

// Counts only, no tenant content, so this read is not audited (like the tenant list counts).
router.get(
    '/summary',
    requireAdminPermission('support.read'),
    async (req, res) => {
        try {
            const [openThreads, unreadThreads, newFeedback] = await Promise.all([
                prisma.supportThread.count({ where: visibleThreadWhere(req, { status: SupportThreadStatus.OPEN }) }),
                prisma.supportThread.count({ where: visibleThreadWhere(req, UNREAD_THREAD_WHERE) }),
                // Feedback has no assignment, so the assignment-scoped support role does not see it.
                isPlatformSupport(req) ? Promise.resolve(null) : prisma.feedback.count({ where: { status: FeedbackStatus.NEW } }),
            ]);
            res.json({ data: { openThreads, unreadThreads, newFeedback } });
        } catch {
            res.status(500).json({ error: { code: 'SUPPORT_SUMMARY_FAILED', message: 'Support summary could not be loaded.' } });
        }
    },
);

router.get(
    '/threads',
    requireAdminPermission('support.read'),
    query('companyId').optional().isUUID(),
    query('status').optional().isIn(Object.values(SupportThreadStatus)),
    query('page').optional().isInt({ min: 1, max: 10000 }).toInt(),
    query('pageSize').optional().isInt({ min: 1, max: 100 }).toInt(),
    async (req, res) => {
        if (invalid(req, res)) return;

        try {
            const page = Number(req.query.page) || 1;
            const pageSize = Number(req.query.pageSize) || 50;
            // One extra row tells whether a next page exists without a count query.
            const rows = await prisma.supportThread.findMany({
                where: visibleThreadWhere(req, {
                    companyId: (req.query.companyId as string) || undefined,
                    status: (req.query.status as SupportThreadStatus) || undefined,
                }),
                orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
                skip: (page - 1) * pageSize,
                take: pageSize + 1,
                include: threadInclude,
            });
            res.json({ data: rows.slice(0, pageSize), pagination: { page, pageSize, hasMore: rows.length > pageSize } });
        } catch {
            res.status(500).json({ error: { code: 'SUPPORT_THREAD_LIST_FAILED', message: 'Support threads could not be loaded.' } });
        }
    },
);

router.get(
    '/threads/:id',
    requireAdminPermission('support.read'),
    param('id').isUUID(),
    async (req, res) => {
        if (invalid(req, res)) return;
        try {
            const thread = await prisma.$transaction(async (tx) => {
                const found = await tx.supportThread.findFirst({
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
                if (!found) return null;

                const updated = await tx.supportMessage.updateMany({
                    where: { threadId: found.id, companyId: found.companyId, senderAdminId: null, readAt: null },
                    data: { readAt: new Date() },
                });
                if (updated.count > 0) {
                    await auditSupportMutation(req, {
                        action: 'SUPPORT_THREAD_MARK_READ', companyId: found.companyId, threadId: found.id,
                        targetUserId: found.createdByUserId, after: { markedReadCount: updated.count },
                        result: { outcome: 'success' },
                    }, tx);
                }
                return found;
            });
            if (!thread) {
                res.status(404).json({ error: { code: 'SUPPORT_THREAD_NOT_FOUND', message: 'Support thread not found.' } });
                return;
            }
            res.json({ data: thread });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            res.status(500).json({ error: { code: 'SUPPORT_THREAD_READ_FAILED', message: 'Support thread could not be loaded.' } });
        }
    },
);

router.post(
    '/threads/:id/reply',
    requireAuditedAdminPermission('support.reply', 'SUPPORT_THREAD_REPLY'),
    requireAuditedAdminStepUp('SUPPORT_THREAD_REPLY'),
    param('id').isUUID(),
    body('body').isString().trim().isLength({ min: 2, max: 5000 }),
    async (req, res) => {
        if (invalid(req, res)) return;
        try {
            const message = await prisma.$transaction(async (tx) => {
                const thread = await tx.supportThread.findFirst({
                    where: visibleThreadWhere(req, { id: req.params.id }),
                    select: { id: true, companyId: true, createdByUserId: true, status: true },
                });
                if (!thread || thread.status === SupportThreadStatus.CLOSED) {
                    throw new SupportMutationError(404, 'SUPPORT_THREAD_NOT_AVAILABLE', 'This support thread is not available.');
                }

                const created = await tx.supportMessage.create({
                    data: {
                        threadId: thread.id,
                        companyId: thread.companyId,
                        senderAdminId: req.adminUser!.id,
                        body: String(req.body.body).trim(),
                    },
                });
                const updated = await tx.supportThread.updateMany({
                    where: { id: thread.id, companyId: thread.companyId, status: { not: SupportThreadStatus.CLOSED } },
                    data: { status: SupportThreadStatus.WAITING_FOR_USER, lastMessageAt: new Date() },
                });
                if (updated.count !== 1) {
                    throw new SupportMutationError(409, 'SUPPORT_THREAD_CHANGED', 'The support thread changed before the reply could be saved.');
                }
                const notification = await tx.notification.create({
                    data: {
                        userId: thread.createdByUserId,
                        companyId: thread.companyId,
                        type: NotificationType.SYSTEM_ALERT,
                        title: 'Neryth support replied',
                        message: 'Neryth support replied to your support message.',
                        // The bell opens /support after authorize-action re-checks it.
                        metadata: { source: 'SUPPORT_THREAD', threadId: thread.id, actionUrl: '/support', i18nKey: 'notifications.events.supportReply', i18nParams: {} },
                    },
                });
                await auditSupportMutation(req, {
                    action: 'SUPPORT_THREAD_REPLY', companyId: thread.companyId, threadId: thread.id, targetUserId: thread.createdByUserId,
                    before: { status: thread.status },
                    after: { status: SupportThreadStatus.WAITING_FOR_USER, messageId: created.id, notificationId: notification.id },
                    result: { outcome: 'success' },
                }, tx);
                return created;
            });
            res.status(201).json({ data: message });
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            const code = error instanceof SupportMutationError ? error.code : 'SUPPORT_MUTATION_FAILED';
            if (!await auditSupportFailure(req, 'SUPPORT_THREAD_REPLY', req.params.id, code)) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            sendSupportMutationError(res, error);
        }
    },
);

router.patch(
    '/threads/:id',
    requireAuditedAdminPermission('support.reply', 'SUPPORT_THREAD_UPDATE'),
    requireAuditedAdminStepUp('SUPPORT_THREAD_UPDATE'),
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
            if (!await auditSupportFailure(req, 'SUPPORT_THREAD_UPDATE', req.params.id, 'ADMIN_PERMISSION_DENIED', 'denied')) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            res.status(403).json({ error: { code: 'ADMIN_PERMISSION_DENIED', message: 'Support admins cannot assign support threads.' } });
            return;
        }
        try {
            await prisma.$transaction(async (tx) => {
                const thread = await tx.supportThread.findFirst({
                    where: visibleThreadWhere(req, { id: req.params.id }),
                    select: { id: true, companyId: true, createdByUserId: true, status: true, assignedAdminId: true },
                });
                if (!thread) {
                    throw new SupportMutationError(404, 'SUPPORT_THREAD_NOT_FOUND', 'Support thread not found.');
                }

                if (hasAssignmentChange && req.body.assignedAdminId !== null) {
                    const assignedAdmin = await tx.adminUser.findFirst({
                        where: { id: String(req.body.assignedAdminId), isActive: true },
                        select: { id: true },
                    });
                    if (!assignedAdmin) {
                        throw new SupportMutationError(400, 'SUPPORT_ADMIN_NOT_FOUND', 'Assigned support admin was not found.');
                    }
                }

                const updated = await tx.supportThread.updateMany({
                    where: { id: thread.id, companyId: thread.companyId },
                    data: {
                        ...(hasStatusChange ? { status: req.body.status as SupportThreadStatus } : {}),
                        ...(hasAssignmentChange ? { assignedAdminId: req.body.assignedAdminId } : {}),
                    },
                });
                if (updated.count !== 1) {
                    throw new SupportMutationError(404, 'SUPPORT_THREAD_NOT_FOUND', 'Support thread not found.');
                }
                await auditSupportMutation(req, {
                    action: 'SUPPORT_THREAD_UPDATE', companyId: thread.companyId, threadId: thread.id, targetUserId: thread.createdByUserId,
                    before: { status: thread.status, assignedAdminId: thread.assignedAdminId },
                    after: {
                        status: hasStatusChange ? req.body.status : thread.status,
                        assignedAdminId: hasAssignmentChange ? req.body.assignedAdminId : thread.assignedAdminId,
                    },
                    result: { outcome: 'success' },
                }, tx);
            });
            res.status(204).send();
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            const code = error instanceof SupportMutationError ? error.code : 'SUPPORT_MUTATION_FAILED';
            if (!await auditSupportFailure(req, 'SUPPORT_THREAD_UPDATE', req.params.id, code)) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            sendSupportMutationError(res, error);
        }
    },
);

router.patch(
    '/feedback/:id',
    requireAuditedAdminPermission('support.reply', 'FEEDBACK_UPDATE'),
    requireAuditedAdminStepUp('FEEDBACK_UPDATE'),
    param('id').isUUID(),
    body('status').isIn(Object.values(FeedbackStatus)),
    async (req, res) => {
        if (invalid(req, res)) return;
        const targetMetadata = { feedbackId: req.params.id };
        // Same boundary as the feedback list: the assignment-scoped support role has no feedback scope.
        if (isPlatformSupport(req)) {
            if (!await auditSupportFailure(req, 'FEEDBACK_UPDATE', req.params.id, 'ADMIN_PERMISSION_DENIED', 'denied', targetMetadata)) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            res.status(403).json({ error: { code: 'ADMIN_PERMISSION_DENIED', message: 'Support admins cannot change feedback.' } });
            return;
        }
        try {
            await prisma.$transaction(async (tx) => {
                const feedback = await tx.feedback.findFirst({
                    where: { id: req.params.id },
                    select: { id: true, companyId: true, userId: true, status: true },
                });
                if (!feedback) throw new SupportMutationError(404, 'FEEDBACK_NOT_FOUND', 'Feedback not found.');
                const updated = await tx.feedback.updateMany({
                    where: { id: feedback.id, companyId: feedback.companyId },
                    data: { status: req.body.status as FeedbackStatus },
                });
                if (updated.count !== 1) throw new SupportMutationError(404, 'FEEDBACK_NOT_FOUND', 'Feedback not found.');
                await auditSupportMutation(req, {
                    action: 'FEEDBACK_UPDATE', companyId: feedback.companyId, threadId: feedback.id,
                    targetUserId: feedback.userId ?? undefined, targetMetadata,
                    before: { status: feedback.status }, after: { status: req.body.status },
                    result: { outcome: 'success' },
                }, tx);
            });
            res.status(204).send();
        } catch (error) {
            if (error instanceof AdminAuditPersistenceError) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            const code = error instanceof SupportMutationError ? error.code : 'SUPPORT_MUTATION_FAILED';
            if (!await auditSupportFailure(req, 'FEEDBACK_UPDATE', req.params.id, code, 'failure', targetMetadata)) {
                res.status(500).json({ error: { code: 'ADMIN_AUDIT_FAILED', message: 'The admin operation could not be audited.' } });
                return;
            }
            sendSupportMutationError(res, error);
        }
    },
);

export default router;
