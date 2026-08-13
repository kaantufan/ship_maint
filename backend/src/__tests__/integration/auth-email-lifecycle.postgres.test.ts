import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma } from '@prisma/client';
import {
  buildInvitationToken,
  confirmInvitationInTransaction,
  digestInvitationToken,
  queueInvitationIntent,
} from '../../services/tenantAccessInvitationDelivery';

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
    const queued = await client.$transaction((tx: Prisma.TransactionClient) => queueInvitationIntent(tx, {
      companyId,
      user: current,
      now,
      mutation: {},
      enforceCooldown: false,
    }));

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

    const verified = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during confirmation');
      return confirmInvitationInTransaction(tx, locked, rawToken, new Date());
    });
    expect(verified).toBe(true);
    const activated = await client.user.findUnique({ where: { id: userId }, select: { status: true, emailVerified: true } });
    expect(activated).toEqual({ status: 'APPROVED', emailVerified: true });
    const company = await client.company.findUnique({ where: { id: companyId }, select: { status: true, isActive: true } });
    expect(company).toEqual({ status: 'active', isActive: true });
    const replay = await client.$transaction(async (tx: Prisma.TransactionClient) => {
      const locked = await tx.user.findUnique({ where: { id: userId } });
      if (!locked) throw new Error('Invitation lifecycle fixture user disappeared during replay');
      return confirmInvitationInTransaction(tx, locked, rawToken, new Date());
    });
    expect(replay).toBe(false);
  });
});
