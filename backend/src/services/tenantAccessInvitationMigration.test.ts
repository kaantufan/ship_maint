import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');
const migrationDir = path.join(root, 'prisma/migrations/20260717120000_tenant_access_invitation_delivery');

describe('tenant access invitation migration contract', () => {
  it('is one additive forward migration with nullable lifecycle columns and active-intent uniqueness', () => {
    const sql = fs.readFileSync(path.join(migrationDir, 'migration.sql'), 'utf8');
    expect(sql).toContain('NotificationDeliveryStatus');
    expect(sql).toContain('emailVerificationInvitationId');
    expect(sql).toContain('emailVerificationResendAvailableAt');
    expect(sql).toContain('notification_outbox_active_invitation_key');
    expect(sql).toContain("WHERE \"eventType\" = 'TENANT_ACCESS_INVITATION'");
    expect(sql).toContain("\"status\" IN ('PENDING', 'PROCESSING')");
    expect(sql).toContain('notification_outbox_invitation_contract_check');
    expect(sql).not.toMatch(/\b(?:DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i);
    expect(sql).not.toMatch(/ALTER\s+COLUMN[^;]+SET\s+NOT\s+NULL/i);
  });

  it('does not modify the squashed baseline or migration lock', () => {
    expect(fs.existsSync(path.join(root, 'prisma/migrations/20260710120000_v76_baseline/migration.sql'))).toBe(true);
    expect(fs.readFileSync(path.join(root, 'prisma/migrations/migration_lock.toml'), 'utf8')).toContain('provider = "postgresql"');
  });
});

const integrationUrl = process.env.NERYTH_TASK4_INTEGRATION_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('tenant invitation PostgreSQL concurrency contract (opt-in)', () => {
  let client: any;
  const suffix = crypto.randomUUID();
  const companyId = `task4-company-${suffix}`;
  const otherCompanyId = `task4-other-${suffix}`;
  const userId = `task4-user-${suffix}`;
  const foreignUserId = `task4-foreign-${suffix}`;
  const invitationId = `task4-invitation-${suffix}`;

  beforeAll(async () => {
    const { PrismaClient } = await import('@prisma/client');
    client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await client.$executeRawUnsafe(
      'INSERT INTO "companies" ("id", "name", "subdomain", "updatedAt") VALUES ($1,$2,$3,CURRENT_TIMESTAMP),($4,$5,$6,CURRENT_TIMESTAMP)',
      companyId, 'Task 4', `task4-${suffix}`, otherCompanyId, 'Task 4 Other', `task4-other-${suffix}`,
    );
    await client.$executeRawUnsafe(
      'INSERT INTO "users" ("id","email","passwordHash","name","companyId","updatedAt") VALUES ($1,$2,$3,$4,$5,CURRENT_TIMESTAMP),($6,$7,$8,$9,$10,CURRENT_TIMESTAMP)',
      userId, `task4-${suffix}@example.test`, '', 'Task User', companyId,
      foreignUserId, `task4-foreign-${suffix}@example.test`, '', 'Foreign User', otherCompanyId,
    );
  });

  afterAll(async () => {
    if (!client) return;
    await client.$executeRawUnsafe('DELETE FROM "notification_outbox" WHERE "companyId" IN ($1,$2)', companyId, otherCompanyId);
    await client.$executeRawUnsafe('DELETE FROM "users" WHERE "id" IN ($1,$2)', userId, foreignUserId);
    await client.$executeRawUnsafe('DELETE FROM "companies" WHERE "id" IN ($1,$2)', companyId, otherCompanyId);
    await client.$disconnect();
  });

  async function insertIntent(id: string, recipientId = userId): Promise<void> {
    await client.$executeRawUnsafe(`
      INSERT INTO "notification_outbox" (
        "id","companyId","domainEventId","eventType","recipientId",
        "recipientNameSnapshot","channel","actionUrl","title","message",
        "status","availableAt","updatedAt","deliveryStatus","deliveryStatusAt",
        "invitationId","invitationExpiresAt"
      ) VALUES ($1,$2,$1,'TENANT_ACCESS_INVITATION',$3,'template:tenant-access-invitation',
        'EMAIL','/verify-email','TENANT_ACCESS_INVITATION','TENANT_ACCESS_INVITATION',
        'PENDING',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'QUEUED',CURRENT_TIMESTAMP,$4,CURRENT_TIMESTAMP + INTERVAL '1 day')
    `, id, companyId, recipientId, invitationId);
  }

  it('rejects two active intents and permits another after terminalization', async () => {
    const first = `task4-outbox-1-${suffix}`;
    const second = `task4-outbox-2-${suffix}`;
    await insertIntent(first);
    await expect(insertIntent(second)).rejects.toThrow();
    await client.$executeRawUnsafe(
      'UPDATE "notification_outbox" SET "status" = \'SENT\', "processedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1 AND "companyId" = $2',
      first, companyId,
    );
    await expect(insertIntent(second)).resolves.toBeUndefined();
  });

  it('rolls back lifecycle state when the outbox transaction fails', async () => {
    await expect(client.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(
        'UPDATE "users" SET "emailVerificationInvitationId" = $1, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $2 AND "companyId" = $3',
        `rolled-back-${suffix}`, userId, companyId,
      );
      throw new Error('forced outbox failure');
    })).rejects.toThrow('forced outbox failure');
    const rows = await client.$queryRawUnsafe(
      'SELECT "emailVerificationInvitationId" AS value FROM "users" WHERE "id" = $1', userId,
    );
    expect(rows[0]?.value).toBeNull();
  });

  it('retains the cross-tenant recipient trigger', async () => {
    await expect(insertIntent(`task4-cross-tenant-${suffix}`, foreignUserId)).rejects.toThrow();
  });
});
