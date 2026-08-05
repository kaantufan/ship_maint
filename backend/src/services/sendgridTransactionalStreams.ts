import { PROCUREMENT_NOTIFICATION_EVENTS } from './procurementNotificationPolicy';
import { SECURITY_EVENT_TYPES } from './securityEventOutboxService';

// Keep this provider policy independent from invitation delivery runtime
// imports: that module consults the monitor and would create a cycle here.
export const SENDGRID_INVITATION_OUTBOX_EVENT_TYPE = 'TENANT_ACCESS_INVITATION' as const;

export const SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES = Object.freeze([
    SENDGRID_INVITATION_OUTBOX_EVENT_TYPE,
    ...SECURITY_EVENT_TYPES,
    ...PROCUREMENT_NOTIFICATION_EVENTS,
] as const);

export type SendGridTransactionalStream = 'invitation' | 'security' | 'procurement';

export function sendGridTransactionalStreamFor(eventType: string): SendGridTransactionalStream | null {
    if (eventType === SENDGRID_INVITATION_OUTBOX_EVENT_TYPE) return 'invitation';
    if ((SECURITY_EVENT_TYPES as readonly string[]).includes(eventType)) return 'security';
    if ((PROCUREMENT_NOTIFICATION_EVENTS as readonly string[]).includes(eventType)) return 'procurement';
    return null;
}
