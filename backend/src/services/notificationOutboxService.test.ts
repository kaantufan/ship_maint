import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationOutboxChannel, NotificationOutboxStatus } from '@prisma/client';

const { sendMailMock, sseMock, companyFindManyMock, getTenantPrismaMock } = vi.hoisted(() => ({
  sendMailMock: vi.fn().mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0, attemptCount: 1 }),
  sseMock: vi.fn(),
  companyFindManyMock: vi.fn().mockResolvedValue([]),
  getTenantPrismaMock: vi.fn(),
}));

vi.mock('../config/email', () => ({ sendMail: sendMailMock }));
vi.mock('../routes/notificationStream', () => ({ sendSSEToUser: sseMock }));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../config/database', () => ({ prisma: { company: { findMany: companyFindManyMock } } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: getTenantPrismaMock }));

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
    id: 'outbox-1', companyId: 'company-1', facilityId: 'facility-1',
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
    user: { findFirst: vi.fn().mockResolvedValue(null) },
    notificationPreference: { findFirst: vi.fn().mockResolvedValue(null) },
    notification: { upsert: vi.fn().mockResolvedValue({ id: 'notification-1', createdAt: new Date() }) },
    notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findMany: vi.fn() },
    ...overrides,
  } as any;
}

describe('notification outbox processor', () => {
  beforeEach(() => {
    sendMailMock.mockReset().mockResolvedValue({ state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0, attemptCount: 1 });
    sseMock.mockReset();
    companyFindManyMock.mockReset().mockResolvedValue([]);
    getTenantPrismaMock.mockReset();
  });

  it('upserts in-app delivery by outbox id and never duplicates the notification', async () => {
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    const first = await processNotificationOutboxRow(tenant, row());
    const second = await processNotificationOutboxRow(tenant, row());
    expect(first).toBe('sent');
    expect(second).toBe('sent');
    expect(tenant.notification.upsert).toHaveBeenCalledTimes(2);
    expect(tenant.notification.upsert.mock.calls[0][0].where).toEqual({ companyId_outboxId: { companyId: 'company-1', outboxId: 'outbox-1' } });
    expect(sseMock).toHaveBeenCalledTimes(2);
  });

  it('dead-letters an unknown event without mapping it to SYSTEM_ALERT', async () => {
    const tenant = db();
    const result = await processNotificationOutboxRow(tenant, row({ eventType: 'NOT_A_REAL_EVENT' }));
    expect(result).toBe('dead');
    expect(tenant.notification.upsert).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({ status: NotificationOutboxStatus.DEAD_LETTER });
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError).toContain('UNKNOWN_NOTIFICATION_EVENT');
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
    expect(tx.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'company-1' }) }));
    expect(claimed[0].lockToken).toEqual(expect.any(String));
  });

  it('suppresses disabled preferences, delivers email, and tolerates an SSE client failure', async () => {
    const disabled = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: false }) } });
    expect(await processNotificationOutboxRow(disabled, row({ channel: NotificationOutboxChannel.EMAIL }))).toBe('sent');
    expect(sendMailMock).not.toHaveBeenCalled();

    const email = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(email, row({ channel: NotificationOutboxChannel.EMAIL }))).toBe('sent');
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'requester@example.test' }),
      { maxAttempts: 1 },
    );

    sseMock.mockImplementationOnce(() => { throw new Error('client disconnected'); });
    const inApp = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(inApp, row())).toBe('sent');
    expect(inApp.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.status).toBe(NotificationOutboxStatus.SENT);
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
    empty.$transaction = vi.fn(async (callback: any) => callback(empty));
    getTenantPrismaMock.mockReturnValue(empty);
    await expect(drainNotificationOutbox('company-1', { batchSize: 1, maxBatches: 1 })).resolves.toEqual({ claimed: 0, sent: 0, retried: 0, dead: 0 });
    await expect(replayNotificationOutbox(empty, 'company-1', 'outbox-1')).resolves.toBe(true);
    empty.notificationOutbox.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(replayNotificationOutbox(empty, 'company-1', 'outbox-1')).resolves.toBe(false);
  });

  it('dispatches account-security invitations without procurement preferences or snapshots', async () => {
    const preference = { findFirst: vi.fn() };
    const tenant = db({
      notificationPreference: preference,
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId: 'company-1', email: 'current@example.test', name: 'Current Name',
        status: 'PENDING', isActive: true, deletedAt: null, emailVerified: false,
        emailVerificationToken: 'current-signed-token',
        emailVerificationExpires: new Date(Date.now() + 60_000),
        emailVerificationInvitationId: 'invitation-1',
      }) },
    });
    const result = await processNotificationOutboxRow(tenant, row({
      facilityId: null,
      eventType: 'TENANT_ACCESS_INVITATION',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/verify-email',
      invitationId: 'invitation-1',
      invitationExpiresAt: new Date(Date.now() + 60_000),
      deliveryStatus: 'QUEUED',
      recipientEmailSnapshot: null,
    }));
    expect(result).toBe('sent');
    expect(preference.findFirst).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({ to: 'current@example.test' }), { maxAttempts: 1 });
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0]).toMatchObject({
      where: { id: 'outbox-1', companyId: 'company-1', status: 'PROCESSING', lockToken: 'lock-1' },
      data: { status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED' },
    });
  });

  it('does not report invitation acceptance after losing the finalization lease', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tenant = db({
      notificationOutbox: { updateMany },
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId: 'company-1', email: 'current@example.test', name: 'Current Name',
        status: 'PENDING', isActive: true, deletedAt: null, emailVerified: false,
        emailVerificationToken: 'current-signed-token',
        emailVerificationExpires: new Date(Date.now() + 60_000),
        emailVerificationInvitationId: 'invitation-1',
      }) },
    });
    await expect(processNotificationOutboxRow(tenant, row({
      facilityId: null,
      eventType: 'TENANT_ACCESS_INVITATION', channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/verify-email', invitationId: 'invitation-1',
      invitationExpiresAt: new Date(Date.now() + 60_000), deliveryStatus: 'QUEUED',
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
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: { notIn: ['CONFIRMED', 'EXPIRED'] },
    });
  });
});
