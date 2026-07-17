import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationOutboxChannel, NotificationOutboxStatus } from '@prisma/client';

const { sendMailMock, sendPasswordResetEmailMock, sseMock, companyFindManyMock, getTenantPrismaMock, tokenDigest } = vi.hoisted(() => ({
  sendMailMock: vi.fn().mockResolvedValue(true),
  sendPasswordResetEmailMock: vi.fn().mockResolvedValue(true),
  sseMock: vi.fn(),
  companyFindManyMock: vi.fn().mockResolvedValue([]),
  getTenantPrismaMock: vi.fn(),
  tokenDigest: (token: string) =>
    token.charCodeAt(0).toString(16).padStart(2, '0').repeat(32),
}));

vi.mock('../config/email', () => ({ sendMail: sendMailMock }));
vi.mock('./emailService', () => ({
  sendPasswordResetEmail: sendPasswordResetEmailMock,
  passwordResetTokenDigest: tokenDigest,
}));
vi.mock('../routes/notificationStream', () => ({ sendSSEToUser: sseMock }));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../config/database', () => ({ prisma: { company: { findMany: companyFindManyMock } } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: getTenantPrismaMock }));

import {
  processNotificationOutboxRow,
  claimNotificationOutboxRows,
  drainNotificationOutbox,
  replayNotificationOutbox,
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
    notificationPreference: { findFirst: vi.fn().mockResolvedValue(null) },
    notification: { upsert: vi.fn().mockResolvedValue({ id: 'notification-1', createdAt: new Date() }) },
    notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), findMany: vi.fn() },
    user: { findFirst: vi.fn().mockResolvedValue({ id: 'user-1' }) },
    ...overrides,
  } as any;
}

