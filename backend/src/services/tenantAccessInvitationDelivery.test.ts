import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const { sendMailMock, renderMock } = vi.hoisted(() => ({
  sendMailMock: vi.fn(),
  renderMock: vi.fn().mockReturnValue({ subject: 'Verify', html: '<p>verify</p>', text: 'verify' }),
}));

vi.mock('../config/email', () => ({ sendMail: sendMailMock }));
vi.mock('../templates/emailTemplates', () => ({ renderEmailTemplate: renderMock }));

import {
  INVITATION_RESEND_COOLDOWN_MS,
  buildInvitationToken,
  confirmInvitationInTransaction,
  getInvitationSummary,
  isAllowedInvitationDeliveryTransition,
  processInvitationOutboxRow,
  queueInvitationIntent,
  verifyInvitationRoutingToken,
} from './tenantAccessInvitationDelivery';

const NOW = new Date('2026-07-17T10:00:00.000Z');

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1', companyId: 'company-1', email: 'invitee@example.test', name: 'Invitee',
    status: 'PENDING', isActive: true, deletedAt: null, emailVerified: false,
    emailVerificationToken: null, emailVerificationExpires: null,
    emailVerificationInvitationId: null, emailVerificationResendAvailableAt: null,
    updatedAt: new Date('2026-07-17T09:00:00.000Z'),
    ...overrides,
  } as any;
}

function tx(overrides: Record<string, any> = {}) {
  return {
    user: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findFirst: vi.fn(),
    },
    notificationOutbox: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'outbox-1', ...data })),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    ...overrides,
  } as any;
}

function claimedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'outbox-1', companyId: 'company-1', facilityId: null,
    domainEventId: 'delivery-1', eventType: 'TENANT_ACCESS_INVITATION', recipientId: 'user-1',
    recipientNameSnapshot: 'template:tenant-access-invitation', recipientEmailSnapshot: null,
    channel: 'EMAIL', actionUrl: '/verify-email', title: 'TENANT_ACCESS_INVITATION',
    message: 'TENANT_ACCESS_INVITATION', payload: null, status: 'PROCESSING', attemptCount: 1,
    availableAt: NOW, lockExpiresAt: new Date(NOW.getTime() + 60_000), lockToken: 'lock-1',
    invitationId: 'invitation-1', invitationExpiresAt: new Date(NOW.getTime() + 60_000),
    deliveryStatus: 'QUEUED', deliveryStatusAt: NOW,
    ...overrides,
  } as any;
}

