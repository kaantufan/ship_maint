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

import { dispatchNotification, dispatchToFacilityAdmins } from './notificationDispatcher';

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

    it.each([
        ['MATERIAL_REQUEST_REOPENED', 'Material request reopened', 'The request is editable again'],
        ['MATERIAL_REQUEST_CANCELLED', 'Material request cancelled', 'The request was cancelled'],
        ['PURCHASE_ORDER_REOPENED', 'Purchase order reopened', 'The order is a draft again'],
    ])('maps %s without losing its semantic recipient payload', async (type, title, message) => {
        await dispatchNotification({ ...payload, type, title, message });

        const db = mocks.getTenantPrisma.mock.results[0].value;
        expect(db.notification.create).toHaveBeenCalledTimes(1);
        expect(db.notification.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                userId: payload.userId,
                type,
                title,
                message,
                metadata: expect.objectContaining({
                    originalType: type,
                    facilityId: payload.facilityId,
                    actionUrl: payload.actionUrl,
                }),
            }),
        }));
        expect(mocks.sendSSEToUser).toHaveBeenCalledTimes(1);
        expect(mocks.sendSSEToUser).toHaveBeenCalledWith(payload.userId, expect.anything());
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

    it('records only safe error metadata when in-app storage, branding, facility lookup, and submission all fail', async () => {
        const secret = 'smtp response recipient@example.test credential=super-secret';
        const submissionError = Object.assign(new Error(secret), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_SUBMISSION_REJECTED',
        });
        const db = makeDb();
        db.notification.create.mockRejectedValue(submissionError);
        db.company.findUnique.mockRejectedValue(submissionError);
        db.facility.findUnique.mockRejectedValue(submissionError);
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.sendMail.mockRejectedValue(submissionError);

        await dispatchNotification({ ...payload, type: 'SYSTEM_ALERT' });

        expect(mocks.logger.error).toHaveBeenCalledWith('Failed to create in-app notification', expect.objectContaining({
            userId: payload.userId,
            type: 'SYSTEM_ALERT',
            errorCode: 'EMAIL_SUBMISSION_REJECTED',
        }));
        expect(mocks.logger.warn).toHaveBeenCalledWith('Failed to fetch company branding', expect.objectContaining({
            companyId: payload.companyId,
            errorType: 'EMAIL_SUBMISSION_REJECTED',
        }));
        expect(mocks.logger.warn).toHaveBeenCalledWith('Failed to fetch facility name', expect.objectContaining({
            facilityId: payload.facilityId,
            errorType: 'EMAIL_SUBMISSION_REJECTED',
        }));
        expect(mocks.logger.error).toHaveBeenCalledWith('Failed to submit email notification', expect.objectContaining({
            userId: payload.userId,
            type: 'SYSTEM_ALERT',
            recipientDomain: 'example.com',
            errorCode: 'EMAIL_SUBMISSION_REJECTED',
        }));
        expect(JSON.stringify([...mocks.logger.error.mock.calls, ...mocks.logger.warn.mock.calls])).not.toContain(secret);
        expect(JSON.stringify(mocks.logger.info.mock.calls)).toContain('IN_APP:fail, EMAIL:fail');
    });

    it('falls back to default preferences and marks a zero-recipient submission as failed', async () => {
        const preferenceError = Object.assign(new Error('preferences include recipient@example.test'), {
            name: 'EmailSubmissionError',
            code: 'EMAIL_PROVIDER_RESPONSE_INVALID',
        });
        const db = makeDb();
        db.notificationPreference.findMany.mockRejectedValue(preferenceError);
        mocks.getTenantPrisma.mockReturnValue(db);
        mocks.sendMail.mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 0, rejectedRecipientCount: 1, attemptCount: 1 });

        await dispatchNotification({ ...payload, type: 'SYSTEM_ALERT' });

        expect(mocks.logger.warn).toHaveBeenCalledWith('Failed to fetch notification preferences, using defaults', expect.objectContaining({
            userId: payload.userId,
            type: 'SYSTEM_ALERT',
            errorType: 'EMAIL_PROVIDER_RESPONSE_INVALID',
        }));
        expect(mocks.sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: payload.userEmail }));
        expect(JSON.stringify(mocks.logger.info.mock.calls)).toContain('IN_APP:ok, EMAIL:fail');
        expect(JSON.stringify(mocks.logger.warn.mock.calls)).not.toContain('recipient@example.test');
    });

    it('sanitizes an outer facility-admin lookup failure without attempting delivery', async () => {
        const db = makeDb() as any;
        db.user = {
            findMany: vi.fn().mockRejectedValue(Object.assign(new Error('database password=secret'), {
                name: 'EmailSubmissionError',
                code: 'EMAIL_SUBMISSION_EXHAUSTED',
            })),
        };
        db.facilityAssignment = { findMany: vi.fn() };
        mocks.getTenantPrisma.mockReturnValue(db);

        await dispatchToFacilityAdmins(payload.companyId, payload.facilityId, payload.type, payload.title, payload.message, payload.emailData);

        expect(mocks.logger.error).toHaveBeenCalledWith('Failed to dispatch facility admin notifications', expect.objectContaining({
            companyId: payload.companyId,
            facilityId: payload.facilityId,
            type: payload.type,
            errorType: 'EMAIL_SUBMISSION_EXHAUSTED',
        }));
        expect(mocks.sendMail).not.toHaveBeenCalled();
        expect(JSON.stringify(mocks.logger.error.mock.calls)).not.toContain('password=secret');
    });
});
