import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NotificationDeliveryStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
} from '@prisma/client';

const { sendMailMock } = vi.hoisted(() => ({
  sendMailMock: vi.fn().mockResolvedValue({
    state: 'accepted',
    acceptedRecipientCount: 1,
    rejectedRecipientCount: 0,
    attemptCount: 1,
    messageId: 'provider-message-1',
  }),
}));

vi.mock('../config', () => ({
  config: {
    jwtSecret: 'security-event-test-secret-that-is-at-least-32-bytes',
    appUrl: 'https://app.example.test',
  },
}));
vi.mock('../config/email', () => ({
  sendMail: sendMailMock,
  buildEmailTransportMessageId: (value?: string) => value ? `<${value}@example.test>` : undefined,
}));

import {
  buildSecurityActionToken,
  confirmSecurityEventInTransaction,
  digestSecurityActionToken,
  expireSecurityEventIntentsInTransaction,
  prepareSecurityAction,
  processSecurityEventOutboxRow,
  queueDeviceDeletionConfirmationSecurityEvent,
  queueEmailChangeSecurityEvents,
  queueNewDeviceLoginSecurityEvent,
  queuePasswordChangedSecurityEvent,
  queuePasswordResetSecurityEvent,
  SECURITY_DEVICE_DELETION_CONFIRMATION,
  SECURITY_EMAIL_CHANGE_NEW,
  SECURITY_EMAIL_CHANGE_OLD,
  SECURITY_NEW_DEVICE_LOGIN,
  SECURITY_PASSWORD_RESET,
  SECURITY_PASSWORD_CHANGED,
  verifySecurityActionToken,
} from './securityEventOutboxService';
import type { SecurityOutboxMutationDb } from './securityEventOutboxService';

type SecurityOutboxCreateArgs = Parameters<SecurityOutboxMutationDb['notificationOutbox']['create']>[0];

function createdOutboxRows(tx: ReturnType<typeof db>) {
  const calls = tx.notificationOutbox.create.mock.calls as Array<[SecurityOutboxCreateArgs]>;
  return calls.map(([input]) => input.data);
}

const NOW = new Date('2026-07-19T10:00:00.000Z');
const EXPIRES = new Date('2026-07-19T11:00:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'outbox-1',
    domainEventId: 'outbox-1',
    companyId: 'company-1',
    eventType: SECURITY_PASSWORD_RESET,
    recipientId: 'user-1',
    recipientEmailSnapshot: null,
    channel: NotificationOutboxChannel.EMAIL,
    payload: null,
    status: NotificationOutboxStatus.PROCESSING,
    attemptCount: 1,
    availableAt: NOW,
    lockToken: 'lock-1',
    invitationId: 'intent-1',
    invitationExpiresAt: EXPIRES,
    deliveryStatus: NotificationDeliveryStatus.QUEUED,
    ...overrides,
  } as any;
}