describe('tenant access invitation lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendMailMock.mockResolvedValue({
      state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0,
      attemptCount: 1, messageId: 'provider-1',
    });
  });

  it('issues a purpose-bound routing token and rejects altered purpose', () => {
    const token = buildInvitationToken({
      companyId: 'company-1', userId: 'user-1', invitationId: 'invitation-1', expiresAt: new Date(NOW.getTime() + 60_000),
    });
    expect(verifyInvitationRoutingToken(token, NOW)).toEqual({
      companyId: 'company-1', userId: 'user-1', invitationId: 'invitation-1', purpose: 'tenant-access-invitation',
    });
    expect(verifyInvitationRoutingToken(`${token}x`, NOW)).toBeNull();
  });

  it('persists lifecycle user state and non-secret outbox intent together', async () => {
    const db = tx();
    const result = await queueInvitationIntent(db, {
      companyId: 'company-1', user: user(), now: NOW, mutation: { status: 'PENDING' }, enforceCooldown: false,
    });

    expect(db.user.updateMany).toHaveBeenCalledTimes(1);
    expect(db.notificationOutbox.create).toHaveBeenCalledTimes(1);
    const data = db.notificationOutbox.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      companyId: 'company-1', recipientId: 'user-1', eventType: 'TENANT_ACCESS_INVITATION',
      channel: 'EMAIL', payload: Prisma.DbNull, actionUrl: '/verify-email', deliveryStatus: 'QUEUED',
    });
    const persistedToken = db.user.updateMany.mock.calls[0][0].data.emailVerificationToken;
    expect(JSON.stringify(data)).not.toContain(persistedToken);
    expect(JSON.stringify(data)).not.toContain('?token=');
    expect(result.resendAvailableAt.getTime()).toBe(NOW.getTime() + INVITATION_RESEND_COOLDOWN_MS);
  });

  it.each([
    [{ emailVerified: true }, 'verified'],
    [{ status: 'APPROVED' }, 'approved'],
    [{ isActive: false }, 'inactive'],
    [{ deletedAt: NOW }, 'deleted'],
  ])('rejects an ineligible %s invitation target before any write', async (overrides, _label) => {
    const db = tx();
    await expect(queueInvitationIntent(db, {
      companyId: 'company-1', user: user(overrides), now: NOW, mutation: {}, enforceCooldown: false,
    })).rejects.toMatchObject({ code: 'INVITATION_TARGET_INELIGIBLE' });
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(db.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it('propagates outbox failure so the enclosing transaction can roll back and never transports', async () => {
    const db = tx({
      user: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockRejectedValue(new Error('write failed')) },
    });
    await expect(queueInvitationIntent(db, {
      companyId: 'company-1', user: user(), now: NOW, mutation: {}, enforceCooldown: false,
    })).rejects.toThrow('write failed');
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('reuses a valid token, including a legacy token with no lifecycle id', async () => {
    const valid = user({
      emailVerificationToken: 'legacy-valid-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
    });
    const db = tx();
    const result = await queueInvitationIntent(db, {
      companyId: 'company-1', user: valid, now: NOW, mutation: {}, enforceCooldown: false,
    });
    expect(db.user.updateMany.mock.calls[0][0].data.emailVerificationToken).toBe('legacy-valid-token');
    expect(result.tokenReused).toBe(true);
    expect(result.invitationId).toEqual(expect.any(String));
  });

  it('rotates token and lifecycle only after expiry', async () => {
    const expired = user({
      emailVerificationToken: 'expired-token',
      emailVerificationExpires: new Date(NOW.getTime() - 1),
      emailVerificationInvitationId: 'old-invitation',
    });
    const db = tx();
    const result = await queueInvitationIntent(db, {
      companyId: 'company-1', user: expired, now: NOW, mutation: {}, enforceCooldown: false,
    });
    expect(db.user.updateMany.mock.calls[0][0].data.emailVerificationToken).not.toBe('expired-token');
    expect(result.invitationId).not.toBe('old-invitation');
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ invitationId: 'old-invitation' }),
      data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
    }));
  });

  it('enforces cooldown and active-intent duplicate suppression with safe retryAt only', async () => {
    const cooling = user({ emailVerificationResendAvailableAt: new Date(NOW.getTime() + 30_000) });
    await expect(queueInvitationIntent(tx(), {
      companyId: 'company-1', user: cooling, now: NOW, mutation: {}, enforceCooldown: true,
    })).rejects.toMatchObject({ statusCode: 409, code: 'INVITATION_RESEND_COOLDOWN', details: { retryAt: '2026-07-17T10:00:30.000Z' } });

    const activeDb = tx({ notificationOutbox: {
      findFirst: vi.fn().mockImplementation(async ({ where }) => (
        where.deliveryStatus === 'COMPLAINED'
          ? null
          : { status: 'PROCESSING', availableAt: NOW, lockExpiresAt: new Date(NOW.getTime() + 45_000) }
      )),
      create: vi.fn(), updateMany: vi.fn(),
    } });
    await expect(queueInvitationIntent(activeDb, {
      companyId: 'company-1', user: user({ emailVerificationInvitationId: 'invitation-1' }), now: NOW,
      mutation: {}, enforceCooldown: true,
    })).rejects.toMatchObject({ code: 'INVITATION_ALREADY_QUEUED' });
    expect(activeDb.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it.each(['CREATE', 'APPROVE', 'RESTORE', 'RESEND'] as const)(
    'fails closed for the current complained invitation regardless of %s caller intent',
    async (reason) => {
      const complainedDb = tx({
        notificationOutbox: {
          findFirst: vi.fn().mockResolvedValue({ id: 'outbox-complained' }),
          create: vi.fn(),
          updateMany: vi.fn(),
        },
      });

      await expect(queueInvitationIntent(complainedDb, {
        companyId: 'company-1',
        user: user({ emailVerificationInvitationId: 'invitation-complained' }),
        now: NOW,
        mutation: {},
        enforceCooldown: false,
        reason,
      })).rejects.toMatchObject({ code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' });

      expect(complainedDb.notificationOutbox.findFirst).toHaveBeenCalledWith({
        where: {
          companyId: 'company-1',
          recipientId: 'user-1',
          eventType: 'TENANT_ACCESS_INVITATION',
          channel: 'EMAIL',
          deliveryStatus: 'COMPLAINED',
        },
        select: { id: true },
      });
      expect(complainedDb.user.updateMany).not.toHaveBeenCalled();
      expect(complainedDb.notificationOutbox.create).not.toHaveBeenCalled();
      expect(complainedDb.notificationOutbox.updateMany).not.toHaveBeenCalled();
    },
  );

  it('rejects prior complaint history even after the current invitation id was cleared', async () => {
    const complainedDb = tx({
      notificationOutbox: {
        findFirst: vi.fn().mockResolvedValue({ id: 'outbox-prior-complaint' }),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
    });

    await expect(queueInvitationIntent(complainedDb, {
      companyId: 'company-1',
      user: user({ emailVerificationInvitationId: null }),
      now: NOW,
      mutation: {},
      enforceCooldown: false,
      reason: 'APPROVE',
    })).rejects.toMatchObject({ code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' });

    expect(complainedDb.notificationOutbox.findFirst).toHaveBeenCalledWith({
      where: {
        companyId: 'company-1',
        recipientId: 'user-1',
        eventType: 'TENANT_ACCESS_INVITATION',
        channel: 'EMAIL',
        deliveryStatus: 'COMPLAINED',
      },
      select: { id: true },
    });
    expect(complainedDb.user.updateMany).not.toHaveBeenCalled();
    expect(complainedDb.notificationOutbox.create).not.toHaveBeenCalled();
    expect(complainedDb.notificationOutbox.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['another tenant', 'company-2', 'user-1'],
    ['another recipient', 'company-1', 'user-2'],
  ])('does not apply complaint history from %s to a clean CREATE recipient', async (_label, complaintCompanyId, complaintRecipientId) => {
    const findFirst = vi.fn().mockImplementation(async ({ where }) => {
      if (where.deliveryStatus === 'COMPLAINED') {
        return where.companyId === complaintCompanyId && where.recipientId === complaintRecipientId
          ? { id: 'foreign-complaint' }
          : null;
      }
      return null;
    });
    const cleanDb = tx({
      notificationOutbox: {
        findFirst,
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'outbox-clean', ...data })),
        updateMany: vi.fn(),
      },
    });

    await expect(queueInvitationIntent(cleanDb, {
      companyId: 'company-1',
      user: user({ emailVerificationInvitationId: null }),
      now: NOW,
      mutation: {},
      enforceCooldown: false,
      reason: 'CREATE',
    })).resolves.toMatchObject({ outboxId: expect.any(String) });
    expect(cleanDb.notificationOutbox.create).toHaveBeenCalledOnce();

    expect(findFirst).toHaveBeenNthCalledWith(1, {
      where: {
        companyId: 'company-1',
        recipientId: 'user-1',
        eventType: 'TENANT_ACCESS_INVITATION',
        channel: 'EMAIL',
        deliveryStatus: 'COMPLAINED',
      },
      select: { id: true },
    });
  });

  it('processes from current tenant user state once and finalizes SMTP acceptance with its lease', async () => {
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });
    const outcome = await processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW);
    expect(outcome).toBe('sent');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'invitee@example.test', html: expect.any(String),
    }), { maxAttempts: 1 });
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledTimes(2);
    expect(db.notificationOutbox.updateMany).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ id: 'outbox-1', companyId: 'company-1', status: 'PROCESSING', lockToken: 'lock-1' }),
      data: expect.objectContaining({ status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED', providerMessageId: 'provider-1' }),
    });
  });

  it.each([
    [true, 'retry', 'PENDING', 'DEFERRED', 'EMAIL_SUBMISSION_EXHAUSTED'],
    [false, 'dead', 'DEAD_LETTER', 'DROPPED', 'EMAIL_SUBMISSION_REJECTED'],
  ])('maps typed submission retryable=%s after lease renewal with one guarded finalizer', async (retryable, outcome, execution, delivery, code) => {
    sendMailMock.mockRejectedValue(Object.assign(new Error(code), { name: 'EmailSubmissionError', code, retryable }));
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany } });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe(outcome);
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany.mock.calls[1][0].data).toMatchObject({ status: execution, deliveryStatus: delivery, lastError: code });
  });

  it('reports lost lease when guarded finalization matches zero rows', async () => {
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('lost_lease');
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
  });

  it('renews the same eligible lease immediately before submission and never transports after lease loss', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany } });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('lost_lease');
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'outbox-1', companyId: 'company-1', status: 'PROCESSING', lockToken: 'lock-1',
      }),
      data: expect.objectContaining({ lockExpiresAt: expect.any(Date) }),
    }));
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('uses a fresh post-render clock for expiry and lease renewal', async () => {
    let clock = NOW;
    renderMock.mockImplementationOnce(() => {
      clock = new Date(NOW.getTime() + 30_000);
      return { subject: 'Verify', html: '<p>verify</p>', text: 'verify' };
    });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 10 * 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany } });
    const row = claimedRow({ invitationExpiresAt: new Date(NOW.getTime() + 10 * 60_000) });

    await expect(processInvitationOutboxRow(db, row, NOW, () => clock)).resolves.toBe('sent');

    expect(updateMany.mock.calls[0][0].data.lockExpiresAt)
      .toEqual(new Date(NOW.getTime() + 90_000));
    expect(updateMany.mock.calls[1][0].data.submittedAt).toEqual(clock);
  });

  it('settles a reclaimed terminal processing row without transport', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = tx({ notificationOutbox: { updateMany } });

    await expect(processInvitationOutboxRow(
      db,
      claimedRow({ deliveryStatus: 'EXPIRED' }),
      NOW,
      () => NOW,
    )).resolves.toBe('dead');

    expect(sendMailMock).not.toHaveBeenCalled();
    expect(db.user.findFirst).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'PROCESSING', lockToken: 'lock-1' }),
      data: expect.objectContaining({ status: 'DEAD_LETTER', deliveryStatus: 'EXPIRED' }),
    }));
  });

  it('consumes the exact token and confirms only its lifecycle in one transaction', async () => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx({ user: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) } });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(true);
    expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'user-1', emailVerificationToken: 'token' }),
      data: expect.objectContaining({ emailVerified: true, emailVerificationToken: null, emailVerificationInvitationId: null }),
    }));
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: 'company-1', recipientId: 'user-1', invitationId: 'invitation-1' }),
      data: expect.objectContaining({ deliveryStatus: 'CONFIRMED' }),
    }));
  });

  it('keeps legacy null-lifecycle token consumption valid without correlation', async () => {
    const current = user({
      emailVerificationToken: 'legacy-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: null,
    });
    const db = tx({
      $executeRaw: vi.fn(),
      notificationOutbox: { findFirst: vi.fn(), updateMany: vi.fn() },
    });

    await expect(confirmInvitationInTransaction(db, current, 'legacy-token', NOW)).resolves.toBe(true);
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(db.notificationOutbox.findFirst).not.toHaveBeenCalled();
    expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
  });

  it('does not consume a token whose durable lifecycle is already expired', async () => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx({ notificationOutbox: {
      findFirst: vi.fn().mockResolvedValue({ id: 'outbox-1' }),
      updateMany: vi.fn(),
    } });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(false);
    expect(db.user.updateMany).not.toHaveBeenCalled();
  });

  it('uses one tenant-predicated conditional SQL statement for production confirmation', async () => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const executeRaw = vi.fn().mockResolvedValue(2);
    const db = tx({
      $executeRaw: executeRaw,
      notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(true);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const sql = String(executeRaw.mock.calls[0][0]?.strings?.join(''));
    expect(sql).toContain('"companyId"');
    expect(sql).toContain('"recipientId"');
    expect(sql).toContain('"invitationId"');
    expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
  });

  it.each([1, 2])('accepts %i production correlation row(s)', async (affectedRows) => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx({
      $executeRaw: vi.fn().mockResolvedValue(affectedRows),
      notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(true);
  });

  it('rejects zero production correlation rows after token consumption', async () => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx({
      $executeRaw: vi.fn().mockResolvedValue(0),
      notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW))
      .rejects.toThrow('INVITATION_CORRELATION_MISSING');
    expect(db.user.updateMany).toHaveBeenCalledOnce();
  });

  it.each([1, 2])('accepts %i combined fallback correlation row(s)', async (affectedRows) => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: affectedRows })
      .mockResolvedValueOnce({ count: 0 });
    const db = tx({ notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany } });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(true);
  });

  it('rejects zero combined fallback correlation rows', async () => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const db = tx({ notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany } });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW))
      .rejects.toThrow('INVITATION_CORRELATION_MISSING');
  });

  it('propagates production confirmation correlation failure for transaction rollback', async () => {
    const current = user({
      emailVerificationToken: 'token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx({
      $executeRaw: vi.fn().mockRejectedValue(new Error('correlation write failed')),
      notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
    });

    await expect(confirmInvitationInTransaction(db, current, 'token', NOW))
      .rejects.toThrow('correlation write failed');
    expect(db.user.updateMany).toHaveBeenCalledOnce();
    expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
  });

  it('whitelists truthful API summary fields and computes expiration defensively', () => {
    const summary = getInvitationSummary(user({ emailVerificationResendAvailableAt: new Date(NOW.getTime() - 1) }), {
      status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED', invitationExpiresAt: new Date(NOW.getTime() - 1),
      lastAttemptAt: NOW, submittedAt: NOW, availableAt: NOW, providerMessageId: 'secret-provider', lastError: 'raw', payload: { token: 'secret' },
    } as any, NOW);
    expect(summary).toEqual({
      status: 'EXPIRED', executionStatus: 'SENT', lastAttemptAt: NOW.toISOString(), submittedAt: NOW.toISOString(),
      nextRetryAt: null, resendAvailableAt: new Date(NOW.getTime() - 1).toISOString(), resendAllowed: true,
    });
    expect(JSON.stringify(summary)).not.toMatch(/provider|token|payload|error/i);
  });

  it('uses the provider retry time for a submitted deferred invitation', () => {
    const providerNextRetryAt = new Date(NOW.getTime() + 60_000);
    const summary = getInvitationSummary(user(), {
      status: 'SENT', deliveryStatus: 'DEFERRED', invitationExpiresAt: new Date(NOW.getTime() + 120_000),
      lastAttemptAt: NOW, submittedAt: NOW, availableAt: new Date(NOW.getTime() + 30_000),
      providerNextRetryAt,
    }, NOW);

    expect(summary?.nextRetryAt).toBe(providerNextRetryAt.toISOString());
  });

  it('gives the pending outbox schedule precedence over a provider retry time', () => {
    const availableAt = new Date(NOW.getTime() + 30_000);
    const summary = getInvitationSummary(user(), {
      status: 'PENDING', deliveryStatus: 'DEFERRED', invitationExpiresAt: new Date(NOW.getTime() + 120_000),
      lastAttemptAt: NOW, submittedAt: NOW, availableAt,
      providerNextRetryAt: new Date(NOW.getTime() + 60_000),
    }, NOW);

    expect(summary?.nextRetryAt).toBe(availableAt.toISOString());
  });

  it.each(['CONFIRMED', 'EXPIRED', 'BOUNCED', 'DROPPED', 'COMPLAINED'])(
    'never exposes a stale retry for terminal delivery state %s',
    (deliveryStatus) => {
      const summary = getInvitationSummary(user(), {
        status: 'PENDING', deliveryStatus, invitationExpiresAt: new Date(NOW.getTime() + 120_000),
        lastAttemptAt: NOW, submittedAt: NOW, availableAt: new Date(NOW.getTime() + 30_000),
        providerNextRetryAt: new Date(NOW.getTime() + 60_000),
      }, NOW);

      expect(summary?.nextRetryAt).toBeNull();
    },
  );

  it('does not call a missing, invalid, or elapsed provider schedule the next retry', () => {
    for (const providerNextRetryAt of [null, 'not-a-date', new Date(NOW.getTime() - 1)]) {
      const summary = getInvitationSummary(user(), {
        status: 'SENT', deliveryStatus: 'DEFERRED', invitationExpiresAt: new Date(NOW.getTime() + 120_000),
        lastAttemptAt: NOW, submittedAt: NOW, availableAt: NOW, providerNextRetryAt,
      }, NOW);

      expect(summary?.nextRetryAt).toBeNull();
    }
  });

  it('suppresses the queue schedule when the invitation is defensively expired', () => {
    const summary = getInvitationSummary(user(), {
      status: 'PENDING', deliveryStatus: 'DEFERRED', invitationExpiresAt: new Date(NOW.getTime() - 1),
      lastAttemptAt: NOW, submittedAt: NOW, availableAt: new Date(NOW.getTime() + 30_000),
      providerNextRetryAt: new Date(NOW.getTime() + 60_000),
    }, NOW);

    expect(summary).toMatchObject({ status: 'EXPIRED', nextRetryAt: null });
  });

  it.each([
    ['verified pending', { emailVerified: true }, { status: 'SENT' }, false],
    ['inactive', { isActive: false }, { status: 'SENT' }, false],
    ['deleted', { deletedAt: NOW }, { status: 'SENT' }, false],
    ['approved', { status: 'APPROVED' }, { status: 'SENT' }, false],
    ['pending intent', {}, { status: 'PENDING' }, false],
    ['processing intent', {}, { status: 'PROCESSING' }, false],
    ['cooldown', { emailVerificationResendAvailableAt: new Date(NOW.getTime() + 1) }, { status: 'SENT' }, false],
    ['eligible sent', {}, { status: 'SENT' }, true],
    ['eligible failed', {}, { status: 'FAILED' }, true],
    ['eligible dead letter', {}, { status: 'DEAD_LETTER' }, true],
    ['complained', {}, { status: 'SENT', deliveryStatus: 'COMPLAINED' }, false],
  ])('computes resend eligibility for %s', (_label, userOverrides, rowOverrides, expected) => {
    const summary = getInvitationSummary(user(userOverrides), {
      deliveryStatus: 'SMTP_ACCEPTED', invitationExpiresAt: new Date(NOW.getTime() + 60_000),
      lastAttemptAt: NOW, submittedAt: NOW, availableAt: NOW,
      ...rowOverrides,
    }, NOW);
    expect(summary?.resendAllowed).toBe(expected);
  });

  it('enforces the complete frozen transition matrix and event-time guard', () => {
    const matrix: Record<string, string[]> = {
      QUEUED: ['SMTP_ACCEPTED', 'DEFERRED', 'DROPPED', 'CONFIRMED', 'EXPIRED'],
      DEFERRED: ['SMTP_ACCEPTED', 'DEFERRED', 'PROVIDER_DELIVERED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      SMTP_ACCEPTED: ['PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      PROVIDER_DELIVERED: ['BOUNCED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      BOUNCED: ['CONFIRMED', 'EXPIRED'],
      DROPPED: ['CONFIRMED', 'EXPIRED'],
      COMPLAINED: ['CONFIRMED', 'EXPIRED'],
      CONFIRMED: ['CONFIRMED'],
      EXPIRED: ['EXPIRED'],
    };
    const states = Object.keys(matrix);
    for (const from of states) {
      for (const to of states) {
        expect(isAllowedInvitationDeliveryTransition(from, to, NOW, new Date(NOW.getTime() + 1)))
          .toBe(matrix[from].includes(to));
      }
    }
    expect(isAllowedInvitationDeliveryTransition('CONFIRMED', 'CONFIRMED', NOW, new Date(NOW.getTime() - 1))).toBe(true);
    expect(isAllowedInvitationDeliveryTransition('SMTP_ACCEPTED', 'DEFERRED', NOW, new Date(NOW.getTime() - 1))).toBe(false);
  });
});