describe('notification outbox processor', () => {
  beforeEach(() => {
    sendMailMock.mockReset().mockResolvedValue(true);
    sendPasswordResetEmailMock.mockReset().mockResolvedValue(true);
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

  it('delivers a current password-reset credential from the durable outbox', async () => {
    const token = 'a'.repeat(64);
    const expiresAt = new Date(Date.now() + 60_000);
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({ email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt }) },
    });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(result).toBe('sent');
    expect(tenant.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'user-1',
        companyId: 'company-1',
      }),
      select: {
        email: true,
        isActive: true,
        passwordResetToken: true,
        passwordResetExpires: true,
        updatedAt: true,
      },
    }));
    expect(sendPasswordResetEmailMock).toHaveBeenCalledWith(
      'requester@example.test',
      token,
      'Requester',
    );
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.status)
      .toBe(NotificationOutboxStatus.SENT);
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.payload).toEqual({});
  });

  it('dead-letters a superseded password-reset generation without sending it', async () => {
    const token = 'b'.repeat(64);
    const tenant = db({ user: { findFirst: vi.fn().mockResolvedValue(null) } });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: new Date(Date.now() + 60_000).toISOString() },
    }));

    expect(result).toBe('dead');
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.lastError)
      .toBe('PASSWORD_RESET_CREDENTIAL_SUPERSEDED');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.payload).toEqual({});
  });

  it('dead-letters a reset when the current account email no longer matches the recipient snapshot', async () => {
    const token = '7'.repeat(64);
    const expiresAt = new Date(Date.now() + 60_000);
    const updatedAt = new Date('2026-07-17T00:00:00.000Z');
    const tenant = db({
      user: {
        findFirst: vi.fn().mockResolvedValue({
          email: 'new@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt, updatedAt,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(result).toBe('dead');
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled();
    expect(tenant.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'user-1', companyId: 'company-1', email: 'new@example.test', isActive: true,
        passwordResetToken: token, passwordResetExpires: expiresAt, updatedAt,
      },
      data: { passwordResetToken: null, passwordResetExpires: null, updatedAt },
    });
  });

  it('CAS-clears the matching reset generation when the account is inactive', async () => {
    const token = '6'.repeat(64);
    const expiresAt = new Date(Date.now() + 60_000);
    const updatedAt = new Date('2026-07-17T00:00:00.000Z');
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tenant = db({
      user: {
        findFirst: vi.fn().mockResolvedValue({
          email: 'requester@example.test', isActive: false, passwordResetToken: token, passwordResetExpires: expiresAt, updatedAt,
        }),
        updateMany,
      },
    });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET', channel: NotificationOutboxChannel.EMAIL, actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(result).toBe('dead');
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', companyId: 'company-1', email: 'requester@example.test', isActive: false, passwordResetToken: token, passwordResetExpires: expiresAt, updatedAt },
      data: { passwordResetToken: null, passwordResetExpires: null, updatedAt },
    });
  });

  it('CAS-clears the matching reset generation after it expires', async () => {
    const token = '5'.repeat(64);
    const expiresAt = new Date(Date.now() - 1_000);
    const updatedAt = new Date('2026-07-17T00:00:00.000Z');
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tenant = db({
      user: {
        findFirst: vi.fn().mockResolvedValue({
          email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt, updatedAt,
        }),
        updateMany,
      },
    });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET', channel: NotificationOutboxChannel.EMAIL, actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(result).toBe('dead');
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', companyId: 'company-1', email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt, updatedAt },
      data: { passwordResetToken: null, passwordResetExpires: null, updatedAt },
    });
  });

  it('preserves the reset credential when an inactive-account decision loses a reactivation race', async () => {
    const token = '2'.repeat(64);
    const expiresAt = new Date(Date.now() + 60_000);
    let storedToken: string | null = token;
    const liveState = { email: 'requester@example.test', isActive: true };
    const updateMany = vi.fn(async ({ where }: any) => {
      const matchesDecisionState = where.email === liveState.email && where.isActive === liveState.isActive;
      if (matchesDecisionState) storedToken = null;
      return { count: matchesDecisionState ? 1 : 0 };
    });
    const tenant = db({
      user: {
        findFirst: vi.fn().mockResolvedValue({
          email: 'requester@example.test', isActive: false, passwordResetToken: token, passwordResetExpires: expiresAt,
        }),
        updateMany,
      },
    });

    await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET', channel: NotificationOutboxChannel.EMAIL, actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      email: 'requester@example.test', isActive: false,
    });
    expect(storedToken).toBe(token);
  });

  it('preserves a newer reset generation when an older outbox row is superseded', async () => {
    const oldToken = '3'.repeat(64);
    const newToken = '4'.repeat(64);
    const oldExpiresAt = new Date(Date.now() + 60_000);
    const newExpiresAt = new Date(Date.now() + 120_000);
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tenant = db({
      user: {
        findFirst: vi.fn().mockResolvedValue({
          email: 'requester@example.test', isActive: true, passwordResetToken: newToken, passwordResetExpires: newExpiresAt,
        }),
        updateMany,
      },
    });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET', channel: NotificationOutboxChannel.EMAIL, actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(oldToken), resetExpiresAt: oldExpiresAt.toISOString() },
    }));

    expect(result).toBe('dead');
    expect(sendPasswordResetEmailMock).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('awaits the bounded transport and never revokes a token before a late success', async () => {
    const token = 'c'.repeat(64);
    let finishDelivery!: (value: boolean) => void;
    sendPasswordResetEmailMock.mockReturnValueOnce(new Promise((resolve) => {
      finishDelivery = resolve;
    }));
    const expiresAt = new Date(Date.now() + 60_000);
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({ email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt }) },
    });
    const processing = processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));
    await vi.waitFor(() => expect(sendPasswordResetEmailMock).toHaveBeenCalledOnce());

    expect(tenant.notificationOutbox.updateMany.mock.calls.some(
      (call: any[]) => call[0]?.data?.status === NotificationOutboxStatus.SENT
    )).toBe(false);
    expect(tenant.user.updateMany).toBeUndefined();

    finishDelivery(true);
    await expect(processing).resolves.toBe('sent');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data.status)
      .toBe(NotificationOutboxStatus.SENT);
  });

  it('retries password-reset provider failure without logging or clearing the credential', async () => {
    const token = 'd'.repeat(64);
    sendPasswordResetEmailMock.mockResolvedValueOnce(false);
    const expiresAt = new Date(Date.now() + 60_000);
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({ email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt }) },
    });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(result).toBe('retry');
    expect(tenant.user.updateMany).toBeUndefined();
    const persistedFailure = JSON.stringify(tenant.notificationOutbox.updateMany.mock.calls);
    expect(persistedFailure).toContain('PASSWORD_RESET_EMAIL_PROVIDER_FAILED');
    expect(persistedFailure).not.toContain(token);
  });

  it('fails closed when the credential is superseded while SMTP is in flight', async () => {
    const token = 'e'.repeat(64);
    const replacement = 'f'.repeat(64);
    const expiresAt = new Date(Date.now() + 60_000);
    const replacementExpiresAt = new Date(Date.now() + 120_000);
    const findFirst = vi.fn()
      .mockResolvedValueOnce({ email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt })
      .mockResolvedValueOnce({ email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt })
      .mockResolvedValueOnce({ email: 'requester@example.test', isActive: true, passwordResetToken: replacement, passwordResetExpires: replacementExpiresAt });
    const tenant = db({ user: { findFirst } });

    const result = await processNotificationOutboxRow(tenant, row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    }));

    expect(result).toBe('dead');
    expect(sendPasswordResetEmailMock).toHaveBeenCalledWith('requester@example.test', token, 'Requester');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      lastError: 'PASSWORD_RESET_CREDENTIAL_SUPERSEDED_DURING_DELIVERY',
      payload: {},
    });
  });

  it('documents the honest at-least-once boundary after an SMTP-success crash', async () => {
    const token = '9'.repeat(64);
    const expiresAt = new Date(Date.now() + 60_000);
    let failSentCommit = true;
    const updateMany = vi.fn(async ({ data }: any) => {
      if (data.status === NotificationOutboxStatus.SENT && failSentCommit) {
        failSentCommit = false;
        throw new Error('simulated post-SMTP process crash');
      }
      return { count: 1 };
    });
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({ email: 'requester@example.test', isActive: true, passwordResetToken: token, passwordResetExpires: expiresAt }) },
      notificationOutbox: { updateMany, findMany: vi.fn() },
    });
    const resetRow = row({
      eventType: 'PASSWORD_RESET',
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/reset-password',
      payload: { resetTokenDigest: tokenDigest(token), resetExpiresAt: expiresAt.toISOString() },
    });

    await expect(processNotificationOutboxRow(tenant, resetRow)).resolves.toBe('retry');
    await expect(processNotificationOutboxRow(tenant, { ...resetRow, attemptCount: 2 })).resolves.toBe('sent');

    expect(sendPasswordResetEmailMock).toHaveBeenCalledTimes(2);
    expect(sendPasswordResetEmailMock).toHaveBeenNthCalledWith(1, 'requester@example.test', token, 'Requester');
    expect(sendPasswordResetEmailMock).toHaveBeenNthCalledWith(2, 'requester@example.test', token, 'Requester');
    expect((tenant as any).user.updateMany).toBeUndefined();
  });

  it('retries provider failure with bounded backoff and dead-letters at the limit', async () => {
    sendMailMock.mockResolvedValue(false);
    const tenant = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    const result = await processNotificationOutboxRow(tenant, row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: NOTIFICATION_OUTBOX_MAX_ATTEMPTS }));
    expect(result).toBe('dead');
    const update = tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0];
    expect(update.data.status).toBe(NotificationOutboxStatus.DEAD_LETTER);
    expect(update.data.lastError).toContain('NOTIFICATION_EMAIL_PROVIDER_FAILED');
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
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({ to: 'requester@example.test' }));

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

    sendMailMock.mockResolvedValue(false);
    const provider = db({ notificationPreference: { findFirst: vi.fn().mockResolvedValue({ enabled: true }) } });
    expect(await processNotificationOutboxRow(provider, row({ channel: NotificationOutboxChannel.EMAIL, attemptCount: 2 }))).toBe('retry');
    expect(provider.notificationOutbox.updateMany.mock.calls.some((call: any[]) => String(call[0]?.data?.lastError).includes('NOTIFICATION_EMAIL_PROVIDER_FAILED'))).toBe(true);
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
});
