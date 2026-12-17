import type { Prisma } from '@prisma/client';

/**
 * Rows in which the named user actually acted. A failed sign-in names the
 * account that was tried, not someone who got in, so "last login", "last
 * activity" and active-user figures must not read it. Rows written before the
 * outcome column existed (NULL) are kept.
 */
export const ACTOR_ACTIVITY_WHERE = Object.freeze({
    OR: [{ outcome: null }, { outcome: { not: 'FAILURE' } }],
}) satisfies Prisma.ActivityLogWhereInput;

export const ACTIVITY_EVENT_CODES = Object.freeze([
    'USER_LOGIN',
    'USER_LOGOUT',
    'USER_CREATED',
    'USER_UPDATED',
    'USER_DELETED',
    'SESSION_CREATED',
    'SESSION_REVOKED',
    'PASSWORD_CHANGED',
    'PASSWORD_RESET',
    'SUPPORT_ACCESS_STARTED',
    'DATA_EXPORTED',
    'FACILITY_CREATED',
    'FACILITY_UPDATED',
    'FACILITY_DELETED',
    'SYSTEM_CREATED',
    'SYSTEM_UPDATED',
    'SYSTEM_DELETED',
    'PART_CREATED',
    'PART_UPDATED',
    'PART_DELETED',
    'WORK_ORDER_CREATED',
    'WORK_ORDER_ASSIGNED',
    'WORK_ORDER_COMPLETED',
    'WORK_ORDER_UPDATED',
    'WORK_ORDER_DELETED',
    'MAINTENANCE_RECORDED',
    'MAINTENANCE_APPROVED',
    'INVENTORY_ADJUSTED',
    'DOCUMENT_UPLOADED',
    'FEEDBACK_SUBMITTED',
    'AI_CHAT_COMPLETED',
    'GENERIC_MUTATION',
] as const);

export type ActivityEventCode = typeof ACTIVITY_EVENT_CODES[number];

export type ActivityEventCategory =
    | 'USER_SESSION'
    | 'FACILITY'
    | 'SYSTEM'
    | 'PART'
    | 'WORK_ORDER'
    | 'MAINTENANCE'
    | 'INVENTORY'
    | 'DOCUMENT'
    | 'FEEDBACK'
    | 'AI'
    | 'REPORT';

export interface ActivityEventDefinition {
    category: ActivityEventCategory;
    entityType: string;
}

export const ACTIVITY_EVENT_REGISTRY: Readonly<Record<ActivityEventCode, ActivityEventDefinition>> = Object.freeze({
    USER_LOGIN: { category: 'USER_SESSION', entityType: 'User' },
    USER_LOGOUT: { category: 'USER_SESSION', entityType: 'User' },
    USER_CREATED: { category: 'USER_SESSION', entityType: 'User' },
    USER_UPDATED: { category: 'USER_SESSION', entityType: 'User' },
    USER_DELETED: { category: 'USER_SESSION', entityType: 'User' },
    SESSION_CREATED: { category: 'USER_SESSION', entityType: 'Session' },
    SESSION_REVOKED: { category: 'USER_SESSION', entityType: 'Session' },
    PASSWORD_CHANGED: { category: 'USER_SESSION', entityType: 'User' },
    PASSWORD_RESET: { category: 'USER_SESSION', entityType: 'User' },
    SUPPORT_ACCESS_STARTED: { category: 'USER_SESSION', entityType: 'User' },
    DATA_EXPORTED: { category: 'REPORT', entityType: 'Report' },
    FACILITY_CREATED: { category: 'FACILITY', entityType: 'Facility' },
    FACILITY_UPDATED: { category: 'FACILITY', entityType: 'Facility' },
    FACILITY_DELETED: { category: 'FACILITY', entityType: 'Facility' },
    SYSTEM_CREATED: { category: 'SYSTEM', entityType: 'System' },
    SYSTEM_UPDATED: { category: 'SYSTEM', entityType: 'System' },
    SYSTEM_DELETED: { category: 'SYSTEM', entityType: 'System' },
    PART_CREATED: { category: 'PART', entityType: 'Part' },
    PART_UPDATED: { category: 'PART', entityType: 'Part' },
    PART_DELETED: { category: 'PART', entityType: 'Part' },
    WORK_ORDER_CREATED: { category: 'WORK_ORDER', entityType: 'WorkOrder' },
    WORK_ORDER_ASSIGNED: { category: 'WORK_ORDER', entityType: 'WorkOrder' },
    WORK_ORDER_COMPLETED: { category: 'WORK_ORDER', entityType: 'WorkOrder' },
    WORK_ORDER_UPDATED: { category: 'WORK_ORDER', entityType: 'WorkOrder' },
    WORK_ORDER_DELETED: { category: 'WORK_ORDER', entityType: 'WorkOrder' },
    MAINTENANCE_RECORDED: { category: 'MAINTENANCE', entityType: 'MaintenanceRecord' },
    MAINTENANCE_APPROVED: { category: 'MAINTENANCE', entityType: 'MaintenanceRecord' },
    INVENTORY_ADJUSTED: { category: 'INVENTORY', entityType: 'Inventory' },
    DOCUMENT_UPLOADED: { category: 'DOCUMENT', entityType: 'Document' },
    FEEDBACK_SUBMITTED: { category: 'FEEDBACK', entityType: 'Feedback' },
    AI_CHAT_COMPLETED: { category: 'AI', entityType: 'AIChat' },
    GENERIC_MUTATION: { category: 'SYSTEM', entityType: 'Mutation' },
});

export function isActivityEventCode(value: unknown): value is ActivityEventCode {
    return typeof value === 'string' && (ACTIVITY_EVENT_CODES as readonly string[]).includes(value);
}

export function normalizeActivityEventCode(value: unknown): ActivityEventCode {
    return isActivityEventCode(value) ? value : 'GENERIC_MUTATION';
}
