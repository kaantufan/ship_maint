import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  buildInvitationToken,
  confirmInvitationInTransaction,
  digestInvitationToken,
  queueInvitationIntent,
} from '../../services/tenantAccessInvitationDelivery';
import {
  approveEvaluationRequest,
  createPendingEvaluation,
  reconcileSubscriptionLifecycles,
} from '../../services/subscriptionLifecycleService';
import { classifyMobileAccountAccess } from '../../services/mobileAccountAccessService';

// Opt-in only: the caller must provide a disposable PostgreSQL URL whose
// current worktree migrations are already applied. No local/global database
// is touched when the URL is absent.
const integrationUrl = process.env.NERYTH_AUTH_EMAIL_LIFECYCLE_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('auth/email lifecycle PostgreSQL contract (opt-in)', () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID();
  const companyId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const freeCompanyId = crypto.randomUUID();
  const freeUserId = crypto.randomUUID();
  const freeEmail = `free+${suffix}@example.test`;
  const email = `member+${suffix}@example.test`;

  beforeAll(async () => {
    client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await client.$executeRawUnsafe(
      'INSERT INTO "companies" ("id","name","subdomain","status","isActive","updatedAt") VALUES ($1,$2,$3,\'pending\',false,CURRENT_TIMESTAMP)',
      companyId,
      'Auth lifecycle test company',
      `auth-lifecycle-${suffix}`,
    );
    await client.$executeRawUnsafe(
      `INSERT INTO "users" ("id","email","passwordHash","name","role","status","isActive","companyId","updatedAt")
       VALUES ($1,$2,'self-registration-hash','Lifecycle User','ADMIN','PENDING',false,$3,CURRENT_TIMESTAMP)`,
      userId,
      email,
      companyId,
    );
    await client.$executeRawUnsafe(
      'INSERT INTO "companies" ("id","name","subdomain","status","isActive","updatedAt") VALUES ($1,$2,$3,\'pending\',false,CURRENT_TIMESTAMP)',
      freeCompanyId,
      'Free lifecycle test company',
      `free-lifecycle-${suffix}`,
    );
    await client.$executeRawUnsafe(
      `INSERT INTO "users" ("id","email","passwordHash","name","role","status","isActive","companyId","updatedAt")
       VALUES ($1,$2,'self-registration-hash','Free Owner','ADMIN','PENDING',false,$3,CURRENT_TIMESTAMP)`,
      freeUserId,
      freeEmail,
      freeCompanyId,
    );
    await client.$executeRawUnsafe(
      `INSERT INTO "admin_users" ("id","email","passwordHash","name","updatedAt")
       VALUES ($1,$2,'isolated-admin-fixture-hash','Lifecycle Platform Admin',CURRENT_TIMESTAMP)`,
      adminId,
      `reviewer+${suffix}@example.test`,
    );
  });

  afterAll(async () => {
    if (!client) return;
    for (const id of [companyId, freeCompanyId]) {
      await client.$executeRawUnsafe('DELETE FROM "notification_outbox" WHERE "companyId" = $1', id);
      await client.$executeRawUnsafe('DELETE FROM "users" WHERE "companyId" = $1', id);
      await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" = $1', id);
    }
    await client.$executeRawUnsafe('DELETE FROM "admin_users" WHERE "id" = $1', adminId);
    await client.$disconnect();
  });

  async function accountAccessAt(now: Date) {
    const [company, user] = await Promise.all([
      client.company.findUnique({
        where: { id: companyId },
        include: { subscription: true, selfServiceEnrollment: true },
      }),
      client.user.findUnique({ where: { id: userId } }),
    ]);
    if (!company || !user) throw new Error('Account access fixture disappeared');
    return classifyMobileAccountAccess({
      now, company, user,
      subscription: company.subscription,
      enrollment: company.selfServiceEnrollment,
    });
  }

  it('consumes a purpose-bound invitation once and starts a 30-day trial only after explicit admin approval', async () => {
    const now = new Date();
    const current = await client.user.findUnique({ where: { id: userId } });
    if (!current) throw new Error('Invitation lifecycle fixture user was not created');
    const queued = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const invitation = await queueInvitationIntent(tx, {
        companyId,
        user: current,
        now,
        mutation: {},
        enforceCooldown: false,
        reason: 'CREATE',
      });
      await createPendingEvaluation(tx, {
        companyId,
        ownerUserId: userId,
        emailHash: crypto.createHash('sha256').update(email).digest('hex'),
        termsVersion: '2026-11-14',
        privacyVersion: '2026-11-14',
        marketingConsent: false,
        now,
        enrollmentExpiresAt: invitation.expiresAt,
      });
      return invitation;
    });

    const stored = await client.user.findUnique({ where: { id: userId } });
    if (!stored) throw new Error('Invitation lifecycle fixture user disappeared');
    expect(stored.emailVerificationToken).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.emailVerificationToken).not.toContain(email);
    expect(stored.emailVerificationToken).not.toBe(
      buildInvitationToken({
        companyId,
        userId,
        invitationId: queued.invitationId,
        expiresAt: queued.expiresAt,
      }),
    );

    const rawToken = buildInvitationToken({
      companyId,
      userId,
      invitationId: queued.invitationId,
      expiresAt: queued.expiresAt,
    });
    expect(stored.emailVerificationToken).toBe(digestInvitationToken(rawToken));

    const pendingState = await client.company.findUnique({
      where: { id: companyId },
      select: {
        status: true,
        isActive: true,
        subscription: { select: { status: true, trialStartedAt: true, trialEndsAt: true } },
        selfServiceEnrollment: { select: { status: true, verifiedAt: true } },
      },
    });
    expect(pendingState).toEqual({
      status: 'pending',
      isActive: false,
      subscription: {
        status: 'PENDING_EMAIL_VERIFICATION',
        trialStartedAt: null,
        trialEndsAt: null,
      },
      selfServiceEnrollment: {
        status: 'PENDING_EMAIL_VERIFICATION',
        verifiedAt: null,
      },
    });

    expect(await accountAccessAt(now)).toMatchObject({ state: 'EMAIL_UNVERIFIED', mode: 'BLOCKED' });
    const enrollment = await client.selfServiceEnrollment.findFirst({
      where: { companyId, ownerUserId: userId },
      select: { id: true },
    });
    if (!enrollment) throw new Error('Evaluation lifecycle fixture enrollment was not created');
    await expect(client.$transaction((tx: Prisma.TransactionClient) => approveEvaluationRequest(tx, {
      enrollmentId: enrollment.id, adminId, now, trialDays: 30,
    }))).rejects.toThrow('EVALUATION_NOT_READY');

    const wrongToken = `${rawToken.slice(0, -1)}${rawToken.endsWith('a') ? 'b' : 'a'}`;
    const rejected = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during rejection');
      return confirmInvitationInTransaction(tx, locked, wrongToken, new Date());
    });
    expect(rejected).toBe(false);
    expect(await client.user.findUnique({
      where: { id: userId },
      select: { status: true, isActive: true, emailVerified: true, emailVerificationToken: true },
    })).toEqual({
      status: 'PENDING', isActive: false, emailVerified: false,
      emailVerificationToken: digestInvitationToken(rawToken),
    });
    expect(await client.subscriptionEvent.count({ where: { companyId } })).toBe(1);

    const verifiedAt = new Date();
    const verified = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during confirmation');
      return confirmInvitationInTransaction(tx, locked, rawToken, verifiedAt);
    });
    expect(verified).toBe(true);
    expect(await client.user.findUnique({
      where: { id: userId },
      select: {
        status: true, isActive: true, emailVerified: true,
        emailVerificationToken: true, emailVerificationExpires: true, emailVerificationInvitationId: true,
      },
    })).toEqual({
      status: 'PENDING', isActive: false, emailVerified: true,
      emailVerificationToken: null, emailVerificationExpires: null, emailVerificationInvitationId: null,
    });
    const awaitingApproval = await client.company.findUnique({
      where: { id: companyId },
      select: {
        status: true, isActive: true,
        subscriptionStartDate: true, subscriptionEndDate: true, trialEndsAt: true,
        subscription: {
          select: {
            status: true, version: true, startedAt: true,
            trialStartedAt: true, trialEndsAt: true, currentPeriodStart: true, currentPeriodEnd: true,
          },
        },
        selfServiceEnrollment: {
          select: {
            status: true, verifiedAt: true, reviewRequestedAt: true,
            completedAt: true, reviewedAt: true, reviewedByAdminId: true, approvedTrialDays: true,
          },
        },
      },
    });
    expect(awaitingApproval).toEqual({
      status: 'pending', isActive: false,
      subscriptionStartDate: null, subscriptionEndDate: null, trialEndsAt: null,
      subscription: {
        status: 'PENDING_ADMIN_APPROVAL', version: 2, startedAt: null,
        trialStartedAt: null, trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null,
      },
      selfServiceEnrollment: {
        status: 'PENDING_ADMIN_APPROVAL', verifiedAt, reviewRequestedAt: verifiedAt,
        completedAt: null, reviewedAt: null, reviewedByAdminId: null, approvedTrialDays: null,
      },
    });
    expect(await accountAccessAt(verifiedAt)).toMatchObject({ state: 'PENDING_ADMIN_APPROVAL', mode: 'BLOCKED' });
    const verificationEvents = await client.subscriptionEvent.findMany({
      where: { companyId },
      select: { type: true, reasonCode: true, dedupeKey: true },
    });
    expect(verificationEvents).toHaveLength(3);
    expect(verificationEvents).toEqual(expect.arrayContaining([
      { type: 'CREATED', reasonCode: 'SELF_SERVICE_ENROLLMENT_CREATED', dedupeKey: `enrollment-created:${userId}` },
      { type: 'EMAIL_VERIFIED', reasonCode: 'EMAIL_VERIFIED', dedupeKey: `email-verified:${queued.invitationId}` },
      {
        type: 'APPROVAL_REQUESTED', reasonCode: 'MANUAL_EVALUATION_APPROVAL_REQUIRED',
        dedupeKey: `email-verified:${queued.invitationId}:approval-requested`,
      },
    ]));
    const replayBeforeApproval = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared before approval replay');
      return confirmInvitationInTransaction(tx, locked, rawToken, verifiedAt);
    });
    expect(replayBeforeApproval).toBe(false);
    expect(await client.subscriptionEvent.count({ where: { companyId } })).toBe(3);
    expect(await client.notificationOutbox.count({ where: { companyId, eventType: 'EVALUATION_REVIEW_REQUEST' } })).toBe(1);

    // Use a later logical clock without waiting so verification cannot silently
    // consume any trial duration before the platform-admin decision.
    const approvedAt = new Date(verifiedAt.getTime() + 60_000);
    const trialEndsAt = new Date(approvedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
    const approval = await client.$transaction((tx: Prisma.TransactionClient) => approveEvaluationRequest(tx, {
      enrollmentId: enrollment.id, adminId, now: approvedAt, trialDays: 30,
    }));
    expect(approval.subscription.status).toBe('TRIALING');
    expect(await client.user.findUnique({
      where: { id: userId }, select: { status: true, isActive: true, emailVerified: true },
    })).toEqual({ status: 'APPROVED', isActive: true, emailVerified: true });
    // AUTHN-16: no set-password or reset evidence, so approval retired the sign-up hash.
    const approvedOwner = await client.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    expect(approvedOwner?.passwordHash).not.toBe('self-registration-hash');
    expect(await client.company.findUnique({
      where: { id: companyId },
      select: {
        status: true, isActive: true,
        subscriptionStartDate: true, subscriptionEndDate: true, trialEndsAt: true,
      },
    })).toEqual({
      status: 'trial', isActive: true,
      subscriptionStartDate: approvedAt, subscriptionEndDate: trialEndsAt, trialEndsAt,
    });
    const activatedLifecycle = await client.company.findUnique({
      where: { id: companyId },
      select: {
        subscription: {
          select: {
            status: true, trialStartedAt: true, trialEndsAt: true, version: true,
            currentPeriodStart: true, currentPeriodEnd: true,
          },
        },
        selfServiceEnrollment: {
          select: {
            status: true, verifiedAt: true, reviewRequestedAt: true, completedAt: true,
            reviewedAt: true, reviewedByAdminId: true, approvedTrialDays: true,
          },
        },
        subscriptionEvents: {
          select: { type: true, reasonCode: true, dedupeKey: true, actorType: true, actorId: true },
        },
      },
    });
    expect(activatedLifecycle?.subscription?.status).toBe('TRIALING');
    expect(activatedLifecycle?.subscription?.version).toBe(3);
    expect(activatedLifecycle?.subscription?.trialStartedAt).toEqual(approvedAt);
    expect(activatedLifecycle?.subscription?.trialEndsAt).toEqual(trialEndsAt);
    expect(activatedLifecycle?.subscription?.currentPeriodStart).toEqual(approvedAt);
    expect(activatedLifecycle?.subscription?.currentPeriodEnd).toEqual(trialEndsAt);
    expect(
      activatedLifecycle!.subscription!.trialEndsAt!.getTime()
      - activatedLifecycle!.subscription!.trialStartedAt!.getTime(),
    ).toBe(30 * 24 * 60 * 60 * 1000);
    expect(activatedLifecycle?.selfServiceEnrollment).toEqual({
      status: 'APPROVED', verifiedAt, reviewRequestedAt: verifiedAt,
      completedAt: approvedAt, reviewedAt: approvedAt, reviewedByAdminId: adminId, approvedTrialDays: 30,
    });
    expect(activatedLifecycle?.subscriptionEvents).toHaveLength(4);
    expect(activatedLifecycle?.subscriptionEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'CREATED', reasonCode: 'SELF_SERVICE_ENROLLMENT_CREATED', dedupeKey: `enrollment-created:${userId}`,
      }),
      expect.objectContaining({
        type: 'EMAIL_VERIFIED', reasonCode: 'EMAIL_VERIFIED', dedupeKey: `email-verified:${queued.invitationId}`,
      }),
      expect.objectContaining({
        type: 'APPROVAL_REQUESTED', reasonCode: 'MANUAL_EVALUATION_APPROVAL_REQUIRED',
        dedupeKey: `email-verified:${queued.invitationId}:approval-requested`,
      }),
      expect.objectContaining({
        type: 'APPROVED', reasonCode: 'MANUAL_EVALUATION_APPROVED', dedupeKey: `evaluation-approved:${enrollment.id}`,
        actorType: 'ADMIN', actorId: adminId,
      }),
    ]));
    expect(await accountAccessAt(approvedAt)).toMatchObject({ state: 'TRIAL', mode: 'FULL' });
    const replay = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during replay');
      return confirmInvitationInTransaction(tx, locked, rawToken, approvedAt);
    });
    expect(replay).toBe(false);
    expect(await client.subscriptionEvent.count({ where: { companyId } })).toBe(4);
    const approvalReplay = await client.$transaction((tx: Prisma.TransactionClient) => approveEvaluationRequest(tx, {
      enrollmentId: enrollment.id, adminId, now: new Date(approvedAt.getTime() + 60_000), trialDays: 30,
    }));
    expect(approvalReplay.replayed).toBe(true);
    expect(approvalReplay.subscription.version).toBe(3);
    expect(approvalReplay.subscription.trialStartedAt).toEqual(approvedAt);
    expect(approvalReplay.subscription.trialEndsAt).toEqual(trialEndsAt);
    expect(await client.subscriptionEvent.count({ where: { companyId } })).toBe(4);
    expect(await client.notificationOutbox.count({ where: { companyId, eventType: 'EVALUATION_REVIEW_REQUEST' } })).toBe(1);
  });
  it('activates an open sign-up Free tenant on verification: no approval, no review mail, never expires', async () => {
    const now = new Date();
    const current = await client.user.findUnique({ where: { id: freeUserId } });
    if (!current) throw new Error('Free lifecycle fixture user was not created');
    const queued = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const invitation = await queueInvitationIntent(tx, {
        companyId: freeCompanyId, user: current, now, mutation: {}, enforceCooldown: false, reason: 'CREATE',
      });
      await createPendingEvaluation(tx, {
        companyId: freeCompanyId,
        ownerUserId: freeUserId,
        emailHash: crypto.createHash('sha256').update(freeEmail).digest('hex'),
        termsVersion: '2026-11-14',
        privacyVersion: '2026-11-14',
        marketingConsent: false,
        now,
        enrollmentExpiresAt: invitation.expiresAt,
        planCode: 'free',
      });
      return invitation;
    });
    expect(await client.company.findUnique({
      where: { id: freeCompanyId }, select: { plan: true, maxUsers: true, maxFacilities: true, status: true },
    })).toEqual({ plan: 'free', maxUsers: 3, maxFacilities: 1, status: 'pending' });

    const rawToken = buildInvitationToken({
      companyId: freeCompanyId, userId: freeUserId, invitationId: queued.invitationId, expiresAt: queued.expiresAt,
    });
    const verifiedAt = new Date();
    const verify = () => client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: freeUserId } });
      if (!locked) throw new Error('Free lifecycle fixture user disappeared');
      return confirmInvitationInTransaction(tx, locked, rawToken, verifiedAt);
    });
    expect(await verify()).toBe(true);

    const activated = await client.company.findUnique({
      where: { id: freeCompanyId },
      select: {
        status: true, isActive: true, plan: true,
        subscriptionEndDate: true, trialEndsAt: true,
        subscription: {
          select: {
            status: true, source: true, trialStartedAt: true, trialEndsAt: true,
            currentPeriodStart: true, currentPeriodEnd: true,
          },
        },
        selfServiceEnrollment: {
          select: { status: true, reviewedByAdminId: true, approvedTrialDays: true, decisionReason: true },
        },
      },
    });
    expect(activated).toEqual({
      status: 'active', isActive: true, plan: 'free', subscriptionEndDate: null, trialEndsAt: null,
      subscription: {
        status: 'ACTIVE', source: 'SELF_SERVICE', trialStartedAt: null, trialEndsAt: null,
        currentPeriodStart: null, currentPeriodEnd: null,
      },
      selfServiceEnrollment: {
        status: 'APPROVED', reviewedByAdminId: null, approvedTrialDays: null, decisionReason: 'OPEN_SELF_REGISTRATION',
      },
    });
    expect(await client.user.findUnique({
      where: { id: freeUserId }, select: { status: true, isActive: true, emailVerified: true },
    })).toEqual({ status: 'APPROVED', isActive: true, emailVerified: true });
    expect(await client.notificationOutbox.count({
      where: { companyId: freeCompanyId, eventType: 'EVALUATION_REVIEW_REQUEST' },
    })).toBe(0);

    // A second click of the link is harmless: nothing changes.
    expect(await verify()).toBe(false);
    expect(await client.subscriptionEvent.count({ where: { companyId: freeCompanyId } })).toBe(2);

    // Mobile + web eligibility, now and years later; the hourly job leaves it alone.
    const freeAccessAt = async (at: Date) => {
      const [company, user] = await Promise.all([
        client.company.findUnique({
          where: { id: freeCompanyId }, include: { subscription: true, selfServiceEnrollment: true },
        }),
        client.user.findUnique({ where: { id: freeUserId } }),
      ]);
      if (!company || !user) throw new Error('Free access fixture disappeared');
      return classifyMobileAccountAccess({
        now: at, company, user, subscription: company.subscription, enrollment: company.selfServiceEnrollment,
      });
    };
    for (const months of [0, 1, 6, 36]) {
      const at = new Date(verifiedAt.getTime() + months * 31 * 24 * 60 * 60 * 1000 + 1000);
      expect(await freeAccessAt(at)).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
      await reconcileSubscriptionLifecycles(at, client);
      expect(await client.company.findUnique({
        where: { id: freeCompanyId }, select: { status: true, isActive: true, subscriptionEndDate: true },
      })).toEqual({ status: 'active', isActive: true, subscriptionEndDate: null });
    }
  });
});