function db(overrides: Record<string, any> = {}) {
  return {
    notificationOutbox: {
      create: vi.fn().mockResolvedValue({ id: 'outbox-1' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    user: { findFirst: vi.fn() },
    deviceSession: { findFirst: vi.fn() },
    ...overrides,
  } as any;
}

function activeRecipient(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    companyId: 'company-1',
    email: 'live@example.test',
    name: 'Owner',
    isActive: true,
    deletedAt: null,
    emailDeliveryComplaintAt: null,
    ...overrides,
  };
}

function passwordResetState() {
  const token = buildSecurityActionToken({
    purpose: 'password-reset',
    companyId: 'company-1',
    userId: 'user-1',
    subjectId: 'user-1',
    intentId: 'intent-1',
    expiresAt: EXPIRES,
  });
  return { passwordResetToken: digestSecurityActionToken(token), passwordResetExpires: EXPIRES };
}

describe('security action routing tokens', () => {
  it('is deterministic, purpose-bound, digest-only, and rejects forged or late tokens', () => {
    const token = buildSecurityActionToken({
      purpose: 'password-reset',
      companyId: 'company-1',
      userId: 'user-1',
      subjectId: 'user-1',
      intentId: 'intent-1',
      expiresAt: EXPIRES,
    });
    expect(buildSecurityActionToken({
      purpose: 'password-reset', companyId: 'company-1', userId: 'user-1',
      subjectId: 'user-1', intentId: 'intent-1', expiresAt: EXPIRES,
    })).toBe(token);
    expect(digestSecurityActionToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySecurityActionToken(token, 'password-reset', NOW)).toMatchObject({
      companyId: 'company-1', userId: 'user-1', intentId: 'intent-1',
    });
    expect(verifySecurityActionToken(token, 'device-deletion', NOW)).toBeNull();
    expect(verifySecurityActionToken(`${token.slice(0, -1)}x`, 'password-reset', NOW)).toBeNull();
    expect(verifySecurityActionToken(token, 'password-reset', EXPIRES)).toBeNull();
  });
});

describe('typed security event producers', () => {
  it('accepts a mutation-only outbox transaction fake', async () => {
    const mutationDb = {
      notificationOutbox: {
        create: vi.fn().mockResolvedValue({ id: 'outbox-1' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    } satisfies SecurityOutboxMutationDb;

    await queuePasswordResetSecurityEvent(mutationDb, {
      companyId: 'company-1',
      recipientId: 'user-1',
      intentId: 'intent-1',
      expiresAt: EXPIRES,
      now: NOW,
    });

    expect(mutationDb.notificationOutbox.create).toHaveBeenCalledOnce();
    expect(mutationDb.notificationOutbox.updateMany).not.toHaveBeenCalled();
  });

  it('persists no recipient snapshot, bearer token, or bearer URL', async () => {
    const tx = db();
    const prepared = prepareSecurityAction({
      purpose: 'password-reset', companyId: 'company-1', userId: 'user-1',
      subjectId: 'user-1', now: NOW, intentId: 'intent-1', expiresAt: EXPIRES,
    });
    await queuePasswordResetSecurityEvent(tx, {
      companyId: 'company-1', recipientId: 'user-1', intentId: prepared.intentId,
      expiresAt: prepared.expiresAt, now: NOW,
    });
    const persisted = tx.notificationOutbox.create.mock.calls[0][0].data;
    const serialized = JSON.stringify(persisted);
    const token = buildSecurityActionToken({
      purpose: 'password-reset', companyId: 'company-1', userId: 'user-1',
      subjectId: 'user-1', intentId: 'intent-1', expiresAt: EXPIRES,
    });
    expect(persisted).toMatchObject({
      eventType: SECURITY_PASSWORD_RESET,
      recipientEmailSnapshot: null,
      actionUrl: '/',
      payload: expect.anything(),
      invitationId: 'intent-1',
    });
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain('reset-password?token=');
    expect(serialized).not.toContain('example.test');
  });

  it('stores a bounded immutable new-device snapshot and no bearer material', async () => {
    const tx = db();
    await queueNewDeviceLoginSecurityEvent(tx, {
      companyId: 'company-1', recipientId: 'user-1', deviceSessionId: 'session-1',
      browser: 'B'.repeat(200), os: 'Test OS', deviceType: 'desktop',
      ipAddress: '203.0.113.10', occurredAt: NOW, now: NOW,
    });
    const persisted = tx.notificationOutbox.create.mock.calls[0][0].data;
    expect(persisted.payload).toEqual({
      sessionId: 'session-1',
      browser: 'B'.repeat(128),
      os: 'Test OS',
      deviceType: 'desktop',
      ipAddress: '203.0.113.10',
      occurredAt: NOW.toISOString(),
    });
    expect(JSON.stringify(persisted)).not.toContain('?token=');
  });

  it('uses separate deterministic identities for two device deletion sessions', async () => {
    const tx = db();
    await queueDeviceDeletionConfirmationSecurityEvent(tx, {
      companyId: 'company-1', recipientId: 'user-1', deviceSessionId: 'session-a',
      intentId: 'intent-a', expiresAt: EXPIRES, now: NOW,
    });
    await queueDeviceDeletionConfirmationSecurityEvent(tx, {
      companyId: 'company-1', recipientId: 'user-1', deviceSessionId: 'session-b',
      intentId: 'intent-b', expiresAt: EXPIRES, now: NOW,
    });
    const [first, second] = createdOutboxRows(tx);
    expect(first.domainEventId).not.toBe(second.domainEventId);
    expect(first.payload).toEqual({ sessionId: 'session-a' });
    expect(second.payload).toEqual({ sessionId: 'session-b' });
  });

  it('queues password-change and email-change notices without persisting bearer material', async () => {
    const tx = db();
    await queuePasswordChangedSecurityEvent(tx, { companyId: 'company-1', recipientId: 'user-1', now: NOW });
    await queueEmailChangeSecurityEvents(tx, {
      companyId: 'company-1', recipientId: 'user-1', oldEmail: 'old@example.test',
      newEmail: 'new@example.test', intentId: 'email-intent-1', expiresAt: EXPIRES, now: NOW,
    });
    const rows = createdOutboxRows(tx);
    expect(rows.map((entry) => entry.eventType)).toEqual([
      SECURITY_PASSWORD_CHANGED, SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD,
    ]);
    expect(rows[1]).toMatchObject({ recipientEmailSnapshot: null, invitationId: 'email-intent-1' });
    expect(rows[2]).toMatchObject({ recipientEmailSnapshot: 'old@example.test', payload: { newEmail: 'new@example.test' } });
    expect(JSON.stringify(rows)).not.toContain('?token=');
  });
});

describe('security outbox consumer', () => {
  beforeEach(() => {
    sendMailMock.mockReset().mockResolvedValue({
      state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0,
      attemptCount: 1, messageId: 'provider-message-1',
    });
  });

  it('loads the live locked recipient and validates the current reset digest before SMTP', async () => {
    const token = buildSecurityActionToken({
      purpose: 'password-reset', companyId: 'company-1', userId: 'user-1',
      subjectId: 'user-1', intentId: 'intent-1', expiresAt: EXPIRES,
    });
    const tenant = db({
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce({
          id: 'user-1', companyId: 'company-1', email: 'live@example.test', name: '<Owner>',
          isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
        })
        .mockResolvedValueOnce({
          passwordResetToken: digestSecurityActionToken(token), passwordResetExpires: EXPIRES,
        }) },
    });
    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('sent');
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'live@example.test',
      html: expect.stringContaining('reset-password?token='),
    }), { maxAttempts: 1 });
    expect(sendMailMock.mock.calls[0][0].html).toContain('&lt;Owner&gt;');
  });

  it('fails closed on a complaint race before SMTP', async () => {
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId: 'company-1', email: 'live@example.test', name: 'Owner',
        isActive: true, deletedAt: null, emailDeliveryComplaintAt: NOW,
      }) },
    });
    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('dead');
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      lastError: 'EMAIL_COMPLAINT_SUPPRESSED',
    });
  });

  it('does not send when the reset state was superseded after queueing', async () => {
    const tenant = db({
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce({
          id: 'user-1', companyId: 'company-1', email: 'live@example.test', name: 'Owner',
          isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
        })
        .mockResolvedValueOnce({ passwordResetToken: 'different-digest', passwordResetExpires: EXPIRES }) },
    });
    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('dead');
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('delivers the immutable new-device snapshot even after the session is revoked', async () => {
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue({
        id: 'user-1', companyId: 'company-1', email: 'live@example.test', name: 'Owner',
        isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
      }) },
      deviceSession: undefined,
    });
    const alert = row({
      eventType: SECURITY_NEW_DEVICE_LOGIN,
      invitationId: 'session-1',
      invitationExpiresAt: new Date('2026-07-20T10:00:00.000Z'),
      payload: {
        sessionId: 'session-1', browser: 'Chrome', os: 'macOS', deviceType: 'desktop',
        ipAddress: '203.0.113.10', occurredAt: NOW.toISOString(),
      },
    });
    await expect(processSecurityEventOutboxRow(tenant, alert, NOW, () => NOW)).resolves.toBe('sent');
    expect(sendMailMock.mock.calls[0][0].html).toContain('203.0.113.10');
  });

  it('quarantines an ambiguous SMTP result and never returns it to ordinary retry', async () => {
    sendMailMock.mockRejectedValue(new Error('connection ended after DATA'));
    const token = buildSecurityActionToken({
      purpose: 'password-reset', companyId: 'company-1', userId: 'user-1',
      subjectId: 'user-1', intentId: 'intent-1', expiresAt: EXPIRES,
    });
    const tenant = db({
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce({
          id: 'user-1', companyId: 'company-1', email: 'live@example.test', name: 'Owner',
          isActive: true, deletedAt: null, emailDeliveryComplaintAt: null,
        })
        .mockResolvedValueOnce({ passwordResetToken: digestSecurityActionToken(token), passwordResetExpires: EXPIRES }) },
    });
    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('unknown');
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.QUARANTINED,
      deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
    });
  });

  it('dead-letters structurally invalid and expired rows before arming or SMTP', async () => {
    const invalidDb = db();
    await expect(processSecurityEventOutboxRow(
      invalidDb,
      row({ recipientEmailSnapshot: 'stale@example.test' }),
      NOW,
      () => NOW,
    )).resolves.toBe('dead');
    expect(invalidDb.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
    expect(invalidDb.notificationOutbox.updateMany.mock.calls[0][0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: NotificationDeliveryStatus.DROPPED,
      lastError: 'SECURITY_OUTBOX_ROW_INVALID',
    });

    const expiredDb = db();
    await expect(processSecurityEventOutboxRow(
      expiredDb,
      row({ invitationExpiresAt: NOW }),
      NOW,
      () => NOW,
    )).resolves.toBe('dead');
    expect(expiredDb.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
    expect(expiredDb.notificationOutbox.updateMany.mock.calls[0][0].data).toMatchObject({
      deliveryStatus: NotificationDeliveryStatus.EXPIRED,
      lastError: 'SECURITY_ACTION_EXPIRED',
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('returns retry without reading recipient state when optimistic arming loses the race', async () => {
    const tenant = db({
      notificationOutbox: {
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      user: { findFirst: vi.fn() },
    });

    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('retry');

    expect(tenant.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
    expect(tenant.user.findFirst).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('dead-letters a missing live recipient after arming without sending', async () => {
    const tenant = db({ user: { findFirst: vi.fn().mockResolvedValue(null) } });

    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('dead');

    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: NotificationDeliveryStatus.DROPPED,
      lastError: 'SECURITY_RECIPIENT_UNAVAILABLE',
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('dead-letters a deactivated recipient for an action event', async () => {
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue(activeRecipient({ isActive: false })) },
    });

    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('dead');

    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      deliveryStatus: NotificationDeliveryStatus.DROPPED,
      lastError: 'SECURITY_RECIPIENT_UNAVAILABLE',
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('dead-letters an invalid opaque session payload before delivery', async () => {
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue(activeRecipient()) },
    });

    await expect(processSecurityEventOutboxRow(tenant, row({
      eventType: SECURITY_NEW_DEVICE_LOGIN,
      invitationId: 'bad session id',
      payload: {
        sessionId: 'bad session id',
        deviceType: 'desktop',
        ipAddress: '203.0.113.10',
        occurredAt: NOW.toISOString(),
      },
    }), NOW, () => NOW)).resolves.toBe('dead');

    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      deliveryStatus: NotificationDeliveryStatus.EXPIRED,
      lastError: 'SECURITY_ACTION_SUPERSEDED_OR_INVALID',
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('locks recipient then outbox in order and sends a live device-deletion confirmation', async () => {
    const token = buildSecurityActionToken({
      purpose: 'device-deletion',
      companyId: 'company-1',
      userId: 'user-1',
      subjectId: 'session-1',
      intentId: 'intent-1',
      expiresAt: EXPIRES,
    });
    const tenant = db({
      user: { findFirst: vi.fn().mockResolvedValue(activeRecipient()) },
      deviceSession: { findFirst: vi.fn().mockResolvedValue({
        id: 'session-1',
        browser: 'Firefox',
        os: 'Linux',
        deviceType: 'desktop',
        ipAddress: '203.0.113.20',
        createdAt: NOW,
        deleteConfirmToken: digestSecurityActionToken(token),
        deleteConfirmExpires: EXPIRES,
      }) },
      $executeRawUnsafe: vi.fn().mockResolvedValue(undefined),
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: 'user-1' }])
        .mockResolvedValueOnce([{ id: 'outbox-1' }]),
    });
    tenant.$transaction = vi.fn(async (run: (tx: any) => Promise<unknown>) => run(tenant));

    await expect(processSecurityEventOutboxRow(tenant, row({
      eventType: SECURITY_DEVICE_DELETION_CONFIRMATION,
      payload: { sessionId: 'session-1' },
    }), NOW, () => NOW)).resolves.toBe('sent');

    expect(tenant.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 5_000,
      timeout: 130_000,
    });
    expect(tenant.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL lock_timeout = '5000ms'");
    expect(tenant.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tenant.deviceSession.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'session-1', userId: 'user-1', companyId: 'company-1', isActive: true },
    }));
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'live@example.test',
      html: expect.stringContaining('devices/confirm-delete?token='),
    }), { maxAttempts: 1 });
  });

  it('dead-letters when the recipient lock lookup finds no tenant-scoped user', async () => {
    const tenant = db({
      user: { findFirst: vi.fn() },
      $executeRawUnsafe: vi.fn().mockResolvedValue(undefined),
      $queryRaw: vi.fn().mockResolvedValue([]),
    });
    tenant.$transaction = vi.fn(async (run: (tx: any) => Promise<unknown>) => run(tenant));

    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('dead');

    expect(tenant.user.findFirst).not.toHaveBeenCalled();
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      lastError: 'SECURITY_RECIPIENT_UNAVAILABLE',
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('defers with bounded backoff when the recipient lock times out', async () => {
    const tenant = db({ $transaction: vi.fn().mockRejectedValue({ code: 'P2010', meta: { code: '55P03' } }) });

    await expect(processSecurityEventOutboxRow(tenant, row({ attemptCount: 2 }), NOW, () => NOW))
      .resolves.toBe('retry');

    expect(tenant.notificationOutbox.updateMany).toHaveBeenCalledTimes(2);
    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      availableAt: new Date('2026-07-19T10:00:30.000Z'),
      lastError: 'SECURITY_RECIPIENT_LOCK_UNAVAILABLE',
    });
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('retries a known retryable SMTP failure and persists the next attempt time', async () => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('temporary SMTP rejection'), {
      name: 'EmailSubmissionError',
      code: 'EMAIL_SUBMISSION_EXHAUSTED',
      retryable: true,
      state: 'rejected',
    }));
    const tenant = db({
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce(activeRecipient())
        .mockResolvedValueOnce(passwordResetState()) },
    });

    await expect(processSecurityEventOutboxRow(tenant, row({ attemptCount: 2 }), NOW, () => NOW))
      .resolves.toBe('retry');

    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      availableAt: new Date('2026-07-19T10:00:30.000Z'),
      processedAt: null,
      lastError: 'EMAIL_SUBMISSION_EXHAUSTED',
    });
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });

  it('dead-letters a known permanent SMTP failure and does not schedule another attempt', async () => {
    sendMailMock.mockRejectedValue(Object.assign(new Error('recipient rejected'), {
      name: 'EmailSubmissionError',
      code: 'EMAIL_SUBMISSION_REJECTED',
      retryable: false,
      state: 'rejected',
    }));
    const tenant = db({
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce(activeRecipient())
        .mockResolvedValueOnce(passwordResetState()) },
    });

    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('dead');

    expect(tenant.notificationOutbox.updateMany.mock.calls.at(-1)?.[0].data).toMatchObject({
      status: NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: NotificationDeliveryStatus.DROPPED,
      availableAt: NOW,
      processedAt: NOW,
      lastError: 'EMAIL_SUBMISSION_REJECTED',
    });
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });

  it('returns unknown when SMTP succeeds after ownership is lost during finalization', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tenant = db({
      notificationOutbox: { create: vi.fn(), updateMany },
      user: { findFirst: vi.fn()
        .mockResolvedValueOnce(activeRecipient())
        .mockResolvedValueOnce(passwordResetState()) },
    });

    await expect(processSecurityEventOutboxRow(tenant, row(), NOW, () => NOW)).resolves.toBe('unknown');

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls.at(-1)?.[0]).toMatchObject({
      where: expect.objectContaining({
        id: 'outbox-1',
        companyId: 'company-1',
        deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      }),
      data: expect.objectContaining({
        status: NotificationOutboxStatus.SENT,
        deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
      }),
    });
  });
});

