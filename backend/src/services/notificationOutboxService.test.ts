import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationOutboxChannel, NotificationOutboxStatus, UserRole } from '@prisma/client';
import { config } from '../config';
import { buildEmailDeliveryCorrelation, verifyEmailDeliveryCorrelation } from './emailDeliveryCorrelation';
import { reconcileExpiredEmailSubmissions } from './emailSubmissionQuarantineService';
import {
  buildInvitationToken,
  digestInvitationToken,
} from './tenantAccessInvitationDelivery';

const {
  sendMailMock, companyFindManyMock, getTenantPrismaMock,
  senderDisabledMock, senderDisabledForSubmissionMock, transportProfileMock,
} = vi.hoisted(() => ({
  sendMailMock: vi.fn().mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0, attemptCount: 1 }),
  companyFindManyMock: vi.fn().mockResolvedValue([]),
  getTenantPrismaMock: vi.fn(),
  senderDisabledMock: vi.fn().mockResolvedValue(false),
  senderDisabledForSubmissionMock: vi.fn().mockResolvedValue(false),
  transportProfileMock: vi.fn(() => 'sendgrid_invitation'),
}));

vi.mock('../config/email', () => ({
  sendMail: sendMailMock,
  isEmailTransportProfileReady: () => true,
  getTenantAccessInvitationTransportProfile: transportProfileMock,
  buildEmailTransportMessageId: (value?: string) => value ? `<${value}@example.test>` : undefined,
}));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../config/database', () => ({ prisma: { company: { findMany: companyFindManyMock } } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: getTenantPrismaMock }));
vi.mock('./sendgridDeliverabilityMonitor', () => ({
  isSendGridInvitationSenderDisabled: senderDisabledMock,
  isSendGridInvitationSenderDisabledForSubmission: senderDisabledForSubmissionMock,
}));

import {
  processNotificationOutboxRow,
  claimNotificationOutboxRows,
  drainNotificationOutbox,
  replayNotificationOutbox,
  reconcileExpiredInvitationDeliveries,
  renewNotificationOutboxLease,
  NOTIFICATION_OUTBOX_MAX_ATTEMPTS,
} from './notificationOutboxService';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'outbox-1', domainEventId: 'delivery-correlation', companyId: 'company-1', facilityId: 'facility-1',
    eventType: 'MATERIAL_REQUEST_APPROVED', recipientId: 'user-1',
    recipientNameSnapshot: 'Requester', recipientEmailSnapshot: 'requester@example.test',
    channel: NotificationOutboxChannel.IN_APP, actionUrl: '/material-requests/request-1',
    title: 'Approved', message: 'Approved', payload: { materialRequestId: 'request-1' },
    status: NotificationOutboxStatus.PROCESSING, attemptCount: 1,
    availableAt: new Date(), lockExpiresAt: new Date(Date.now() + 60_000), lockToken: 'lock-1',
    ...overrides,
  } as any;
}

function db(overrides: Record<string, any> = {}) {
  return {
    user: { findFirst: vi.fn().mockResolvedValue({
      id: 'user-1', companyId: 'company-1', isActive: true, deletedAt: null,
      role: UserRole.TECHNICIAN, emailDeliveryComplaintAt: null,
    }) },
    facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
    notificationPreference: { findFirst: vi.fn().mockResolvedValue(null) },
    notification: { upsert: vi.fn().mockResolvedValue({ id: 'notification-1', createdAt: new Date() }) },
    notificationOutbox: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    ...overrides,
  } as any;
}

