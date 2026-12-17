import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const {
  sendMailMock, renderMock, profileReadyMock, buildCorrelationMock, verifyCorrelationMock,
  senderDisabledMock, senderDisabledForSubmissionMock, transportProfileMock,
  markEvaluationEmailVerifiedMock, activateFreeSelfRegistrationMock,
} = vi.hoisted(() => ({
  sendMailMock: vi.fn(),
  profileReadyMock: vi.fn(() => true),
  renderMock: vi.fn().mockReturnValue({ subject: 'Verify', html: '<p>verify</p>', text: 'verify' }),
  buildCorrelationMock: vi.fn(() => `${'a'.repeat(43)}.${'b'.repeat(43)}`),
  verifyCorrelationMock: vi.fn<() => { companyId: string; outboxId: string } | null>(
    () => ({ companyId: 'company-1', outboxId: 'outbox-1' }),
  ),
  senderDisabledMock: vi.fn().mockResolvedValue(false),
  senderDisabledForSubmissionMock: vi.fn().mockResolvedValue(false),
  transportProfileMock: vi.fn(() => 'sendgrid_invitation'),
  markEvaluationEmailVerifiedMock: vi.fn(),
  activateFreeSelfRegistrationMock: vi.fn(),
}));

vi.mock('../config/email', () => ({
  sendMail: sendMailMock,
  isEmailTransportProfileReady: profileReadyMock,
  getTenantAccessInvitationTransportProfile: transportProfileMock,
  buildEmailTransportMessageId: (value?: string) => value ? `<${value}@example.test>` : undefined,
}));
vi.mock('../templates/emailTemplates', () => ({ renderEmailTemplate: renderMock }));
vi.mock('./emailDeliveryCorrelation', () => ({
  buildConfiguredEmailDeliveryCorrelation: buildCorrelationMock,
  verifyEmailDeliveryCorrelation: verifyCorrelationMock,
}));
vi.mock('./sendgridDeliverabilityMonitor', () => ({
  isSendGridInvitationSenderDisabled: senderDisabledMock,
  isSendGridInvitationSenderDisabledForSubmission: senderDisabledForSubmissionMock,
}));
vi.mock('./subscriptionLifecycleService', () => ({
  markEvaluationEmailVerified: markEvaluationEmailVerifiedMock,
  activateFreeSelfRegistration: activateFreeSelfRegistrationMock,
}));

import {
  INVITATION_RESEND_COOLDOWN_MS,
  buildInvitationToken,
  confirmInvitationInTransaction,
  digestInvitationToken,
  getInvitationSummary,
  invitationTokenMatches,
  isAllowedInvitationDeliveryTransition,
  processInvitationOutboxRow,
  queueInvitationIntent,
  verifyInvitationRoutingToken,
} from './tenantAccessInvitationDelivery';

const NOW = new Date('2026-07-17T10:00:00.000Z');

