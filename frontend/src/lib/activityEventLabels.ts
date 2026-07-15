import type { TFunction } from 'i18next';
import type { AdminActivityEvent } from '../services/adminApi';

const EVENT_KEYS: Record<string, string> = {
    USER_LOGIN: 'admin.activity.events.userLogin',
    USER_LOGOUT: 'admin.activity.events.userLogout',
    USER_CREATED: 'admin.activity.events.userCreated',
    USER_UPDATED: 'admin.activity.events.userUpdated',
    FACILITY_CREATED: 'admin.activity.events.facilityCreated',
    FACILITY_UPDATED: 'admin.activity.events.facilityUpdated',
    WORK_ORDER_CREATED: 'admin.activity.events.workOrderCreated',
    WORK_ORDER_ASSIGNED: 'admin.activity.events.workOrderAssigned',
    WORK_ORDER_COMPLETED: 'admin.activity.events.workOrderCompleted',
    MAINTENANCE_RECORDED: 'admin.activity.events.maintenanceRecorded',
    MAINTENANCE_APPROVED: 'admin.activity.events.maintenanceApproved',
    INVENTORY_ADJUSTED: 'admin.activity.events.inventoryAdjusted',
    DOCUMENT_UPLOADED: 'admin.activity.events.documentUploaded',
    FEEDBACK_SUBMITTED: 'admin.activity.events.feedbackSubmitted',
    AI_CHAT_COMPLETED: 'admin.activity.events.aiChatCompleted',
};

export function formatActivityEvent(t: TFunction, event: AdminActivityEvent): { primary: string; secondary: string } {
    const key = EVENT_KEYS[event.eventCode] ?? 'admin.activity.events.fallback';
    const actor = event.actor.name || t('admin.activity.unknownActor');
    const entity = event.entity.label || event.entity.type || t('admin.activity.unknownEntity');
    return {
        primary: t(key, { actor, entity, company: event.company.name }),
        secondary: t('admin.activity.secondary', {
            category: event.category,
            outcome: event.outcome === 'SUCCESS' ? t('admin.activity.success') : t('admin.activity.failure'),
        }),
    };
}

export const activityEventCodes = Object.keys(EVENT_KEYS);