describe('security action confirmation', () => {
  it('does no persistence work when there are no intent event types to expire', async () => {
    const updateMany = vi.fn();

    await expireSecurityEventIntentsInTransaction({ notificationOutbox: { updateMany } }, {
      companyId: 'company-1',
      recipientId: 'user-1',
      eventTypes: [],
      reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
      now: NOW,
    });

    expect(updateMany).not.toHaveBeenCalled();
  });

  it('expires one event type without accidentally adding an invitation predicate', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });

    await expireSecurityEventIntentsInTransaction({ notificationOutbox: { updateMany } }, {
      companyId: 'company-1',
      recipientId: 'user-1',
      eventTypes: [SECURITY_PASSWORD_RESET],
      reason: 'SECURITY_ACTION_SUPERSEDED',
      now: NOW,
    });

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      companyId: 'company-1',
      recipientId: 'user-1',
      eventType: SECURITY_PASSWORD_RESET,
    });
    expect(updateMany.mock.calls[0][0].where).not.toHaveProperty('invitationId');
  });
  it('expires exact sibling intents without stealing a processing lease', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    await expireSecurityEventIntentsInTransaction({ notificationOutbox: { updateMany } }, {
      companyId: 'company-1',
      recipientId: 'user-1',
      eventTypes: [SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD],
      intentId: 'email-change-intent-1',
      reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
      now: NOW,
    });

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[0][0]).toMatchObject({
      where: {
        companyId: 'company-1',
        recipientId: 'user-1',
        eventType: { in: [SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD] },
        invitationId: 'email-change-intent-1',
        status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.QUARANTINED] },
      },
      data: {
        status: NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: NotificationDeliveryStatus.EXPIRED,
        lockToken: null,
      },
    });
    expect(updateMany.mock.calls[1][0]).toMatchObject({
      where: {
        companyId: 'company-1',
        recipientId: 'user-1',
        eventType: { in: [SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD] },
        invitationId: 'email-change-intent-1',
        status: NotificationOutboxStatus.PROCESSING,
      },
      data: { deliveryStatus: NotificationDeliveryStatus.EXPIRED },
    });
    expect(updateMany.mock.calls[1][0].data).not.toHaveProperty('status');
    expect(updateMany.mock.calls[1][0].data).not.toHaveProperty('lockToken');
    expect(updateMany.mock.calls[1][0].data).not.toHaveProperty('lockExpiresAt');
  });

  it('confirms exactly one matching row and preserves legacy no-row compatibility', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const tx = { notificationOutbox: { updateMany } };
    await expect(confirmSecurityEventInTransaction(tx, {
      companyId: 'company-1', recipientId: 'user-1', eventType: SECURITY_PASSWORD_RESET,
      intentId: 'intent-1', now: NOW,
    })).resolves.toBe(1);
    await expect(confirmSecurityEventInTransaction(tx, {
      companyId: 'company-1', recipientId: 'user-1', eventType: SECURITY_DEVICE_DELETION_CONFIRMATION,
      intentId: 'legacy-intent', now: NOW,
    })).resolves.toBe(0);
    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      companyId: 'company-1', recipientId: 'user-1', invitationId: 'intent-1',
    });
  });

  it('fails closed when corruption produces multiple matches', async () => {
    const tx = { notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) } };
    await expect(confirmSecurityEventInTransaction(tx, {
      companyId: 'company-1', recipientId: 'user-1', eventType: SECURITY_PASSWORD_RESET,
      intentId: 'intent-1', now: NOW,
    })).rejects.toThrow('SECURITY_EVENT_CONFIRMATION_AMBIGUOUS');
  });
});
