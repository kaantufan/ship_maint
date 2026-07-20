import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  prepareSecurityAction,
  queuePasswordResetSecurityEvent,
  SECURITY_PASSWORD_RESET,
} from './securityEventOutboxService';

// This suite is intentionally opt-in: only point it at a disposable local
// PostgreSQL database whose schema was prepared for the current worktree.
const integrationUrl = process.env.NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('security event outbox PostgreSQL transaction contract (opt-in)', () => {
  let client: any;
  const suffix = crypto.randomUUID();
  const companyA = crypto.randomUUID();
  const companyB = crypto.randomUUID();
  const userA = crypto.randomUUID();
  const userB = crypto.randomUUID();

  beforeAll(async () => {
    const { PrismaClient } = await import('@prisma/client');
    client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await client.$executeRawUnsafe(
      'INSERT INTO "companies" ("id","name","subdomain","updatedAt") VALUES ($1,$2,$3,CURRENT_TIMESTAMP),($4,$5,$6,CURRENT_TIMESTAMP)',
      companyA, 'Security Outbox A', `security-outbox-a-${suffix}`,
      companyB, 'Security Outbox B', `security-outbox-b-${suffix}`,
    );
    await client.$executeRawUnsafe(
      `INSERT INTO "users" ("id","email","passwordHash","name","role","status","companyId","updatedAt")
       VALUES ($1,$2,'','Security User A','TECHNICIAN','APPROVED',$3,CURRENT_TIMESTAMP),
              ($4,$5,'','Security User B','TECHNICIAN','APPROVED',$6,CURRENT_TIMESTAMP)`,
      userA, `security-a-${suffix}@example.test`, companyA,
      userB, `security-b-${suffix}@example.test`, companyB,
    );
  });

  afterAll(async () => {
    if (!client) return;
    await client.$executeRawUnsafe(
      'DELETE FROM "notification_outbox" WHERE "companyId" IN ($1,$2)',
      companyA,
      companyB,
    );
    await client.$executeRawUnsafe('DELETE FROM "users" WHERE "companyId" IN ($1,$2)', companyA, companyB);
    await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" IN ($1,$2)', companyA, companyB);
    await client.$disconnect();
  });

  it('rolls back reset state when the matching outbox transaction cannot commit', async () => {
    const now = new Date();
    const action = prepareSecurityAction({
      purpose: 'password-reset',
      companyId: companyA,
      userId: userA,
      subjectId: userA,
      now,
    });

    await expect(client.$transaction(async (tx: any) => {
      await tx.user.update({
        where: { id: userA },
        data: { passwordResetToken: action.tokenDigest, passwordResetExpires: action.expiresAt },
      });
      await queuePasswordResetSecurityEvent(tx, {
        companyId: companyA,
        recipientId: userA,
        intentId: action.intentId,
        expiresAt: action.expiresAt,
        now,
      });
      // The typed producer's deterministic domain identity makes this exact
      // duplicate fail at the database uniqueness boundary.
      await queuePasswordResetSecurityEvent(tx, {
        companyId: companyA,
        recipientId: userA,
        intentId: action.intentId,
        expiresAt: action.expiresAt,
        now,
      });
    })).rejects.toMatchObject({ code: 'P2002' });

    const current = await client.user.findUnique({ where: { id: userA } });
    expect(current.passwordResetToken).toBeNull();
    expect(await client.notificationOutbox.count({
      where: { companyId: companyA, recipientId: userA, eventType: SECURITY_PASSWORD_RESET },
    })).toBe(0);
  });

  it('keeps identical typed intents isolated by tenant and persists no bearer material', async () => {
    const now = new Date();
    const sharedIntentId = crypto.randomUUID();
    for (const [companyId, userId] of [[companyA, userA], [companyB, userB]]) {
      const action = prepareSecurityAction({
        purpose: 'password-reset', companyId, userId, subjectId: userId,
        intentId: sharedIntentId, now,
      });
      await client.$transaction(async (tx: any) => {
        await tx.user.update({
          where: { id: userId },
          data: { passwordResetToken: action.tokenDigest, passwordResetExpires: action.expiresAt },
        });
        await queuePasswordResetSecurityEvent(tx, {
          companyId, recipientId: userId, intentId: action.intentId,
          expiresAt: action.expiresAt, now,
        });
      });
    }

    const rows = await client.notificationOutbox.findMany({
      where: { companyId: { in: [companyA, companyB] }, eventType: SECURITY_PASSWORD_RESET },
    });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row: any) => row.companyId))).toEqual(new Set([companyA, companyB]));
    expect(rows.every((row: any) => row.recipientEmailSnapshot === null && row.actionUrl === '/')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('?token=');
  });
});
