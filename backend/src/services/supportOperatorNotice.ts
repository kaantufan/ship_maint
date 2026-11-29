/**
 * Tells the operator that a tenant opened a support thread, through the existing
 * fixed-recipient operator outbox path (the one the evaluation-review mail uses).
 * The mail carries the tenant name, the time and a link to the operator inbox;
 * never the subject or message the tenant wrote.
 *
 * Rate limited so a noisy or hostile tenant cannot flood the operator mailbox:
 * one notice per tenant per 30 minutes and ten per hour overall. Threads beyond
 * that still show in the operator inbox counts. Best effort: a failure here never
 * fails the tenant's request.
 */
import { NotificationDeliveryStatus, NotificationOutboxChannel, NotificationOutboxStatus } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { EVALUATION_REVIEW_RECIPIENT } from './tenantAccessInvitationDelivery';

export const SUPPORT_THREAD_NOTICE_EVENT = 'SUPPORT_THREAD_OPERATOR_NOTICE';
export const SUPPORT_NOTICE_ADMIN_PATH = '/admin/support';
export const SUPPORT_NOTICE_COMPANY_WINDOW_MS = 30 * 60 * 1000;
export const SUPPORT_NOTICE_GLOBAL_WINDOW_MS = 60 * 60 * 1000;
export const SUPPORT_NOTICE_GLOBAL_LIMIT = 10;

export async function queueSupportThreadOperatorNotice(thread: { id: string; companyId: string; createdAt: Date }): Promise<boolean> {
    try {
        const now = Date.now();
        // shortcut: count-then-insert is not atomic, so two simultaneous threads can both notify; fine for one operator, use an advisory lock if it matters.
        const [sameTenant, overall, company] = await Promise.all([
            prisma.notificationOutbox.count({
                where: { companyId: thread.companyId, recipientId: null, eventType: SUPPORT_THREAD_NOTICE_EVENT, createdAt: { gte: new Date(now - SUPPORT_NOTICE_COMPANY_WINDOW_MS) } },
            }),
            prisma.notificationOutbox.count({
                where: { eventType: SUPPORT_THREAD_NOTICE_EVENT, createdAt: { gte: new Date(now - SUPPORT_NOTICE_GLOBAL_WINDOW_MS) } },
            }),
            prisma.company.findUnique({ where: { id: thread.companyId }, select: { name: true } }),
        ]);
        if (sameTenant > 0 || overall >= SUPPORT_NOTICE_GLOBAL_LIMIT) return false;
        await prisma.notificationOutbox.create({
            data: {
                companyId: thread.companyId,
                facilityId: null,
                domainEventId: `support-thread:${thread.id}`,
                eventType: SUPPORT_THREAD_NOTICE_EVENT,
                recipientId: null,
                recipientNameSnapshot: 'Neryth Platform Review',
                recipientEmailSnapshot: EVALUATION_REVIEW_RECIPIENT,
                channel: NotificationOutboxChannel.EMAIL,
                actionUrl: SUPPORT_NOTICE_ADMIN_PATH,
                title: 'New support request',
                message: 'A tenant opened a support request in the operator inbox.',
                payload: { companyName: company?.name || thread.companyId, createdAt: thread.createdAt.toISOString() },
                status: NotificationOutboxStatus.PENDING,
                deliveryStatus: NotificationDeliveryStatus.QUEUED,
                availableAt: new Date(now),
            },
        });
        return true;
    } catch (error) {
        logger.warn('Support thread operator notice was not queued', {
            threadId: thread.id,
            companyId: thread.companyId,
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    }
}
