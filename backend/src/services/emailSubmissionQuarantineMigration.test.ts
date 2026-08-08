import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reconcileExpiredEmailSubmissions } from './emailSubmissionQuarantineService';

const backendRoot = path.resolve(__dirname, '../..');
const migrationPath = path.join(
  backendRoot,
  'prisma/migrations/20260719120000_email_submission_quarantine/migration.sql',
);
const hardeningMigrationPath = path.join(
  backendRoot,
  'prisma/migrations/20260719123000_email_submission_quarantine_hardening/migration.sql',
);
const schemaPath = path.join(backendRoot, 'prisma/schema.prisma');

const postgresOnly = process.env.NERYTH_EMAIL_QUARANTINE_POSTGRES_ONLY === 'NERYTH_GUARDED_RELEASE'
  && process.env.NODE_ENV === 'test'
  && process.env.NERYTH_GUARDED_TEST_NETWORK === 'NERYTH_DISPOSABLE_RELEASE'
  && Boolean(process.env.NERYTH_EMAIL_QUARANTINE_INTEGRATION_DATABASE_URL);

if (!postgresOnly) describe('email submission quarantine migration contract', () => {
  it('adds the complete durable state model and tenant-scoped indexes', () => {
    const schema = fs.readFileSync(schemaPath, 'utf8');
    expect(schema).toMatch(/enum NotificationOutboxStatus \{[\s\S]*QUARANTINED/);
    expect(schema).toMatch(/enum NotificationDeliveryStatus \{[\s\S]*SUBMITTING[\s\S]*SUBMISSION_UNKNOWN/);
    expect(schema).toMatch(/enum NotificationReconciliationDecision \{[\s\S]*RETRY_APPROVED[\s\S]*CANCELLED/);
    for (const field of [
      'submissionAttemptId',
      'submissionStartedAt',
      'submissionDeadlineAt',
      'transportMessageId',
      'quarantinedAt',
      'quarantineReason',
      'reconciledAt',
      'reconciledById',
      'reconciliationDecision',
      'reconciliationReasonCode',
    ]) {
      expect(schema).toContain(field);
    }
    expect(schema).toContain('notification_outbox_company_submission_attempt_key');
    expect(schema).toContain('notification_outbox_stale_submission_idx');
  });

  it('is forward-only, idempotent where safe, and never infers acceptance from providerMessageId', () => {
    const sql = fs.readFileSync(migrationPath, 'utf8');
    expect(sql).toContain("ADD VALUE IF NOT EXISTS 'QUARANTINED'");
    expect(sql).toContain("ADD VALUE IF NOT EXISTS 'SUBMITTING'");
    expect(sql).toContain("ADD VALUE IF NOT EXISTS 'SUBMISSION_UNKNOWN'");
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "submissionAttemptId"');
    expect(sql).toContain('notification_outbox_submitting_contract_check');
    expect(sql).toContain('notification_outbox_quarantine_contract_check');
    expect(sql).not.toMatch(/\b(?:DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i);

    const backfill = sql.match(/UPDATE "notification_outbox"\n[\s\S]*?WHERE "channel" = 'EMAIL'\n\s+AND "status" = 'PROCESSING';/)?.[0];
    expect(backfill).toBeTruthy();
    expect(backfill).toContain('"status" = \'QUARANTINED\'');
    expect(backfill).toContain('"deliveryStatus" = \'SUBMISSION_UNKNOWN\'');
    expect(backfill).not.toContain('providerMessageId');
    expect(backfill).not.toContain("'PENDING'");
    expect(backfill).not.toContain("'SENT'");
  });

  it('hardens null handling and replaces operator free text with allowlisted reason codes', () => {
    const sql = fs.readFileSync(hardeningMigrationPath, 'utf8');
    expect(sql).toContain('"deliveryStatus" IS NOT DISTINCT FROM \'SUBMISSION_UNKNOWN\'');
    expect(sql).toContain('notification_outbox_reconciliation_reason_code_check');
    expect(sql).toContain('"reconciliationDecision" IS NOT NULL');
    expect(sql).toContain('"reconciliationNote" IS NOT NULL');
    expect(sql).toContain('LEGACY_FREE_TEXT_REDACTED');
    expect(sql).toContain("COALESCE(\"metadata\", '{}'::jsonb) - 'reason'");
    expect(sql).toContain("RAISE EXCEPTION 'Non-email notification outbox rows cannot be quarantined'");
  });

  it('keeps quarantine active for invitation uniqueness, complaint cancellation, and expiry code', () => {
    const sql = fs.readFileSync(migrationPath, 'utf8');
    expect(sql).toMatch(/notification_outbox_active_invitation_key[\s\S]*"status" IN \('PENDING', 'PROCESSING', 'QUARANTINED'\)/);
    expect(sql).toMatch(/emailDeliveryComplaintAt[\s\S]*o\."status" = 'QUARANTINED'/);

    const outboxService = fs.readFileSync(
      path.join(backendRoot, 'src/services/notificationOutboxService.ts'),
      'utf8',
    );
    expect(outboxService).toMatch(/reconcileExpiredInvitationDeliveries[\s\S]*NotificationOutboxStatus\.QUARANTINED/);
    expect(outboxService).toContain('NotificationDeliveryStatus.SUBMISSION_UNKNOWN');
  });
});

const integrationUrl = process.env.NERYTH_EMAIL_QUARANTINE_INTEGRATION_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

integrationDescribe('email submission quarantine PostgreSQL concurrency contract (opt-in)', () => {
  let client: any;
  const suffix = crypto.randomUUID();
  const companyId = crypto.randomUUID();
  const outboxId = crypto.randomUUID();

  beforeAll(async () => {
    const { PrismaClient } = await import('@prisma/client');
    client = new PrismaClient({ datasources: { db: { url: integrationUrl } } });
    await client.$executeRawUnsafe(
      'INSERT INTO "companies" ("id","name","subdomain","updatedAt") VALUES ($1,$2,$3,CURRENT_TIMESTAMP)',
      companyId,
      'Email quarantine concurrency proof',
      `email-quarantine-${suffix}`,
    );
    await client.$executeRawUnsafe(`
      INSERT INTO "notification_outbox" (
        "id","companyId","domainEventId","eventType","recipientNameSnapshot",
        "channel","actionUrl","title","message","status","deliveryStatus",
        "attemptCount","lockExpiresAt","lockToken","submissionAttemptId",
        "submissionStartedAt","submissionDeadlineAt","transportMessageId"
      ) VALUES (
        $1,$2,$1,'GENERIC','proof','EMAIL','/proof','proof','proof',
        'PROCESSING','SUBMITTING',1,CURRENT_TIMESTAMP - INTERVAL '1 minute','proof-lock',
        $3,CURRENT_TIMESTAMP - INTERVAL '3 minutes',CURRENT_TIMESTAMP - INTERVAL '1 minute',
        '<proof@example.test>'
      )
    `, outboxId, companyId, crypto.randomUUID());
  });

  afterAll(async () => {
    if (!client) return;
    await client.notificationOutbox.deleteMany({ where: { id: outboxId, companyId } });
    await client.company.deleteMany({ where: { id: companyId } });
    await client.$disconnect();
  });

  it('allows concurrent reconcilers to produce exactly one quarantine transition', async () => {
    const now = new Date();
    const outcomes = await Promise.all([
      reconcileExpiredEmailSubmissions(client, companyId, now, 1),
      reconcileExpiredEmailSubmissions(client, companyId, now, 1),
    ]);
    expect(outcomes.sort()).toEqual([0, 1]);
    expect(await client.notificationOutbox.findFirst({ where: { id: outboxId, companyId } }))
      .toEqual(expect.objectContaining({
        status: 'QUARANTINED',
        deliveryStatus: 'SUBMISSION_UNKNOWN',
        lockExpiresAt: null,
        lockToken: null,
      }));
  });

  it('rejects a quarantined row whose delivery status is null', async () => {
    const invalidOutboxId = crypto.randomUUID();
    try {
      await expect(client.$executeRawUnsafe(`
        INSERT INTO "notification_outbox" (
          "id","companyId","domainEventId","eventType","recipientNameSnapshot",
          "channel","actionUrl","title","message","status","deliveryStatus",
          "attemptCount","quarantinedAt","quarantineReason"
        ) VALUES (
          $1,$2,$1,'GENERIC','proof','EMAIL','/proof','proof','proof',
          'QUARANTINED',NULL,1,CURRENT_TIMESTAMP,'EMAIL_SUBMISSION_RESULT_UNKNOWN'
        )
      `, invalidOutboxId, companyId)).rejects.toMatchObject({
        code: 'P2010',
        meta: expect.objectContaining({ code: '23514' }),
      });
    } finally {
      await client.notificationOutbox.deleteMany({ where: { id: invalidOutboxId, companyId } });
    }
  });

  it.each([
    ['RETRY_APPROVED', null],
    [null, 'PROVIDER_CONFIRMED_NOT_ACCEPTED'],
  ])('rejects an incomplete reconciliation decision/reason pair %#', async (decision, reasonCode) => {
    const invalidOutboxId = crypto.randomUUID();
    try {
      await expect(client.$executeRawUnsafe(`
        INSERT INTO "notification_outbox" (
          "id","companyId","domainEventId","eventType","recipientNameSnapshot",
          "channel","actionUrl","title","message","status","deliveryStatus",
          "attemptCount","reconciliationDecision","reconciliationNote"
        ) VALUES (
          $1,$2,$1,'GENERIC','proof','EMAIL','/proof','proof','proof',
          'DEAD_LETTER','SUBMISSION_UNKNOWN',1,
          $3::"NotificationReconciliationDecision",$4
        )
      `, invalidOutboxId, companyId, decision, reasonCode)).rejects.toMatchObject({
        code: 'P2010',
        meta: expect.objectContaining({ code: '23514' }),
      });
    } finally {
      await client.notificationOutbox.deleteMany({ where: { id: invalidOutboxId, companyId } });
    }
  });
});