describe('notification outbox processor', () => {
  beforeEach(() => {
    sendMailMock.mockReset().mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0, attemptCount: 1 });
    companyFindManyMock.mockReset().mockResolvedValue([]);
    getTenantPrismaMock.mockReset();
    senderDisabledMock.mockReset().mockResolvedValue(false);
    senderDisabledForSubmissionMock.mockReset().mockResolvedValue(false);
    transportProfileMock.mockReset().mockReturnValue('sendgrid_invitation');
  });

  afterEach(() => {
    delete process.env.EMAIL_DELIVERY_CORRELATION_SECRET;
  });

  it('upserts in-app delivery by outbox id and never duplicates the notification', async () => {
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    const first = await processNotificationOutboxRow(tenant, row());
    const second = await processNotificationOutboxRow(tenant, row());
    expect(first).toBe('sent');
    expect(second).toBe('sent');
    expect(tenant.notification.upsert).toHaveBeenCalledTimes(2);
    expect(tenant.notification.upsert.mock.calls[0][0].where).toEqual({ companyId_outboxId: { companyId: 'company-1', outboxId: 'outbox-1' } });
  });

  it('dead-letters an unknown event without mapping it to SYSTEM_ALERT', async () => {
    const tenant = db();
    const result = await processNotificationOutboxRow(tenant, row({ eventType: 'NOT_A_REAL_EVENT' }));
    expect(result).toBe('dead');
    expect(tenant.notification.upsert).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ status: NotificationOutboxStatus.DEAD_LETTER });
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toContain('UNKNOWN_NOTIFICATION_EVENT');
  });

  it('delivers a certificate reminder in-app with its translation key and honours the IN_APP preference', async () => {
    const reminder = row({
      eventType: 'CERTIFICATE_EXPIRED',
      actionUrl: '/certificates/cert-1',
      payload: { i18nKey: 'notifications.reminders.certificateExpired', i18nParams: { name: 'IOPP' }, certificateId: 'cert-1' },
    });
    const tenant = db();
    expect(await processNotificationOutboxRow(tenant, reminder)).toBe('sent');
    expect(tenant.notification.upsert.mock.calls[0][0].create).toMatchObject({
      type: 'CERTIFICATE_EXPIRED',
      metadata: expect.objectContaining({
        actionUrl: '/certificates/cert-1',
        facilityId: 'facility-1',
        i18nKey: 'notifications.reminders.certificateExpired',
        i18nParams: { name: 'IOPP' },
      }),
    });
    expect(tenant.notificationPreference.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ channel: NotificationOutboxChannel.IN_APP, type: 'CERTIFICATE_EXPIRING' }),
    }));

    const muted = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: false }) } });
    expect(await processNotificationOutboxRow(muted, reminder)).toBe('sent');
    expect(muted.notification.upsert).not.toHaveBeenCalled();
  });

  it('delivers the exact evaluation review event to the fixed operator without tenant-recipient preferences', async () => {
    const tenant = db();
    const result = await processNotificationOutboxRow(tenant, row({
      facilityId: null,
      eventType: 'EVALUATION_REVIEW_REQUEST',
      recipientId: null,
      recipientNameSnapshot: 'Neryth Platform Review',
      recipientEmailSnapshot: 'support.neryth@gmail.com',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/admin/registrations',
      title: '30-day evaluation review request',
      message: 'A verified evaluation request is awaiting review.',
      payload: {
        companyName: 'Acme Operations', workspaceCode: 'acme', ownerName: 'Ada Owner',
        ownerEmail: 'ada@example.test', verifiedAt: '2026-08-24T12:00:00.000Z',
      },
    }));

    expect(result).toBe('sent');
    expect(tenant.user.findFirst).not.toHaveBeenCalled();
    expect(tenant.notificationPreference.findFirst).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'support.neryth@gmail.com',
      subject: expect.stringContaining('Acme Operations'),
      html: expect.stringContaining('https://admin.neryth.com/admin/registrations'),
    }), { maxAttempts: 1 });
  });

  it('builds the evaluation-review email link from the configured admin origin instead of the tenant app origin', async () => {
    const adminOrigin = config.adminWebAuthnOrigin;
    const tenantAppUrl = config.appUrl;
    try {
      config.adminWebAuthnOrigin = 'https://review-console.example.test';
      config.appUrl = 'https://tenant-app.example.test';
      const tenant = db();
      await expect(processNotificationOutboxRow(tenant, row({
        facilityId: null,
        eventType: 'EVALUATION_REVIEW_REQUEST',
        recipientId: null,
        recipientEmailSnapshot: 'support.neryth@gmail.com',
        channel: NotificationOutboxChannel.EMAIL,
        actionUrl: '/admin/registrations',
        payload: {
          companyName: 'Acme', workspaceCode: 'acme', ownerName: 'Ada',
          ownerEmail: 'ada@example.test', verifiedAt: '2026-08-24T12:00:00.000Z',
        },
      }))).resolves.toBe('sent');
      expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
        html: expect.stringContaining('https://review-console.example.test/admin/registrations'),
        text: expect.stringContaining('https://review-console.example.test/admin/registrations'),
      }), { maxAttempts: 1 });
      expect(JSON.stringify(sendMailMock.mock.calls)).not.toContain('https://tenant-app.example.test');
    } finally {
      config.adminWebAuthnOrigin = adminOrigin;
      config.appUrl = tenantAppUrl;
    }
  });

  it('fails closed when an evaluation review row changes recipient or admin-link origin', async () => {
    for (const overrides of [
      { recipientEmailSnapshot: 'attacker@example.test' },
      { actionUrl: 'https://attacker.example/admin/registrations' },
      { actionUrl: 'https://admin.neryth.com/admin/registrations' },
      { actionUrl: '//attacker.example/admin/registrations' },
      { actionUrl: '/verify-email' },
      { actionUrl: '/admin/registrations?next=https://attacker.example' },
      { actionUrl: '/admin/registrations#external' },
      { recipientId: 'user-1' },
      { channel: NotificationOutboxChannel.IN_APP },
    ]) {
      const tenant = db();
      await expect(processNotificationOutboxRow(tenant, row({
        facilityId: null,
        eventType: 'EVALUATION_REVIEW_REQUEST',
        recipientId: null,
        recipientEmailSnapshot: 'support.neryth@gmail.com',
        channel: NotificationOutboxChannel.EMAIL,
        actionUrl: '/admin/registrations',
        payload: {
          companyName: 'Acme', workspaceCode: 'acme', ownerName: 'Ada',
          ownerEmail: 'ada@example.test', verifiedAt: '2026-08-24T12:00:00.000Z',
        },
        ...overrides,
      }))).resolves.toBe('dead');
      expect(sendMailMock).not.toHaveBeenCalled();
      sendMailMock.mockClear();
    }
  });

  it('delivers the mobile deletion notice to the fixed operator with ids and dates only', async () => {
    const notice = {
      facilityId: null,
      eventType: 'MOBILE_DELETION_REQUEST_NOTICE',
      recipientId: null,
      recipientEmailSnapshot: 'support.neryth@gmail.com',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/',
      payload: {
        companyName: 'Acme', companyId: 'company-1', deletionRequestId: 'request-1', userId: 'user-1',
        userRole: 'TECHNICIAN', requestedAt: '2026-08-05T02:00:00.000Z', dueAt: '2026-09-04T02:00:00.000Z',
      },
    };
    const tenant = db();
    await expect(processNotificationOutboxRow(tenant, row(notice))).resolves.toBe('sent');
    expect(tenant.user.findFirst).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'support.neryth@gmail.com',
      subject: '[Neryth] Account deletion request — due 2026-09-04',
    }), { maxAttempts: 1 });
    sendMailMock.mockClear();

    for (const overrides of [
      { recipientEmailSnapshot: 'attacker@example.test' },
      { actionUrl: '/admin/registrations' },
      { recipientId: 'user-1' },
      { channel: NotificationOutboxChannel.IN_APP },
      { payload: { ...notice.payload, deviceId: 'device-1' } },
      { payload: { ...notice.payload, dueAt: 'tomorrow' } },
    ]) {
      const bad = db();
      await expect(processNotificationOutboxRow(bad, row({ ...notice, ...overrides }))).resolves.toBe('dead');
      expect(bad.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toBe('INVALID_MOBILE_DELETION_NOTICE');
      expect(sendMailMock).not.toHaveBeenCalled();
    }
  });

  it('delivers the support-thread notice with the tenant name and inbox link only, and fails closed on any drift', async () => {
    const notice = {
      facilityId: null,
      eventType: 'SUPPORT_THREAD_OPERATOR_NOTICE',
      recipientId: null,
      recipientEmailSnapshot: 'support.neryth@gmail.com',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/admin/support',
      payload: { companyName: 'Acme <b>Marine</b>', createdAt: '2026-11-29T09:00:00.000Z', budget: 'shared' },
    };
    const tenant = db();
    await expect(processNotificationOutboxRow(tenant, row(notice))).resolves.toBe('sent');
    expect(tenant.user.findFirst).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'support.neryth@gmail.com',
      subject: '[Neryth] New support request',
      html: expect.stringContaining('https://admin.neryth.com/admin/support'),
    }), { maxAttempts: 1 });
    expect(sendMailMock.mock.calls[0][0].html).toContain('Acme &lt;b&gt;Marine&lt;/b&gt;');
    sendMailMock.mockClear();

    for (const overrides of [
      { recipientEmailSnapshot: 'attacker@example.test' },
      { actionUrl: '/admin/registrations' },
      { actionUrl: 'https://attacker.example/admin/support' },
      { recipientId: 'user-1' },
      { channel: NotificationOutboxChannel.IN_APP },
      { payload: { ...notice.payload, subject: 'tenant-written text' } },
      { payload: { ...notice.payload, createdAt: 'yesterday' } },
    ]) {
      const bad = db();
      await expect(processNotificationOutboxRow(bad, row({ ...notice, ...overrides }))).resolves.toBe('dead');
      expect(bad.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toBe('INVALID_SUPPORT_THREAD_NOTICE');
      expect(sendMailMock).not.toHaveBeenCalled();
    }
  });

  it('keeps the database review request authoritative when operator SMTP delivery is deferred', async () => {
    sendMailMock.mockRejectedValueOnce(Object.assign(new Error('temporary failure'), {
      name: 'EmailSubmissionError', code: 'EMAIL_SUBMISSION_EXHAUSTED', retryable: true,
    }));
    const tenant = db();
    await expect(processNotificationOutboxRow(tenant, row({
      facilityId: null,
      eventType: 'EVALUATION_REVIEW_REQUEST',
      recipientId: null,
      recipientNameSnapshot: 'Neryth Platform Review',
      recipientEmailSnapshot: 'support.neryth@gmail.com',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/admin/registrations',
      payload: {
        companyName: 'Acme', workspaceCode: 'acme', ownerName: 'Ada',
        ownerEmail: 'ada@example.test', verifiedAt: '2026-08-24T12:00:00.000Z',
      },
    }))).resolves.toBe('retry');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.PENDING,
      lastError: 'EMAIL_SUBMISSION_EXHAUSTED',
    });
    expect(tenant).not.toHaveProperty('selfServiceEnrollment.delete');
    expect(tenant).not.toHaveProperty('selfServiceEnrollment.update');
  });

  it('quarantines an accepted evaluation-review email when durable finalization fails', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('final update failed'));
    const tenant = db({ notificationOutbox: { updateMany } });

    await expect(processNotificationOutboxRow(tenant, row({
      facilityId: null,
      eventType: 'EVALUATION_REVIEW_REQUEST',
      recipientId: null,
      recipientNameSnapshot: 'Neryth Platform Review',
      recipientEmailSnapshot: 'support.neryth@gmail.com',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/admin/registrations',
      payload: {
        companyName: 'Acme', workspaceCode: 'acme', ownerName: 'Ada',
        ownerEmail: 'ada@example.test', verifiedAt: '2026-08-24T12:00:00.000Z',
      },
    }))).resolves.toBe('unknown');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[1][0].data).toMatchObject({ deliveryStatus: 'SUBMITTING' });
  });

  it.each([
    NotificationOutboxChannel.IN_APP,
    NotificationOutboxChannel.EMAIL,
  ])('dead-letters a %s row when recipient facility access was revoked before dispatch', async (channel) => {
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1',
        companyId: 'company-1',
        role: UserRole.TECHNICIAN,
        isActive: true,
        deletedAt: null,
        emailDeliveryComplaintAt: null,
      }) },
      facilityAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
      notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) },
    });

    await expect(processNotificationOutboxRow(tenant, row({ channel }))).resolves.toBe('dead');
    expect(tenant.notification.upsert).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      lastError: 'NOTIFICATION_RECIPIENT_FACILITY_ACCESS_REVOKED',
    });
  });

  it('keeps a revoked recipient terminal when an operator attempts replay', async () => {
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1',
        companyId: 'company-1',
        role: UserRole.TECHNICIAN,
        isActive: true,
        deletedAt: null,
        emailDeliveryComplaintAt: null,
      }) },
      facilityAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
      notificationOutbox: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'outbox-1',
          companyId: 'company-1',
          facilityId: 'facility-1',
          recipientId: 'user-1',
        }),
        findMany: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });

    await expect(replayNotificationOutbox(tenant, 'company-1', 'outbox-1')).resolves.toBe(false);
    expect(tenant.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'outbox-1',
        companyId: 'company-1',
        status: NotificationOutboxStatus.DEAD_LETTER,
      }),
      data: expect.objectContaining({
        lastError: 'NOTIFICATION_RECIPIENT_FACILITY_ACCESS_REVOKED',
      }),
    }));
    expect(tenant.notificationOutbox.updateMany.mock.calls.some(
      (call: any[]) => call[0]?.data?.status === NotificationOutboxStatus.PENDING,
    )).toBe(false);
  });

  it('allows an operator replay of the exact fixed-recipient evaluation review event', async () => {
    const tenant = db({
      notificationOutbox: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'outbox-1', companyId: 'company-1', facilityId: null,
          eventType: 'EVALUATION_REVIEW_REQUEST', recipientId: null,
          recipientEmailSnapshot: 'support.neryth@gmail.com',
        }),
        findMany: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });
    tenant.$transaction = vi.fn(async (callback: (tx: typeof tenant) => unknown) => callback(tenant));

    await expect(replayNotificationOutbox(tenant, 'company-1', 'outbox-1')).resolves.toBe(true);
    expect(tenant.user.findFirst).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: NotificationOutboxStatus.PENDING, attemptCount: 0 }),
    }));
  });

  it('rejects a cross-tenant recipient, exempts tenant admins, and preserves valid assigned recipients', async () => {
    const foreign = db({
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1',
        companyId: 'other-company',
        role: UserRole.TECHNICIAN,
        isActive: true,
        deletedAt: null,
        emailDeliveryComplaintAt: null,
      }) },
    });
    await expect(processNotificationOutboxRow(foreign, row())).resolves.toBe('dead');
    expect(foreign.notification.upsert).not.toHaveBeenCalled();

    const admin = db({
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1',
        companyId: 'company-1',
        role: UserRole.ADMIN,
        isActive: true,
        deletedAt: null,
        emailDeliveryComplaintAt: null,
      }) },
      facilityAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
    });
    await expect(processNotificationOutboxRow(admin, row())).resolves.toBe('sent');
    expect(admin.notification.upsert).toHaveBeenCalledTimes(1);

    const assigned = db();
    await expect(processNotificationOutboxRow(assigned, row())).resolves.toBe('sent');
    expect(assigned.notification.upsert).toHaveBeenCalledTimes(1);
  });

  it('retries provider failure with bounded backoff and dead-letters at the limit', async () => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('EMAIL_SUBMISSION_EXHAUSTED'), {
      name: 'EmailSubmissionError', code: 'EMAIL_SUBMISSION_EXHAUSTED', retryable: true,
    }));
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    const result = await processNotificationOutboxRow(tenant, row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: NOTIFICATION_OUTBOX_MAX_ATTEMPTS }));
    expect(result).toBe('dead');
    const update = tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0];
    expect(update.data.status).toBe(NotificationOutboxStatus.DEAD_LETTER);
    expect(update.data.lastError).toContain('EMAIL_SUBMISSION_EXHAUSTED');
  });

  it('mails the stored in-app path as an absolute link on the configured app origin', async () => {
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });

    await expect(processNotificationOutboxRow(tenant, row({ channel: NotificationOutboxChannel.EMAIL }))).resolves.toBe('sent');

    const expected = new URL('/material-requests/request-1', config.appUrl).toString();
    const mail = sendMailMock.mock.calls.at(-1)?.[0];
    expect(mail.html).toContain(`href="${expected}"`);
    expect(mail.text).toContain(expected);
    expect(mail.html).not.toContain('href="/');
  });

  it.each(['/\\evil.example/login', '/\\/evil.example', '/x\\..\\..\\evil'])(
    'dead-letters the backslash path %s instead of mailing a link off the app origin',
    async (actionUrl) => {
      expect(new URL('/\\evil.example/login', config.appUrl).host).toBe('evil.example');
      const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });

      await expect(processNotificationOutboxRow(tenant, row({ channel: NotificationOutboxChannel.EMAIL, actionUrl }))).resolves.toBe('dead');

      expect(sendMailMock).not.toHaveBeenCalled();
      expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toBe('INVALID_NOTIFICATION_ACTION_URL');
    },
  );

  it('dead-letters a permanent email submission failure without scheduling another attempt', async () => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('EMAIL_SUBMISSION_REJECTED'), {
      name: 'EmailSubmissionError', code: 'EMAIL_SUBMISSION_REJECTED', retryable: false,
    }));
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });

    const result = await processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: 1 }),
    );

    expect(result).toBe('dead');
    const update = tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0];
    expect(update.data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      lastError: 'EMAIL_SUBMISSION_REJECTED',
    });
  });

  it.each([
    ['EENVELOPE', 450],
    ['EMESSAGE', 451],
    ['EAUTH', 454],
  ])('keeps %s SMTP %i failure retryable for outbox ownership', async (providerCode, providerResponseCode) => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('EMAIL_SUBMISSION_EXHAUSTED'), {
      name: 'EmailSubmissionError',
      code: 'EMAIL_SUBMISSION_EXHAUSTED',
      retryable: true,
      providerCode,
      providerResponseCode,
    }));
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });

    const result = await processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: 1 }),
    );

    expect(result).toBe('retry');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.PENDING,
      lastError: 'EMAIL_SUBMISSION_EXHAUSTED',
    });
  });

  it.each([
    ['EENVELOPE', 550],
    ['EMESSAGE', 551],
    ['EAUTH', 554],
  ])('dead-letters %s SMTP %i failure for outbox ownership', async (providerCode, providerResponseCode) => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('EMAIL_SUBMISSION_REJECTED'), {
      name: 'EmailSubmissionError',
      code: 'EMAIL_SUBMISSION_REJECTED',
      retryable: false,
      providerCode,
      providerResponseCode,
    }));
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });

    const result = await processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: 1 }),
    );

    expect(result).toBe('dead');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      lastError: 'EMAIL_SUBMISSION_REJECTED',
    });
  });

  it('does not process a row after losing its lease', async () => {
    const tenant = db({ notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } });
    const result = await processNotificationOutboxRow(tenant, row());
    expect(result).toBe('retry');
    expect(tenant.notification.upsert).not.toHaveBeenCalled();
  });

  it('claims pending and expired processing rows with the tenant predicate and skip-locked SQL', async () => {
    const rows = [row({ status: NotificationOutboxStatus.PENDING, lockToken: null })];
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue(rows),
      notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const tenant = { $transaction: vi.fn(async (callback: (value: any) => Promise<any>) => callback(tx)) } as any;
    const claimed = await claimNotificationOutboxRows(tenant, 'company-1', 10);
    expect(claimed).toHaveLength(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = String(tx.$queryRaw.mock.calls[0][0]?.strings?.join('') ?? tx.$queryRaw.mock.calls[0][0]);
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('"companyId"');
    expect(sql).toContain("'SUBMITTING'");
    expect(sql).toContain("'SUBMISSION_UNKNOWN'");
    expect(tx.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'company-1' }) }));
    expect(claimed[0].lockToken).toEqual(expect.any(String));
  });

  it('never calls SMTP when the committed pre-submit arm fails', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('arm write failed'));
    const tenant = db({
      notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) },
      notificationOutbox: { updateMany },
    });

    await expect(processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL }),
    )).rejects.toThrow('arm write failed');
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('does not call SMTP when a late callback replaces the armed retry before the exact-attempt lock', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tenant = db({
      notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) },
      notificationOutbox: { updateMany },
    });

    await expect(processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL }),
    )).resolves.toBe('retry');
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(updateMany.mock.calls[2][0].where).toMatchObject({
      status: NotificationOutboxStatus.PROCESSING,
      deliveryStatus: 'SUBMITTING',
      submissionAttemptId: expect.any(String),
      transportMessageId: expect.any(String),
    });
  });

  it('leaves accepted-but-unfinalized mail non-reclaimable and never resubmits it', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('final update failed'));
    const tenant = db({
      notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) },
      notificationOutbox: { updateMany },
    });

    await expect(processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL }),
    )).resolves.toBe('unknown');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[1][0].data).toMatchObject({ deliveryStatus: 'SUBMITTING' });

    const claimTx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      $executeRaw: vi.fn(),
    };
    const claimDb = { $transaction: vi.fn(async (run: any) => run(claimTx)) } as any;
    await expect(claimNotificationOutboxRows(claimDb, 'company-1', 10)).resolves.toEqual([]);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const sql = claimTx.$queryRaw.mock.calls[0][0].strings.join('');
    expect(sql).toContain("NOT IN ('SUBMITTING', 'SUBMISSION_UNKNOWN')");
  });

  it.each(['ETIMEDOUT', 'ECONNRESET'])('quarantines %s ambiguity once without automatic retry', async (providerCode) => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('unknown submission'), {
      name: 'EmailSubmissionError',
      code: 'EMAIL_SUBMISSION_UNKNOWN',
      state: 'unknown',
      retryable: false,
      providerCode,
    }));
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });

    await expect(processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL }),
    )).resolves.toBe('unknown');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0]).toMatchObject({
      where: { deliveryStatus: 'SUBMITTING' },
      data: {
        status: 'QUARANTINED',
        deliveryStatus: 'SUBMISSION_UNKNOWN',
        lockExpiresAt: null,
        lockToken: null,
      },
    });
  });

  it('creates a provider-callback-resolvable generic transport correlation without logging it', async () => {
    const previousSecret = process.env.EMAIL_DELIVERY_CORRELATION_SECRET;
    process.env.EMAIL_DELIVERY_CORRELATION_SECRET = 'test-correlation-secret-with-at-least-32-bytes';
    try {
      const companyId = '11111111-1111-4111-8111-111111111111';
      const outboxId = '22222222-2222-4222-8222-222222222222';
      const tenant = db({
        notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) },
        user: { findFirst: vi.fn().mockResolvedValue({
          id: 'user-1', companyId, isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
        }) },
      });
      await expect(processNotificationOutboxRow(tenant, row({
        id: outboxId,
        companyId,
        channel: NotificationOutboxChannel.EMAIL,
      }))).resolves.toBe('sent');
      const correlationId = sendMailMock.mock.calls.at(-1)?.[0].correlationId;
      expect(verifyEmailDeliveryCorrelation(correlationId, process.env.EMAIL_DELIVERY_CORRELATION_SECRET))
        .toEqual({ companyId, outboxId });
      const armed = tenant.notificationOutbox.updateMany.mock.calls[1][0].data;
      expect(armed.transportMessageId).toBe(`<${correlationId}@example.test>`);
      expect(armed).not.toHaveProperty('reconciledAt');
      expect(armed).not.toHaveProperty('reconciledById');
      expect(armed).not.toHaveProperty('reconciliationDecision');
      expect(armed).not.toHaveProperty('reconciliationReasonCode');
    } finally {
      if (previousSecret === undefined) delete process.env.EMAIL_DELIVERY_CORRELATION_SECRET;
      else process.env.EMAIL_DELIVERY_CORRELATION_SECRET = previousSecret;
    }
  });

  it('atomically quarantines only bounded expired SUBMITTING rows', async () => {
    const queryRaw = vi.fn()
      .mockResolvedValueOnce([{ id: 'outbox-1' }])
      .mockResolvedValueOnce([]);
    const tenant = { $queryRaw: queryRaw } as any;
    const now = new Date('2026-07-19T10:00:00.000Z');
    await expect(reconcileExpiredEmailSubmissions(tenant, 'company-1', now, 500)).resolves.toBe(1);
    await expect(reconcileExpiredEmailSubmissions(tenant, 'company-1', now, 500)).resolves.toBe(0);
    const sql = queryRaw.mock.calls[0][0].strings.join('');
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('LIMIT ');
    expect(sql).toContain("'SUBMITTING'");
    expect(sql).toContain("'QUARANTINED'");
    expect(sql).toContain('"companyId"');
    expect(queryRaw.mock.calls[0][0].values).toContain(100);
  });

  it('suppresses disabled preferences and delivers email and in-app rows', async () => {
    const disabled = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: false }) } });
    expect(await processNotificationOutboxRow(disabled, row({ channel: NotificationOutboxChannel.EMAIL }))).toBe('sent');
    expect(sendMailMock).not.toHaveBeenCalled();

    const email = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(email, row({ channel: NotificationOutboxChannel.EMAIL }))).toBe('sent');
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'requester@example.test' }),
      { maxAttempts: 1 },
    );

    const inApp = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(inApp, row())).toBe('sent');
    expect(inApp.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.status).toBe(NotificationOutboxStatus.SENT);
  });

  it('never calls SMTP for a recipient with a committed complaint marker', async () => {
    const tenant = db({
      notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) },
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId: 'company-1', isActive: true, deletedAt: null,
        emailDeliveryComplaintAt: new Date('2026-07-19T10:00:00.000Z'),
      }) },
    });
    await expect(processNotificationOutboxRow(
      tenant,
      row({ channel: NotificationOutboxChannel.EMAIL }),
    )).resolves.toBe('dead');
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError)
      .toBe('EMAIL_COMPLAINT_SUPPRESSED');
  });

  it('dead-letters malformed URLs and retries missing recipients/provider failures', async () => {
    const invalidUrl = db();
    expect(await processNotificationOutboxRow(invalidUrl, row({ actionUrl: '//external.example' }))).toBe('dead');
    expect(invalidUrl.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toBe('INVALID_NOTIFICATION_ACTION_URL');

    const missingEmail = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(missingEmail, row({ channel: NotificationOutboxChannel.EMAIL, recipientEmailSnapshot: null }))).toBe('retry');
    expect(missingEmail.notificationOutbox.updateMany.mock.calls.some((call: any[]) => String(call[0]?.data?.lastError).includes('NOTIFICATION_EMAIL_MISSING'))).toBe(true);

    sendMailMock.mockRejectedValue(Object.assign(new Error('EMAIL_SUBMISSION_EXHAUSTED'), {
      name: 'EmailSubmissionError', code: 'EMAIL_SUBMISSION_EXHAUSTED', retryable: true,
    }));
    const provider = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(provider, row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: 2 }))).toBe('retry');
    expect(provider.notificationOutbox.updateMany.mock.calls.some((call: any[]) => String(call[0]?.data?.lastError).includes('EMAIL_SUBMISSION_EXHAUSTED'))).toBe(true);
  });

  it('supports fallback row claiming, lease renewal, drain orchestration, and replay', async () => {
    const fallbackTx = {
      notificationOutbox: {
        findMany: vi.fn().mockResolvedValue([row({ status: NotificationOutboxStatus.PENDING, lockToken: null })]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const fallbackDb: any = { $transaction: vi.fn(async (cb: any) => cb(fallbackTx)) };
    const claimed = await claimNotificationOutboxRows(fallbackDb, 'company-1', 500);
    expect(claimed).toHaveLength(1);
    expect(fallbackTx.notificationOutbox.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));

    const renewed = db({ $executeRaw: vi.fn().mockResolvedValue(1) });
    await expect(renewNotificationOutboxLease(renewed, { id: 'outbox-1', companyId: 'company-1', lockToken: 'lock-1' })).resolves.toBe(true);
    const lost = db({ $executeRaw: vi.fn().mockResolvedValue(0) });
    await expect(renewNotificationOutboxLease(lost, { id: 'outbox-1', companyId: 'company-1', lockToken: 'lock-1' })).resolves.toBe(false);

    const empty = db({ notificationOutbox: { findMany: vi.fn().mockResolvedValue([]), updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });
    empty.notificationOutbox.findFirst = vi.fn().mockResolvedValue({
      id: 'outbox-1',
      companyId: 'company-1',
      facilityId: 'facility-1',
      recipientId: 'user-1',
    });
    empty.$transaction = vi.fn(async (callback: any) => callback(empty));
    getTenantPrismaMock.mockReturnValue(empty);
    await expect(drainNotificationOutbox('company-1', { batchSize: 1, maxBatches: 1 })).resolves.toEqual({
      claimed: 0, sent: 0, retried: 0, dead: 0, quarantined: 0,
    });
    await expect(replayNotificationOutbox(empty, 'company-1', 'outbox-1')).resolves.toBe(true);
    expect(empty.notificationOutbox.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        eventType: { notIn: expect.arrayContaining([
          'TENANT_ACCESS_INVITATION',
          'SECURITY_PASSWORD_RESET',
          'SECURITY_NEW_DEVICE_LOGIN',
          'SECURITY_DEVICE_DELETION_CONFIRMATION',
        ]) },
      }),
    }));
    empty.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(replayNotificationOutbox(empty, 'company-1', 'outbox-1')).resolves.toBe(false);
  });

  it('dispatches account-security invitations without procurement preferences or snapshots', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const outboxId = '22222222-2222-4222-8222-222222222222';
    const invitationExpiresAt = new Date(Date.now() + 60_000);
    const invitationToken = buildInvitationToken({
      companyId,
      userId: 'user-1',
      invitationId: 'invitation-1',
      expiresAt: invitationExpiresAt,
    });
    const secret = 'notification-outbox-correlation-secret-at-least-32-bytes';
    process.env.EMAIL_DELIVERY_CORRELATION_SECRET = secret;
    const correlationToken = buildEmailDeliveryCorrelation(companyId, outboxId, secret);
    const preference = { findFirst: vi.fn() };
    const tenant = db({
      notificationPreference: preference,
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId, email: 'current@example.test', name: 'Current Name',
        status: 'PENDING', isActive: true, deletedAt: null, emailVerified: false,
        emailVerificationToken: digestInvitationToken(invitationToken),
        emailVerificationExpires: invitationExpiresAt,
        emailVerificationInvitationId: 'invitation-1',
      }) },
    });
    const result = await processNotificationOutboxRow(tenant, row({
      id: outboxId,
      companyId,
      facilityId: null,
      eventType: 'TENANT_ACCESS_INVITATION',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/verify-email',
      invitationId: 'invitation-1',
      invitationExpiresAt,
      deliveryStatus: 'QUEUED',
      recipientEmailSnapshot: null,
    }));
    expect(result).toBe('sent');
    expect(preference.findFirst).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'current@example.test',
      transportMessageId: `<${correlationToken}@example.test>`,
    }), { maxAttempts: 1, transportProfile: 'sendgrid_invitation' });
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0]).toMatchObject({
      where: { id: outboxId, companyId, status: 'PROCESSING', lockToken: 'lock-1' },
      data: { status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED' },
    });
  });

  it('does not report invitation acceptance after losing the finalization lease', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const outboxId = '22222222-2222-4222-8222-222222222222';
    const invitationExpiresAt = new Date(Date.now() + 60_000);
    const invitationToken = buildInvitationToken({
      companyId,
      userId: 'user-1',
      invitationId: 'invitation-1',
      expiresAt: invitationExpiresAt,
    });
    process.env.EMAIL_DELIVERY_CORRELATION_SECRET = 'notification-outbox-correlation-secret-at-least-32-bytes';
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tenant = db({
      notificationOutbox: { updateMany },
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId, email: 'current@example.test', name: 'Current Name',
        status: 'PENDING', isActive: true, deletedAt: null, emailVerified: false,
        emailVerificationToken: digestInvitationToken(invitationToken),
        emailVerificationExpires: invitationExpiresAt,
        emailVerificationInvitationId: 'invitation-1',
      }) },
    });
    await expect(processNotificationOutboxRow(tenant, row({
      id: outboxId,
      companyId,
      facilityId: null,
      eventType: 'TENANT_ACCESS_INVITATION', channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/verify-email', invitationId: 'invitation-1',
      invitationExpiresAt, deliveryStatus: 'QUEUED',
    }))).resolves.toBe('retry');
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it('records claim attempt time and reconciles expiry without touching processing leases', async () => {
    const fallbackTx = {
      notificationOutbox: {
        findMany: vi.fn().mockResolvedValue([row({ status: NotificationOutboxStatus.PENDING, lockToken: null })]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const tenant: any = { $transaction: vi.fn(async (cb: any) => cb(fallbackTx)) };
    await claimNotificationOutboxRows(tenant, 'company-1', 1, new Date('2026-07-17T10:00:00.000Z'));
    expect(fallbackTx.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastAttemptAt: new Date('2026-07-17T10:00:00.000Z') }),
    }));

    const expiryUpdate = vi.fn()
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValueOnce({ count: 1 });
    const expiryFind = vi.fn().mockResolvedValue([
      { id: 'sent-1', status: NotificationOutboxStatus.SENT },
      { id: 'sent-2', status: NotificationOutboxStatus.DEAD_LETTER },
      { id: 'pending-1', status: NotificationOutboxStatus.PENDING },
    ]);
    await expect(reconcileExpiredInvitationDeliveries(
      db({ notificationOutbox: { findMany: expiryFind, updateMany: expiryUpdate } }),
      'company-1',
      new Date('2026-07-17T10:00:00.000Z'),
    )).resolves.toBe(3);
    expect(expiryUpdate.mock.calls.every((call: any[]) => call[0].where.status !== NotificationOutboxStatus.PROCESSING)).toBe(true);
    expect(expiryFind).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        deliveryStatus: { notIn: ['CONFIRMED', 'EXPIRED', 'COMPLAINED'] },
      }),
      orderBy: [{ invitationExpiresAt: 'asc' }, { id: 'asc' }],
      take: 100,
    }));
  });

  it('reconciles expiry in deterministic bounded pages and preserves concurrent terminal changes', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `pending-${String(index).padStart(3, '0')}`,
      status: NotificationOutboxStatus.PENDING,
    }));
    const findMany = vi.fn()
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce([{ id: 'pending-100', status: NotificationOutboxStatus.PENDING }]);
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 99 })
      .mockResolvedValueOnce({ count: 1 });
    const tenant = db({ notificationOutbox: { findMany, updateMany } });
    const now = new Date('2026-07-17T10:00:00.000Z');

    await expect(reconcileExpiredInvitationDeliveries(tenant, 'company-1', now)).resolves.toBe(99);
    await expect(reconcileExpiredInvitationDeliveries(tenant, 'company-1', now)).resolves.toBe(1);

    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0][0].take).toBe(100);
    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      companyId: 'company-1',
      status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.QUARANTINED] },
      deliveryStatus: { notIn: ['CONFIRMED', 'EXPIRED', 'COMPLAINED'] },
    });
  });
});
