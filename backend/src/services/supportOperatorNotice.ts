/**
 * Tells the operator that a tenant opened a support thread, through the existing
 * fixed-recipient operator outbox path (the one the evaluation-review mail uses).
 * The mail carries the tenant name, the time and a link to the operator inbox;
 * never the subject or message the tenant wrote.
 *
 * Limits, checked and written under one transaction-scoped advisory lock so a
 * burst of concurrent threads cannot all read "none yet":
 *  - every tenant: one notice per 30 minutes;
 *  - free or unconfirmed tenants (open self-registration, so throwaway tenants are
 *    cheap) additionally share ten notices per hour. Tenants on an operator-set
 *    plan (evaluation or paid, trialing/active/past due) neither use nor depend on
 *    that shared budget. Without a Subscription row (tenants created by hand in the
 *    operator console) Company.plan decides: 'free' or missing is shared.
 * Every suppressed notice is logged with the tenant id and the limit that applied;
 * the thread still shows in the operator inbox counts. Best effort: a failure here
 * never fails the tenant's request.
 */
import { NotificationDeliveryStatus, NotificationOutboxChannel, NotificationOutboxStatus, Prisma, SubscriptionStatus } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../config/logger';
import { EVALUATION_REVIEW_RECIPIENT } from './tenantAccessInvitationDelivery';

export const SUPPORT_THREAD_NOTICE_EVENT = 'SUPPORT_THREAD_OPERATOR_NOTICE';
export const SUPPORT_NOTICE_ADMIN_PATH = '/admin/support';
export const SUPPORT_NOTICE_COMPANY_WINDOW_MS = 30 * 60 * 1000;
export const SUPPORT_NOTICE_SHARED_WINDOW_MS = 60 * 60 * 1000;
export const SUPPORT_NOTICE_SHARED_LIMIT = 10;
// Constant key: every notice decision is serialised (low volume, one operator).
const SUPPORT_NOTICE_LOCK_ID = 7_341_682_512;
const PLAN_STATUSES: SubscriptionStatus[] = [SubscriptionStatus.TRIALING, SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE];

type NoticeDb = Pick<Prisma.TransactionClient, 'notificationOutbox' | 'company' | 'subscription' | '$executeRaw'>;

function onSharedBudget(subscription: { planCode: string; status: SubscriptionStatus } | null, companyPlan: string | null | undefined): boolean {
    // Tenants the founder creates by hand (POST /admin/tenants) have no Subscription row: decide from Company.plan.
    if (!subscription) return !companyPlan || companyPlan === 'free';
    return subscription.planCode === 'free' || !PLAN_STATUSES.includes(subscription.status);
}

export async function queueSupportThreadOperatorNotice(thread: { id: string; companyId: string; createdAt: Date }): Promise<boolean> {
    try {
        return await prisma.$transaction(async (tx: NoticeDb) => {
            // @neryth/raw-sql-scope -- platform-wide notice budget, no tenant rows read
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SUPPORT_NOTICE_LOCK_ID})`;
            const now = Date.now();
            const [sameTenant, company, subscription] = await Promise.all([
                tx.notificationOutbox.count({
                    where: { companyId: thread.companyId, recipientId: null, eventType: SUPPORT_THREAD_NOTICE_EVENT, createdAt: { gte: new Date(now - SUPPORT_NOTICE_COMPANY_WINDOW_MS) } },
                }),
                tx.company.findUnique({ where: { id: thread.companyId }, select: { name: true, plan: true } }),
                tx.subscription.findUnique({ where: { companyId: thread.companyId }, select: { planCode: true, status: true } }),
            ]);
            if (sameTenant > 0) {
                logger.info('Support thread operator notice suppressed', { companyId: thread.companyId, threadId: thread.id, limit: 'per-tenant-30m' });
                return false;
            }
            const shared = onSharedBudget(subscription, company?.plan);
            if (shared) {
                const sharedSince = new Date(now - SUPPORT_NOTICE_SHARED_WINDOW_MS);
                const used = await tx.notificationOutbox.count({
                    where: { eventType: SUPPORT_THREAD_NOTICE_EVENT, createdAt: { gte: sharedSince }, payload: { path: ['budget'], equals: 'shared' } },
                });
                if (used >= SUPPORT_NOTICE_SHARED_LIMIT) {
                    logger.info('Support thread operator notice suppressed', { companyId: thread.companyId, threadId: thread.id, limit: 'shared-free-10h' });
                    return false;
                }
            }
            await tx.notificationOutbox.create({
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
                    payload: {
                        companyName: company?.name || thread.companyId,
                        createdAt: thread.createdAt.toISOString(),
                        budget: shared ? 'shared' : 'plan',
                    },
                    status: NotificationOutboxStatus.PENDING,
                    deliveryStatus: NotificationDeliveryStatus.QUEUED,
                    availableAt: new Date(now),
                },
            });
            return true;
        });
    } catch (error) {
        logger.warn('Support thread operator notice was not queued', {
            threadId: thread.id,
            companyId: thread.companyId,
            error: error instanceof Error ? error.message : String(error),
        });
        return false;
    }
}
