import { describe, expect, it } from 'vitest';
import { PROCUREMENT_NOTIFICATION_EVENTS } from './procurementNotificationPolicy';
import { SECURITY_EVENT_TYPES } from './securityEventOutboxService';
import {
    SENDGRID_INVITATION_OUTBOX_EVENT_TYPE,
    SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES,
    sendGridTransactionalStreamFor,
} from './sendgridTransactionalStreams';

describe('SendGrid transactional stream policy', () => {
    it('keeps the accepted event vocabulary closed and complete', () => {
        expect(SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES).toEqual([
            SENDGRID_INVITATION_OUTBOX_EVENT_TYPE,
            ...SECURITY_EVENT_TYPES,
            ...PROCUREMENT_NOTIFICATION_EVENTS,
        ]);
        expect(Object.isFrozen(SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES)).toBe(true);
    });

    it('maps invitation, security, and procurement events without a provider call', () => {
        expect(sendGridTransactionalStreamFor(SENDGRID_INVITATION_OUTBOX_EVENT_TYPE)).toBe('invitation');
        expect(sendGridTransactionalStreamFor(SECURITY_EVENT_TYPES[0])).toBe('security');
        expect(sendGridTransactionalStreamFor(PROCUREMENT_NOTIFICATION_EVENTS[0])).toBe('procurement');
        expect(sendGridTransactionalStreamFor('UNKNOWN_EVENT')).toBeNull();
    });
});
