import { NotificationOutboxChannel } from '@prisma/client';

/**
 * Procurement notifications are deliberately a closed event vocabulary.
 * Unknown domain events must never be silently downgraded to SYSTEM_ALERT:
 * doing so hides a broken producer and can disclose the wrong aggregate.
 */
export const PROCUREMENT_NOTIFICATION_EVENTS = [
  'MATERIAL_REQUEST_SUBMITTED',
  'MATERIAL_REQUEST_APPROVED',
  'MATERIAL_REQUEST_REJECTED',
  'MATERIAL_REQUEST_REOPENED',
  'MATERIAL_REQUEST_CANCELLED',
  'MATERIAL_REQUEST_CONVERTED',
  'PURCHASE_ORDER_APPROVAL_REQUIRED',
  'PURCHASE_ORDER_APPROVED',
  'PURCHASE_ORDER_REJECTED',
  'PURCHASE_ORDER_REOPENED',
  'PURCHASE_ORDER_CANCELLED',
  'PURCHASE_ORDER_PARTIALLY_RECEIVED',
  'PURCHASE_ORDER_RECEIVED',
] as const;

export type ProcurementNotificationEvent = (typeof PROCUREMENT_NOTIFICATION_EVENTS)[number];

export type ProcurementNotificationPolicy = {
  eventType: ProcurementNotificationEvent;
  notificationType: string;
  emailTemplate: 'PROCUREMENT_EVENT';
  /** Notification preferences use the event name, never a display label. */
  preferenceType: ProcurementNotificationEvent;
};

const POLICY: Record<ProcurementNotificationEvent, ProcurementNotificationPolicy> = {
  MATERIAL_REQUEST_SUBMITTED: {
    eventType: 'MATERIAL_REQUEST_SUBMITTED',
    notificationType: 'MATERIAL_REQUEST_SUBMITTED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'MATERIAL_REQUEST_SUBMITTED',
  },
  MATERIAL_REQUEST_APPROVED: {
    eventType: 'MATERIAL_REQUEST_APPROVED',
    notificationType: 'MATERIAL_REQUEST_APPROVED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'MATERIAL_REQUEST_APPROVED',
  },
  MATERIAL_REQUEST_REJECTED: {
    eventType: 'MATERIAL_REQUEST_REJECTED',
    notificationType: 'MATERIAL_REQUEST_REJECTED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'MATERIAL_REQUEST_REJECTED',
  },
  MATERIAL_REQUEST_REOPENED: {
    eventType: 'MATERIAL_REQUEST_REOPENED',
    notificationType: 'MATERIAL_REQUEST_REOPENED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'MATERIAL_REQUEST_REOPENED',
  },
  MATERIAL_REQUEST_CANCELLED: {
    eventType: 'MATERIAL_REQUEST_CANCELLED',
    notificationType: 'MATERIAL_REQUEST_CANCELLED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'MATERIAL_REQUEST_CANCELLED',
  },
  MATERIAL_REQUEST_CONVERTED: {
    eventType: 'MATERIAL_REQUEST_CONVERTED',
    notificationType: 'MATERIAL_REQUEST_CONVERTED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'MATERIAL_REQUEST_CONVERTED',
  },
  PURCHASE_ORDER_APPROVAL_REQUIRED: {
    eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
    notificationType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
  },
  PURCHASE_ORDER_APPROVED: {
    eventType: 'PURCHASE_ORDER_APPROVED',
    notificationType: 'PURCHASE_ORDER_APPROVED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_APPROVED',
  },
  PURCHASE_ORDER_REJECTED: {
    eventType: 'PURCHASE_ORDER_REJECTED',
    notificationType: 'PURCHASE_ORDER_REJECTED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_REJECTED',
  },
  PURCHASE_ORDER_REOPENED: {
    eventType: 'PURCHASE_ORDER_REOPENED',
    notificationType: 'PURCHASE_ORDER_REOPENED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_REOPENED',
  },
  PURCHASE_ORDER_CANCELLED: {
    eventType: 'PURCHASE_ORDER_CANCELLED',
    notificationType: 'PURCHASE_ORDER_CANCELLED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_CANCELLED',
  },
  PURCHASE_ORDER_PARTIALLY_RECEIVED: {
    eventType: 'PURCHASE_ORDER_PARTIALLY_RECEIVED',
    notificationType: 'PURCHASE_ORDER_PARTIALLY_RECEIVED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_PARTIALLY_RECEIVED',
  },
  PURCHASE_ORDER_RECEIVED: {
    eventType: 'PURCHASE_ORDER_RECEIVED',
    notificationType: 'PURCHASE_ORDER_RECEIVED',
    emailTemplate: 'PROCUREMENT_EVENT',
    preferenceType: 'PURCHASE_ORDER_RECEIVED',
  },
};

export function getProcurementNotificationPolicy(eventType: string): ProcurementNotificationPolicy | null {
  return Object.prototype.hasOwnProperty.call(POLICY, eventType)
    ? POLICY[eventType as ProcurementNotificationEvent]
    : null;
}

export function isProcurementNotificationEvent(value: string): value is ProcurementNotificationEvent {
  return getProcurementNotificationPolicy(value) !== null;
}

/**
 * Procurement defaults are intentionally conservative: in-app is enabled,
 * email is opt-in. Existing generic notification defaults are not allowed to
 * turn procurement mail on implicitly.
 */
export function defaultProcurementChannelEnabled(channel: NotificationOutboxChannel): boolean {
  return channel === NotificationOutboxChannel.IN_APP;
}

export function preferenceTypeForEvent(eventType: string): string | null {
  return getProcurementNotificationPolicy(eventType)?.preferenceType ?? null;
}

export const procurementNotificationEventTypes: readonly string[] = PROCUREMENT_NOTIFICATION_EVENTS;
