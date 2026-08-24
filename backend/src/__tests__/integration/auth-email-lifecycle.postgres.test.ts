import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  buildInvitationToken,
  confirmInvitationInTransaction,
  digestInvitationToken,
  queueInvitationIntent,
} from '../../services/tenantAccessInvitationDelivery';
import { createPendingEvaluation } from '../../services/subscriptionLifecycleService';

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
  const email = `member+${suffix}@example.test`;

  beforeAll(async () => {
    client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await client.$executeRawUnsafe(
      'INSERT INTO "companies" ("id","name","subdomain","status","updatedAt") VALUES ($1,$2,$3,\'pending\',CURRENT_TIMESTAMP)',
      companyId,
      'Auth lifecycle test company',
      `auth-lifecycle-${suffix}`,
    );
    await client.$executeRawUnsafe(
      `INSERT INTO "users" ("id","email","passwordHash","name","role","status","companyId","updatedAt")
       VALUES ($1,$2,'self-registration-hash','Lifecycle User','ADMIN','PENDING',$3,CURRENT_TIMESTAMP)`,
      userId,
      email,
      companyId,
    );
  });

  afterAll(async () => {
    if (!client) return;
    await client.$executeRawUnsafe('DELETE FROM "notification_outbox" WHERE "companyId" = $1', companyId);
    await client.$executeRawUnsafe('DELETE FROM "users" WHERE "companyId" = $1', companyId);
    await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" = $1', companyId);
    await client.$disconnect();
  });

  it('stores only a hashed, purpose-bound invitation and consumes it once', async () => {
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
      });
      await createPendingEvaluation(tx, {
        companyId,
        ownerUserId: userId,
        emailHash: crypto.createHash('sha256').update(email).digest('hex'),
        termsVersion: '2026-08-24',
        privacyVersion: '2026-08-24',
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
        subscription: { select: { status: true, trialStartedAt: true, trialEndsAt: true } },
        selfServiceEnrollment: { select: { status: true, verifiedAt: true } },
      },
    });
    expect(pendingState).toEqual({
      status: 'pending',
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

    const wrongToken = `${rawToken.slice(0, -1)}${rawToken.endsWith('a') ? 'b' : 'a'}`;
    const rejected = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during rejection');
      return confirmInvitationInTransaction(tx, locked, wrongToken, new Date());
    });
    expect(rejected).toBe(false);
    expect(await client.user.findUnique({
      where: { id: userId },
      select: { status: true, emailVerified: true },
    })).toEqual({ status: 'PENDING', emailVerified: false });

    const verified = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during confirmation');
      return confirmInvitationInTransaction(tx, locked, rawToken, new Date());
    });
    expect(verified).toBe(true);
    const activated = await client.user.findUnique({ where: { id: userId }, select: { status: true, emailVerified: true } });
    expect(activated).toEqual({ status: 'APPROVED', emailVerified: true });
    const company = await client.company.findUnique({ where: { id: companyId }, select: { status: true, isActive: true } });
    expect(company).toEqual({ status: 'trial', isActive: true });
    const activatedLifecycle = await client.company.findUnique({
      where: { id: companyId },
      select: {
        subscription: {
          select: {
            status: true,
            trialStartedAt: true,
            trialEndsAt: true,
            version: true,
          },
        },
        selfServiceEnrollment: {
          select: { status: true, verifiedAt: true, completedAt: true },
        },
        subscriptionEvents: {
          orderBy: { occurredAt: 'asc' },
          select: { type: true, reasonCode: true, dedupeKey: true },
        },
      },
    });
    expect(activatedLifecycle?.subscription?.status).toBe('TRIALING');
    expect(activatedLifecycle?.subscription?.version).toBe(2);
    expect(activatedLifecycle?.subscription?.trialStartedAt).toBeInstanceOf(Date);
    expect(activatedLifecycle?.subscription?.trialEndsAt).toBeInstanceOf(Date);
    expect(
      activatedLifecycle!.subscription!.trialEndsAt!.getTime()
      - activatedLifecycle!.subscription!.trialStartedAt!.getTime(),
    ).toBe(30 * 24 * 60 * 60 * 1000);
    expect(activatedLifecycle?.selfServiceEnrollment?.status).toBe('VERIFIED');
    expect(activatedLifecycle?.selfServiceEnrollment?.verifiedAt).toBeInstanceOf(Date);
    expect(activatedLifecycle?.selfServiceEnrollment?.completedAt).toBeInstanceOf(Date);
    expect(activatedLifecycle?.subscriptionEvents).toEqual([
      expect.objectContaining({
        type: 'CREATED',
        reasonCode: 'SELF_SERVICE_ENROLLMENT_CREATED',
        dedupeKey: `enrollment-created:${userId}`,
      }),
      expect.objectContaining({
        type: 'ACTIVATED',
        reasonCode: 'EMAIL_VERIFIED',
        dedupeKey: `email-verified:${queued.invitationId}`,
      }),
    ]);
    const replay = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during replay');
      return confirmInvitationInTransaction(tx, locked, rawToken, new Date());
    });
    expect(replay).toBe(false);
    expect(await client.subscriptionEvent.count({ where: { companyId } })).toBe(2);
  });
});
