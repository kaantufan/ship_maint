import { randomUUID } from 'crypto';
import { MOBILE_CURRENT_PROTOCOL_VERSION, type MobilePushPayload } from '@neryth/shared/mobile';
import { UserRole } from '@prisma/client';

import logger from '../config/logger';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import {
    MOBILE_FIELD_CAPABILITIES,
    mobileWorkOrderScope,
    resolveMobileFieldFacility,
} from './mobileFieldAccessService';

const MAX_RECIPIENTS = 20;

export type MobileRecordChange = {
    companyId: string;
    /** Inbox rooms are facility-scoped; an entity without a facility cannot be delivered. */
    facilityId: string | null | undefined;
    /** Work order the change concerns. Omit for a facility-level refresh with no deep link. */
    workOrderId?: string;
    /** Candidate recipients; each is re-checked against live tenant, facility and entity scope. */
    userIds: ReadonlyArray<string | null | undefined>;
    /** Also address the facility's managers and tenant admins (e.g. a new request awaiting review). */
    includeFacilityReviewers?: boolean;
    /** The user who caused the change never needs to be told about it. */
    actorId?: string;
};

type NotifierDependencies = {
    tenantDb: (companyId: string) => TenantPrismaClient;
    publish: (room: string, payload: MobilePushPayload) => Promise<unknown>;
    push: (companyId: string, userId: string, payload: MobilePushPayload) => Promise<unknown>;
    pushConfigured: () => Promise<boolean>;
    newEventId?: () => string;
};

function inboxRoom(companyId: string, facilityId: string, userId: string): string {
    // Must match mobileFieldOperationsService.authorizeRealtimeSubscription (INBOX topic).
    return `mobile:${companyId}:${facilityId}:inbox:${userId}`;
}

export function createMobileDeliveryNotifier(dependencies: NotifierDependencies) {
    const newEventId = dependencies.newEventId ?? randomUUID;

    async function deliverTo(change: MobileRecordChange, facilityId: string, userId: string): Promise<void> {
        const db = dependencies.tenantDb(change.companyId);
        const user = await db.user.findFirst({
            where: { id: userId, companyId: change.companyId, isActive: true, deletedAt: null },
            select: {
                id: true, companyId: true, role: true,
                rank: { select: { canManagePersonnel: true } },
            },
        });
        if (!user) return;
        // Same gate the mobile API uses: tenant kill switches, facility assignment, capabilities.
        const facility = await resolveMobileFieldFacility(db, { user }, facilityId);

        let deepLinkHint: MobilePushPayload['deepLinkHint'];
        if (change.workOrderId) {
            // Mirrors mobile getInbox/getWorkOrder/getRequest visibility, so a hint always authorizes on tap.
            const requester = user.role === UserRole.REQUESTER;
            if (!requester && !facility.capabilities[MOBILE_FIELD_CAPABILITIES.WORK_READ]) return;
            const visible = await db.workOrder.findFirst({
                where: requester
                    ? { id: change.workOrderId, facilityId, createdById: user.id, deletedAt: null }
                    : mobileWorkOrderScope({ user }, facilityId, change.workOrderId),
                select: { id: true },
            });
            if (!visible) return;
            deepLinkHint = { target: requester ? 'REQUEST' : 'WORK_ORDER', recordId: change.workOrderId };
        }

        // Opaque by contract: no names, titles, or free text can be expressed here.
        const payload: MobilePushPayload = {
            protocolVersion: MOBILE_CURRENT_PROTOCOL_VERSION,
            eventId: newEventId(),
            eventType: 'RECORD_CHANGED',
            ...(deepLinkHint ? { deepLinkHint } : {}),
        };
        const results = await Promise.allSettled([
            dependencies.publish(inboxRoom(change.companyId, facilityId, user.id), payload),
            dependencies.pushConfigured().then((ready) => (ready ? dependencies.push(change.companyId, user.id, payload) : undefined)),
        ]);
        for (const result of results) {
            if (result.status === 'rejected') {
                logger.warn('Mobile delivery attempt failed', {
                    companyId: change.companyId,
                    code: (result.reason as { code?: string } | undefined)?.code ?? 'UNKNOWN',
                });
            }
        }
    }

    function tenantReviewers(companyId: string, facilityId: string) {
        // Candidates only; deliverTo still applies the live facility and visibility gate per user.
        return dependencies.tenantDb(companyId).user.findMany({
            where: {
                companyId,
                isActive: true,
                deletedAt: null,
                OR: [
                    { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] } },
                    { role: UserRole.MANAGER, facilityAssignments: { some: { facilityId } } },
                ],
            },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: MAX_RECIPIENTS,
        });
    }

    /** Never rejects: delivery is best effort and must not affect the originating request. */
    async function notifyRecordChanged(change: MobileRecordChange): Promise<void> {
        try {
            const facilityId = change.facilityId;
            if (!facilityId) return;
            const reviewerIds = change.includeFacilityReviewers
                ? (await tenantReviewers(change.companyId, facilityId)).map((reviewer) => reviewer.id)
                : [];
            const recipients = [...new Set([...change.userIds, ...reviewerIds])]
                .filter((id): id is string => Boolean(id) && id !== change.actorId)
                .slice(0, MAX_RECIPIENTS);
            await Promise.all(recipients.map((userId) => deliverTo(change, facilityId, userId).catch((error) => {
                // A recipient outside the tenant/facility scope throws MobileApiError; that is a normal skip.
                logger.debug('Mobile delivery skipped for recipient', {
                    companyId: change.companyId,
                    code: (error as { code?: string } | undefined)?.code ?? 'UNKNOWN',
                });
            })));
        } catch (error) {
            logger.warn('Mobile delivery failed', {
                companyId: change.companyId,
                code: (error as { code?: string } | undefined)?.code ?? 'UNKNOWN',
            });
        }
    }

    return { notifyRecordChanged };
}

// Lazy imports keep the realtime registry and push provider config (read from env at import)
// out of the module graph of every domain service that merely emits an event.
const defaultNotifier = createMobileDeliveryNotifier({
    tenantDb: getTenantPrisma,
    publish: async (room, payload) => (await import('../socket/mobileRealtime')).publishMobileRealtimeEvent(room, payload),
    push: async (companyId, userId, payload) => (await import('./mobilePushService')).mobilePushService.dispatch(companyId, userId, payload),
    // Unconfigured providers make delivery a no-op before any token lookup happens.
    pushConfigured: async () => {
        const { mobilePushProviderReadiness } = await import('./mobilePushService');
        return mobilePushProviderReadiness.apns || mobilePushProviderReadiness.fcm;
    },
});

/** Fire-and-forget. Call after the originating transaction has committed. */
export function notifyMobileRecordChanged(change: MobileRecordChange): void {
    void defaultNotifier.notifyRecordChanged(change);
}