function user(overrides: Record<string, unknown> = {}) {
  const current = {
    id: 'user-1', companyId: 'company-1', email: 'invitee@example.test', name: 'Invitee',
    status: 'PENDING', isActive: true, deletedAt: null, emailVerified: false,
    emailVerificationToken: null, emailVerificationExpires: null,
    emailVerificationInvitationId: null, emailVerificationResendAvailableAt: null,
    updatedAt: new Date('2026-07-17T09:00:00.000Z'),
    ...overrides,
  } as any;
  if (
    current.emailVerificationToken === 'signed-token'
    && current.emailVerificationInvitationId
    && current.emailVerificationExpires instanceof Date
  ) {
    current.emailVerificationToken = digestInvitationToken(buildInvitationToken({
      companyId: current.companyId,
      userId: current.id,
      invitationId: current.emailVerificationInvitationId,
      expiresAt: current.emailVerificationExpires,
    }));
  }
  return current;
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
    profileReadyMock.mockReturnValue(true);
    transportProfileMock.mockReturnValue('sendgrid_invitation');
    buildCorrelationMock.mockReturnValue(`${'a'.repeat(43)}.${'b'.repeat(43)}`);
    verifyCorrelationMock.mockReturnValue({ companyId: 'company-1', outboxId: 'outbox-1' });
    senderDisabledMock.mockResolvedValue(false);
    senderDisabledForSubmissionMock.mockResolvedValue(false);
    markEvaluationEmailVerifiedMock.mockResolvedValue({
      transitioned: true,
      subscription: { status: 'PENDING_ADMIN_APPROVAL' },
      enrollment: { id: 'enrollment-1', status: 'PENDING_ADMIN_APPROVAL' },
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

  it('never accepts a persisted invitation digest as the bearer token', () => {
    const token = buildInvitationToken({
      companyId: 'company-1', userId: 'user-1', invitationId: 'invitation-1', expiresAt: new Date(NOW.getTime() + 60_000),
    });
    const digest = digestInvitationToken(token);

    expect(invitationTokenMatches(digest, token)).toBe(true);
    expect(invitationTokenMatches(digest, digest)).toBe(false);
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
    expect(persistedToken).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(data)).not.toContain(persistedToken);
    expect(JSON.stringify(data)).not.toContain('?token=');
    expect(result.resendAvailableAt.getTime()).toBe(NOW.getTime() + INVITATION_RESEND_COOLDOWN_MS);
  });

  it.each(['CREATE', 'RESEND'] as const)(
  'queues %s verification for an inactive self-registration owner only', async (reason) => {
    const db = tx();
    await expect(queueInvitationIntent(db, {
      companyId: 'company-1',
      user: user({
        role: 'ADMIN',
        invitedById: null,
        passwordHash: 'owner-selected-password-hash',
        isActive: false,
      }),
      now: NOW,
      mutation: {},
      enforceCooldown: false,
      reason,
    })).resolves.toMatchObject({ outboxId: expect.any(String) });
    expect(db.user.updateMany).toHaveBeenCalledOnce();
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

  it('rejects a tenant-mismatched lifecycle snapshot before any lookup or write', async () => {
    const db = tx();

    await expect(queueInvitationIntent(db, {
      companyId: 'company-1',
      user: user({ companyId: 'company-2' }),
      now: NOW,
      mutation: {},
      enforceCooldown: false,
    })).rejects.toMatchObject({ code: 'INVITATION_TARGET_CHANGED' });

    expect(db.notificationOutbox.findFirst).not.toHaveBeenCalled();
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(db.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it('rejects a complaint-marked recipient snapshot before querying historical delivery state', async () => {
    const db = tx();

    await expect(queueInvitationIntent(db, {
      companyId: 'company-1',
      user: user({ emailDeliveryComplaintAt: NOW }),
      now: NOW,
      mutation: {},
      enforceCooldown: false,
    })).rejects.toMatchObject({ code: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' });

    expect(db.notificationOutbox.findFirst).not.toHaveBeenCalled();
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(db.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it('fails atomically when the lifecycle optimistic version changes before intent creation', async () => {
    const db = tx({
      user: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), findFirst: vi.fn() },
    });

    await expect(queueInvitationIntent(db, {
      companyId: 'company-1',
      user: user(),
      now: NOW,
      mutation: {},
      enforceCooldown: false,
    })).rejects.toMatchObject({ code: 'STALE_VERSION' });

    expect(db.user.updateMany).toHaveBeenCalledTimes(1);
    expect(db.notificationOutbox.create).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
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

  it('rotates a legacy token that has no durable lifecycle id before hashing it', async () => {
    const valid = user({
      emailVerificationToken: 'legacy-valid-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
    });
    const db = tx();
    const result = await queueInvitationIntent(db, {
      companyId: 'company-1', user: valid, now: NOW, mutation: {}, enforceCooldown: false,
    });
    expect(db.user.updateMany.mock.calls[0][0].data.emailVerificationToken)
      .toMatch(/^[0-9a-f]{64}$/);
    expect(db.user.updateMany.mock.calls[0][0].data.emailVerificationToken)
      .not.toBe(digestInvitationToken('legacy-valid-token'));
    expect(result.tokenReused).toBe(false);
    expect(result.invitationId).toEqual(expect.any(String));
    expect(db.user.updateMany.mock.calls[0][0].data.emailVerificationToken)
      .not.toBe('legacy-valid-token');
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

  it('does not let ordinary resend bypass a quarantined or cancelled ambiguous invitation', async () => {
    for (const active of [
      { status: 'QUARANTINED', deliveryStatus: 'SUBMISSION_UNKNOWN' },
      { status: 'DEAD_LETTER', deliveryStatus: 'SUBMISSION_UNKNOWN' },
    ]) {
      const db = tx({
        notificationOutbox: {
          findFirst: vi.fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
              ...active,
              availableAt: NOW,
              lockExpiresAt: null,
            }),
          create: vi.fn(),
          updateMany: vi.fn(),
        },
      });
      await expect(queueInvitationIntent(db, {
        companyId: 'company-1',
        user: user({
          emailVerificationToken: 'signed-token',
          emailVerificationExpires: new Date(NOW.getTime() + 60_000),
          emailVerificationInvitationId: 'invitation-1',
        }),
        now: NOW,
        mutation: {},
        enforceCooldown: false,
        reason: 'RESEND',
      })).rejects.toMatchObject({ code: 'INVITATION_ALREADY_QUEUED' });
      expect(db.notificationOutbox.create).not.toHaveBeenCalled();
    }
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
    expect(renderMock).toHaveBeenCalledWith('EMAIL_VERIFICATION', expect.objectContaining({ expiresIn: '1 minute' }));
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'invitee@example.test', html: expect.any(String),
    }), { maxAttempts: 1, transportProfile: 'sendgrid_invitation' });
    const correlationToken = `${'a'.repeat(43)}.${'b'.repeat(43)}`;
    expect(buildCorrelationMock).toHaveBeenCalledWith('company-1', 'outbox-1');
    expect(verifyCorrelationMock).toHaveBeenCalledWith(correlationToken);
    expect(sendMailMock.mock.calls[0][0].transportMessageId).toBe(`<${correlationToken}@example.test>`);
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledTimes(3);
    expect(db.notificationOutbox.updateMany).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ id: 'outbox-1', companyId: 'company-1', status: 'PROCESSING', lockToken: 'lock-1' }),
      data: expect.objectContaining({ status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED', providerMessageId: 'provider-1' }),
    });
  });

  it.each([
    ['an open sign-up gets the plain verification mail', { role: 'ADMIN', invitedById: null, passwordHash: 'hash' }, false],
    ['a staff invitation names inviter, company and role', { role: 'TECHNICIAN', invitedById: 'admin-1', passwordHash: null }, true],
  ])('%s', async (_label, overrides, invited) => {
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
      company: { name: 'Ayse Denizcilik' },
      invitedBy: { name: 'Kaan' },
      ...overrides,
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });
    expect(await processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).toBe('sent');
    const data = renderMock.mock.calls[0][1];
    if (invited) {
      expect(data).toMatchObject({ companyName: 'Ayse Denizcilik', inviterName: 'Kaan', roleLabel: 'Technician' });
    } else {
      expect(data.companyName).toBeUndefined();
      expect(data.inviterName).toBeUndefined();
      expect(data.roleLabel).toBeUndefined();
    }
  });

  it('uses the explicitly selected zero-cost SMTP profile without SendGrid provider gates', async () => {
    transportProfileMock.mockReturnValue('default');
    buildCorrelationMock.mockReturnValue('outbox-1');
    verifyCorrelationMock.mockReturnValue(null);
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });

    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('sent');

    expect(profileReadyMock).toHaveBeenCalledWith('default');
    expect(senderDisabledMock).not.toHaveBeenCalled();
    expect(senderDisabledForSubmissionMock).not.toHaveBeenCalled();
    expect(buildCorrelationMock).toHaveBeenCalledWith('company-1', 'outbox-1');
    expect(verifyCorrelationMock).toHaveBeenCalledWith('outbox-1');
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      to: 'invitee@example.test',
      transportMessageId: '<outbox-1@example.test>',
    }), { maxAttempts: 1, transportProfile: 'default' });
  });

  it('delivers verification to an inactive self-registration owner without opening inactive invitations generally', async () => {
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      role: 'ADMIN',
      invitedById: null,
      passwordHash: 'owner-selected-password-hash',
      isActive: false,
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });

    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('sent');
    expect(sendMailMock).toHaveBeenCalledOnce();
  });

  it('dead-letters a missing live recipient before rendering, arming, or SMTP', async () => {
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(null), updateMany: vi.fn() },
      notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    });

    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('dead');

    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'DEAD_LETTER',
        deliveryStatus: 'DROPPED',
        lastError: 'INVITATION_RECIPIENT_UNAVAILABLE',
      }),
    }));
    expect(renderMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('dead-letters a complaint race before rendering, arming, or SMTP', async () => {
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailDeliveryComplaintAt: NOW,
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 60_000),
        emailVerificationInvitationId: 'invitation-1',
      })), updateMany: vi.fn() },
      notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    });

    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('dead');

    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'DEAD_LETTER',
        deliveryStatus: 'DROPPED',
        lastError: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
      }),
    }));
    expect(renderMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('defers safely without global SMTP fallback when the dedicated profile is unavailable', async () => {
    profileReadyMock.mockReturnValue(false);
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('retry');
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'PENDING', deliveryStatus: 'DEFERRED',
        lastError: 'SENDGRID_INVITATION_SMTP_UNAVAILABLE',
      }),
    }));
  });

  it('fails closed before correlation, arming, rendering, or SMTP when the platform sender is disabled', async () => {
    senderDisabledMock.mockResolvedValue(true);
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });

    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('retry');
    expect(senderDisabledMock).toHaveBeenCalledOnce();
    expect(buildCorrelationMock).not.toHaveBeenCalled();
    expect(renderMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'PENDING', deliveryStatus: 'DEFERRED',
        lastError: 'SENDGRID_INVITATION_SENDER_DISABLED',
      }),
    }));
  });

  it('rechecks the serialized provider-state gate immediately before SMTP and defers a raced disable', async () => {
    senderDisabledMock.mockResolvedValue(false);
    senderDisabledForSubmissionMock.mockResolvedValue(true);
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });

    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW)).resolves.toBe('retry');
    expect(senderDisabledMock).toHaveBeenCalledOnce();
    expect(senderDisabledForSubmissionMock).toHaveBeenCalledOnce();
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(db.notificationOutbox.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastError: 'SENDGRID_INVITATION_SENDER_DISABLED' }),
    }));
  });

  it('defers before arming or SMTP when the configured correlation does not resolve to the exact row', async () => {
    verifyCorrelationMock.mockReturnValue({ companyId: 'company-1', outboxId: 'another-outbox' });
    const db = tx({ user: { findFirst: vi.fn().mockResolvedValue(user({
      emailVerificationToken: 'signed-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    })) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } });

    await expect(processInvitationOutboxRow(db, claimedRow({ domainEventId: 'legacy-uuid-value' }), NOW, () => NOW))
      .resolves.toBe('retry');

    expect(sendMailMock).not.toHaveBeenCalled();
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledOnce();
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: 'PENDING',
        deliveryStatus: 'DEFERRED',
        lastError: 'SENDGRID_INVITATION_CORRELATION_INVALID',
      }),
    }));
  });

  it('does not call SMTP when the durable SUBMITTING arm cannot commit', async () => {
    const updateMany = vi.fn().mockRejectedValueOnce(new Error('arm failed'));
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 60_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      notificationOutbox: { updateMany },
    });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW))
      .rejects.toThrow('arm failed');
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('leaves SUBMITTING durable when accepted SMTP finalization fails', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('finalize failed'));
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 60_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      notificationOutbox: { updateMany },
    });
    await expect(processInvitationOutboxRow(db, claimedRow(), NOW, () => NOW))
      .rejects.toThrow('finalize failed');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0].data).toMatchObject({ deliveryStatus: 'SUBMITTING' });
    expect(updateMany.mock.calls.some((call: any[]) => call[0]?.data?.status === 'PENDING')).toBe(false);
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
    expect(updateMany).toHaveBeenCalledTimes(3);
    expect(updateMany.mock.calls[2][0].data).toMatchObject({ status: execution, deliveryStatus: delivery, lastError: code });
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
      .toEqual(new Date(NOW.getTime() + 120_000));
    expect(updateMany.mock.calls[2][0].data.submittedAt).toEqual(clock);
  });

  it('holds the recipient row lock through the irreversible SMTP submission', async () => {
    let releaseSubmission!: () => void;
    const submission = new Promise<any>((resolve) => {
      releaseSubmission = () => resolve({
        state: 'accepted', acceptedRecipientCount: 1, rejectedRecipientCount: 0,
        attemptCount: 1, messageId: 'provider-1',
      });
    });
    sendMailMock.mockReturnValueOnce(submission);
    const lockedTx = tx({
      $executeRawUnsafe: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'user-1' }]),
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailDeliveryComplaintAt: null,
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 10 * 60_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    });
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 10 * 60_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      $transaction: vi.fn(async (run: any, _options: any) => run(lockedTx)),
    });

    const outcome = processInvitationOutboxRow(
      db,
      claimedRow({ invitationExpiresAt: new Date(NOW.getTime() + 10 * 60_000) }),
      NOW,
      () => NOW,
    );
    await vi.waitFor(() => expect(lockedTx.$queryRaw).toHaveBeenCalledTimes(2));
    expect(lockedTx.$executeRawUnsafe).toHaveBeenCalledWith("SET LOCAL lock_timeout = '5000ms'");
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(db.$transaction.mock.calls[0][1]).toEqual({ maxWait: 5_000, timeout: 130_000 });
    expect(lockedTx.notificationOutbox.updateMany).not.toHaveBeenCalled();
    releaseSubmission();
    await expect(outcome).resolves.toBe('sent');
    expect(lockedTx.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rechecks expiry after waiting for the recipient lock and never submits an expired invitation', async () => {
    let clock = NOW;
    const lockedTx = tx({
      $queryRaw: vi.fn().mockImplementation(async () => {
        clock = new Date(NOW.getTime() + 2_000);
        return [{ id: 'user-1' }];
      }),
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 1_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    });
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 1_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      $transaction: vi.fn(async (run: any) => run(lockedTx)),
    });

    await expect(processInvitationOutboxRow(
      db,
      claimedRow({ invitationExpiresAt: new Date(NOW.getTime() + 1_000) }),
      NOW,
      () => clock,
    )).resolves.toBe('dead');

    expect(sendMailMock).not.toHaveBeenCalled();
    expect(lockedTx.notificationOutbox.updateMany).toHaveBeenCalledTimes(1);
    expect(lockedTx.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deliveryStatus: 'EXPIRED' }),
    }));
  });

  it('returns lost lease without SMTP when PostgreSQL bounds recipient lock contention', async () => {
    const db = tx({
      user: { findFirst: vi.fn().mockResolvedValue(user({
        emailVerificationToken: 'signed-token',
        emailVerificationExpires: new Date(NOW.getTime() + 10 * 60_000),
        emailVerificationInvitationId: 'invitation-1',
      })) },
      $transaction: vi.fn().mockRejectedValue({ code: 'P2010', meta: { code: '55P03' } }),
    });

    await expect(processInvitationOutboxRow(
      db,
      claimedRow({ invitationExpiresAt: new Date(NOW.getTime() + 10 * 60_000) }),
      NOW,
      () => NOW,
    )).resolves.toBe('retry');

    expect(sendMailMock).not.toHaveBeenCalled();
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
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx({ user: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, notificationOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) } });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(true);
    expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'user-1',
        emailVerificationToken: digestInvitationToken('token'),
      }),
      data: expect.objectContaining({ emailVerified: true, emailVerificationToken: null, emailVerificationInvitationId: null }),
    }));
    expect(db.notificationOutbox.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyId: 'company-1', recipientId: 'user-1', invitationId: 'invitation-1' }),
      data: expect.objectContaining({ deliveryStatus: 'CONFIRMED' }),
    }));
  });

  it('does not activate a suspended company when a self-registration invitation is confirmed', async () => {
    const token = 'self-registration-token';
    const current = user({
      role: 'ADMIN',
      invitedById: null,
      passwordHash: 'already-chosen-password-hash',
      isActive: false,
      emailVerificationToken: digestInvitationToken(token),
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'self-registration-invitation',
    });
    const db = tx({
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
      company: {
        findFirst: vi.fn().mockResolvedValue({ id: 'company-1', status: 'suspended', isActive: false }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    });

    await expect(confirmInvitationInTransaction(db, current, token, NOW)).resolves.toBe(false);
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(db.company.updateMany).not.toHaveBeenCalled();
  });

  it('moves only the locked inactive pending self-registration into administrator review', async () => {
    const token = 'self-registration-token';
    const current = user({
      role: 'ADMIN',
      invitedById: null,
      passwordHash: 'already-chosen-password-hash',
      isActive: false,
      emailVerificationToken: digestInvitationToken(token),
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'self-registration-invitation',
    });
    const db = tx({
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
      company: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'company-1', name: 'Acme Operations', subdomain: 'acme', status: 'pending', isActive: false,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });

    db.notificationOutbox.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      if (typeof data.actionUrl !== 'string' || !data.actionUrl.startsWith('/') || data.actionUrl.startsWith('//')) {
        throw new Error('notification_outbox_action_url_check');
      }
      return { id: 'outbox-1', ...data };
    });

    await expect(confirmInvitationInTransaction(db, current, token, NOW)).resolves.toBe(true);
    expect(markEvaluationEmailVerifiedMock).toHaveBeenCalledWith(db, {
      companyId: 'company-1',
      ownerUserId: 'user-1',
      now: NOW,
      eventDedupeKey: 'email-verified:self-registration-invitation',
    });
    expect(db.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ emailVerified: true }),
    }));
    expect(db.user.updateMany.mock.calls[0][0].data.status).toBeUndefined();
    expect(db.company.updateMany).not.toHaveBeenCalled();
    expect(db.notificationOutbox.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: 'company-1',
        domainEventId: 'evaluation-review-request:enrollment-1',
        eventType: 'EVALUATION_REVIEW_REQUEST',
        recipientId: null,
        recipientEmailSnapshot: 'support.neryth@gmail.com',
        channel: 'EMAIL',
        actionUrl: '/admin/registrations',
        payload: {
          companyName: 'Acme Operations',
          workspaceCode: 'acme',
          ownerName: 'Invitee',
          ownerEmail: 'invitee@example.test',
          verifiedAt: NOW.toISOString(),
        },
      }),
    });
    expect(JSON.stringify(db.notificationOutbox.create.mock.calls[0][0])).not.toMatch(
      /password|bearer|emailHash|ipAddress|requestFingerprint|consentSecret/i,
    );
  });

  it('activates an open sign-up Free tenant on verification without any operator review e-mail', async () => {
    activateFreeSelfRegistrationMock.mockResolvedValueOnce({ transitioned: true });
    const token = 'self-registration-token';
    const current = user({
      role: 'ADMIN', invitedById: null, passwordHash: 'already-chosen-password-hash', isActive: false,
      emailVerificationToken: digestInvitationToken(token),
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'self-registration-invitation',
    });
    const db = tx({
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
      company: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'company-1', name: 'Acme Operations', subdomain: 'acme', status: 'pending', isActive: false, plan: 'free',
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });

    await expect(confirmInvitationInTransaction(db, current, token, NOW)).resolves.toBe(true);
    expect(activateFreeSelfRegistrationMock).toHaveBeenCalledWith(db, {
      companyId: 'company-1',
      ownerUserId: 'user-1',
      now: NOW,
      eventDedupeKey: 'email-verified:self-registration-invitation',
    });
    expect(markEvaluationEmailVerifiedMock).not.toHaveBeenCalled();
    expect(db.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it('does not enqueue a duplicate evaluation review request when verification did not transition', async () => {
    markEvaluationEmailVerifiedMock.mockResolvedValueOnce({
      transitioned: false,
      subscription: { status: 'PENDING_ADMIN_APPROVAL' },
      enrollment: { id: 'enrollment-1', status: 'PENDING_ADMIN_APPROVAL' },
    });
    const token = 'self-registration-token';
    const current = user({
      role: 'ADMIN', invitedById: null, passwordHash: 'already-chosen-password-hash', isActive: false,
      emailVerificationToken: digestInvitationToken(token),
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'self-registration-invitation',
    });
    const db = tx({
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'company-1' }]),
      company: { findFirst: vi.fn().mockResolvedValue({
        id: 'company-1', name: 'Acme Operations', subdomain: 'acme', status: 'pending', isActive: false,
      }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    });

    await expect(confirmInvitationInTransaction(db, current, token, NOW))
      .rejects.toThrow('SELF_REGISTRATION_COMPANY_STATE_CHANGED');
    expect(db.notificationOutbox.create).not.toHaveBeenCalled();
  });

  it('keeps an ordinary inactive invitation ineligible for confirmation', async () => {
    const current = user({
      role: 'TECHNICIAN',
      invitedById: 'admin-1',
      passwordHash: 'invited-user-password-hash',
      isActive: false,
      emailVerificationToken: digestInvitationToken('token'),
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const db = tx();

    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(false);
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(markEvaluationEmailVerifiedMock).not.toHaveBeenCalled();
  });

  it('reconciles ambiguous quarantine to CONFIRMED without opening a resend', async () => {
    const db = tx({
      notificationOutbox: {
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    });
    const current = user({
      emailVerificationToken: digestInvitationToken('token'),
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW)).resolves.toBe(true);
    expect(db.notificationOutbox.updateMany.mock.calls[0][0]).toMatchObject({
      where: { deliveryStatus: { in: ['SUBMITTING', 'SUBMISSION_UNKNOWN'] } },
      data: {
        status: 'SENT',
        deliveryStatus: 'CONFIRMED',
        lockExpiresAt: null,
        lockToken: null,
        submissionDeadlineAt: null,
      },
    });
    expect(db.notificationOutbox.updateMany.mock.calls.some((call: any[]) => (
      call[0]?.data?.status === 'PENDING'
    ))).toBe(false);
  });

  it('rejects legacy raw null-lifecycle tokens without treating stored state as a bearer', async () => {
    const current = user({
      emailVerificationToken: 'legacy-token',
      emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: null,
    });
    const db = tx({
      $executeRaw: vi.fn(),
      notificationOutbox: { findFirst: vi.fn(), updateMany: vi.fn() },
    });

    await expect(confirmInvitationInTransaction(db, current, 'legacy-token', NOW)).resolves.toBe(false);
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(db.$executeRaw).not.toHaveBeenCalled();
    expect(db.notificationOutbox.findFirst).not.toHaveBeenCalled();
    expect(db.notificationOutbox.updateMany).not.toHaveBeenCalled();
  });

  it('does not consume a token whose durable lifecycle is already expired', async () => {
    const current = user({
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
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
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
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
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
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
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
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
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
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
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
      emailVerificationInvitationId: 'invitation-1',
    });
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const db = tx({ notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null), updateMany } });
    await expect(confirmInvitationInTransaction(db, current, 'token', NOW))
      .rejects.toThrow('INVITATION_CORRELATION_MISSING');
  });

  it('propagates production confirmation correlation failure for transaction rollback', async () => {
    const current = user({
      emailVerificationToken: digestInvitationToken('token'), emailVerificationExpires: new Date(NOW.getTime() + 60_000),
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
      outboxId: undefined,
      version: null,
      status: 'EXPIRED', executionStatus: 'SENT', lastAttemptAt: NOW.toISOString(), submittedAt: NOW.toISOString(),
      nextRetryAt: null, resendAvailableAt: new Date(NOW.getTime() - 1).toISOString(), resendAllowed: true,
      quarantinedAt: null,
      reconciliationDecision: null,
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

  it('shows confirmed lifecycle truth after verification while retaining the complaint suppression marker', () => {
    const summary = getInvitationSummary(user({
      emailVerified: true,
      emailDeliveryComplaintAt: new Date(NOW.getTime() - 60_000),
    }), {
      status: 'SENT', deliveryStatus: 'CONFIRMED', invitationExpiresAt: new Date(NOW.getTime() + 60_000),
      lastAttemptAt: NOW, submittedAt: NOW, availableAt: NOW,
    }, NOW);

    expect(summary).toMatchObject({ status: 'CONFIRMED', resendAllowed: false });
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
      SUBMITTING: ['SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      SUBMISSION_UNKNOWN: ['SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      DEFERRED: ['SMTP_ACCEPTED', 'DEFERRED', 'PROVIDER_DELIVERED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      SMTP_ACCEPTED: ['SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      PROVIDER_DELIVERED: ['BOUNCED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED'],
      BOUNCED: ['CONFIRMED', 'EXPIRED'],
      DROPPED: ['CONFIRMED', 'EXPIRED'],
      COMPLAINED: ['CONFIRMED', 'EXPIRED'],
      CONFIRMED: ['CONFIRMED', 'COMPLAINED'],
      EXPIRED: ['EXPIRED', 'COMPLAINED'],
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
    expect(isAllowedInvitationDeliveryTransition('EXPIRED', 'COMPLAINED', NOW, new Date(NOW.getTime() - 1))).toBe(true);
    expect(isAllowedInvitationDeliveryTransition('CONFIRMED', 'COMPLAINED', NOW, new Date(NOW.getTime() - 1))).toBe(true);
  });
});
