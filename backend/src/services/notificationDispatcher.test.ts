import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    sendMail: vi.fn().mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0, attemptCount: 1 }),
    renderEmailTemplate: vi.fn().mockReturnValue({ subject: 'Procurement event', html: '<p>event</p>', text: 'event' }),
    getTenantPrisma: vi.fn(),
    sendSSEToUser: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../config/email', () => ({ sendMail: mocks.sendMail }));
vi.mock('../templates/emailTemplates', () => ({ renderEmailTemplate: mocks.renderEmailTemplate }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../routes/notificationStream', () => ({ sendSSEToUser: mocks.sendSSEToUser }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import { dispatchNotification } from './notificationDispatcher';

const payload = {
    companyId: 'company-1',
    userId: 'user-1',
    userEmail: 'user@example.com',
    type: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
    title: 'Approval required',
    message: 'A technician requested a part',
    facilityId: 'facility-1',
    actionUrl: '/procurement-inbox',
    emailData: { purchaseOrderNumber: 'PO-1' },
};

function makeDb() {
    return {
        notificationPreference: { findMany: vi.fn().mockResolvedValue([]) },
        notification: { create: vi.fn().mockResolvedValue({ id: 'notification-1', createdAt: new Date('2026-07-15T08:00:00.000Z') }) },
        company: { findUnique: vi.fn().mockResolvedValue({ name: 'Acme', appTitle: 'Acme Maintenance', logoUrl: null, primaryColor: null, supportEmail: null }) },
        facility: { findUnique: vi.fn().mockResolvedValue({ name: 'Plant 1' }) },
    };
}

describe('procurement notification dispatcher integration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getTenantPrisma.mockReturnValue(makeDb());
        mocks.sendMail.mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0, attemptCount: 1 });
        mocks.renderEmailTemplate.mockReturnValue({ subject: 'Procurement event', html: '<p>event</p>', text: 'event' });
    });

    it('defaults procurement events to durable in-app delivery and maps the event type', async () => {
        await dispatchNotification(payload);

        const db = mocks.getTenantPrisma.mock.results[0].value;
        expect(db.notification.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                type: 'PURCHASE_ORDER_APPROVAL_REQUIRED',
                metadata: expect.objectContaining({ originalType: payload.type, facilityId: 'facility-1', actionUrl: '/procurement-inbox' }),
            }),
        }));
        expect(mocks.sendSSEToUser).toHaveBeenCalledWith('user-1', expect.objectContaining({ type: 'notification' }));
        expect(mocks.sendMail).not.toHaveBeenCalled();
    });

    it('honours an explicit email opt-in and uses the procurement event template payload', async () => {
        const db = makeDb();
        db.notificationPreference.findMany.mockResolvedValue([
            { channel: 'EMAIL', enabled: true },
            { channel: 'IN_APP', enabled: true },
        ]);
        mocks.getTenantPrisma.mockReturnValue(db);

        await dispatchNotification(payload);

        expect(mocks.renderEmailTemplate).toHaveBeenCalledWith('PROCUREMENT_EVENT', expect.objectContaining({
            title: payload.title,
            message: payload.message,
            actionUrl: payload.actionUrl,
            companyName: 'Acme Maintenance',
            facilityName: 'Plant 1',
        }));
        expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: payload.userEmail }));
    });
});
