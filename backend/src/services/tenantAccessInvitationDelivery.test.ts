import { beforeEach, describe, expect, it, vi } from 'vitest';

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
      channel: 'EMAIL', payload: null, actionUrl: '/verify-email', deliveryStatus: 'QUEUED',
    });
    const persistedToken = db.user.updateMany.mock.calls[0][0].data.emailVerificationToken;
    expect(JSON.stringify(data)).not.toContain(persistedToken);
    expect(JSON.stringify(data)).not.toContain('?token=');
    expect(result.resendAvailableAt.getTime()).toBe(NOW.getTime() + INVITATION_RESEND_COOLDOWN_MS);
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
      findFirst: vi.fn().mockResolvedValue({ status: 'PROCESSING', availableAt: NOW, lockExpiresAt: new Date(NOW.getTime() + 45_000) }),
      create: vi.fn(), updateMany: vi.fn(),
    } });
    await expect(queueInvitationIntent(activeDb, {
      companyId: 'company-1', user: user({ emailVerificationInvitationId: 'invitation-1' }), now: NOW,
      mutation: {}, enforceCooldown: true,
    })).rejects.toMatchObject({ code: 'INVITATION_ALREADY_QUEUED' });
    expect(activeDb.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it('processes from current tenant user state once and finalizes SMTP acceptance with its lease', async () => {
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });
    const outcome = await processInvitationOutboxRow(db, claimedRow(), NOW);
    expect(outcome).toBe('sent');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'invitee@example.test', html: expect.any(String),
    }), { maxAttempts: 1 });
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'outbox-1', companyId: 'company-1', status: 'PROCESSING', lockToken: 'lock-1' }),
      data: expect.objectContaining({ status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED', providerMessageId: 'provider-1' }),
    });
  });

  it.each([
    [true, 'retry', 'PENDING', 'DEFERRED', 'EMAIL_SUBMISSION_EXHAUSTED'],
    [false, 'dead', 'DEAD_LETTER', 'DROPPED', 'EMAIL_SUBMISSION_REJECTED'],
  ])('maps typed submission retryable=%s with one guarded finalizer', async (retryable, outcome, execution, delivery, code) => {
    sendMailMock.mockRejectedValue(Object.assign(new Error(code), { name: 'EmailSubmissionError', code, retryable }));
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany } });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW)).resolves.toBe(outcome);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0].data).toMatchObject({ status: execution, deliveryStatus: delivery, lastError: code });
  });

  it('reports lost lease when guarded finalization matches zero rows', async () => {
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token', emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW)).resolves.toBe('lost_lease');
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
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

  it('enforces the frozen transition table and terminal/event-time guards', () => {
    expect(isAllowedInvitationDeliveryTransition('SMTP_ACCEPTED', 'PROVIDER_DELIVERED', NOW, new Date(NOW.getTime() + 1))).toBe(true);
    expect(isAllowedInvitationDeliveryTransition('CONFIRMED', 'BOUNCED', NOW, new Date(NOW.getTime() + 1))).toBe(false);
    expect(isAllowedInvitationDeliveryTransition('EXPIRED', 'EXPIRED', NOW, NOW)).toBe(true);
    expect(isAllowedInvitationDeliveryTransition('CONFIRMED', 'CONFIRMED', NOW, new Date(NOW.getTime() - 1))).toBe(true);
    expect(isAllowedInvitationDeliveryTransition('SMTP_ACCEPTED', 'DEFERRED', NOW, new Date(NOW.getTime() - 1))).toBe(false);
  });
});
