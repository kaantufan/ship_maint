import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const deliveryBoundaryMocks = vi.hoisted(() => {
  let correlationScope: { companyId: string; outboxId: string } | null = null;
  return {
    sendMail: vi.fn(async () => { throw new Error('SMTP must remain unreachable during recipient lock contention'); }),
    buildCorrelation: vi.fn((companyId: string, outboxId: string) => {
      correlationScope = { companyId, outboxId };
      return `${'a'.repeat(43)}.${'b'.repeat(43)}`;
    }),
    verifyCorrelation: vi.fn(() => correlationScope),
  };
});

vi.mock('../config/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/email')>()),
  buildEmailTransportMessageId: (value?: string) => value ? `<${value}@example.test>` : undefined,
  isEmailTransportProfileReady: () => true,
  sendMail: deliveryBoundaryMocks.sendMail,
}));
vi.mock('./emailDeliveryCorrelation', () => ({
  buildConfiguredEmailDeliveryCorrelation: deliveryBoundaryMocks.buildCorrelation,
  verifyEmailDeliveryCorrelation: deliveryBoundaryMocks.verifyCorrelation,
}));
vi.mock('./sendgridDeliverabilityMonitor', () => ({
  isSendGridInvitationSenderDisabled: vi.fn(async () => false),
  isSendGridInvitationSenderDisabledForSubmission: vi.fn(async () => false),
}));
import {
  confirmInvitationInTransaction,
  digestInvitationToken,
  processInvitationOutboxRow,
  queueInvitationIntent,
} from './tenantAccessInvitationDelivery';

const root = path.resolve(__dirname, '../..');
const migrationDir = path.join(root, 'prisma/migrations/20260717120000_tenant_access_invitation_delivery');
const complaintMigration = path.join(root, 'prisma/migrations/20260718132000_email_complaint_suppression/migration.sql');
const migrationRoot = path.join(root, 'prisma/migrations');
const sha256 = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const SAFE_PRODUCER_ERROR_NAMES = new Set(['HttpError', 'ConflictError']);
const SAFE_PRODUCER_ERROR_CODES = new Set(['INVITATION_ALREADY_QUEUED']);

function sanitizeProducerRejections(results: PromiseSettledResult<unknown>[]) {
  return results
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => {
      const reason = result.reason && typeof result.reason === 'object'
        ? result.reason as { name?: unknown; code?: unknown }
        : null;
      return {
        name: typeof reason?.name === 'string' && SAFE_PRODUCER_ERROR_NAMES.has(reason.name)
          ? reason.name
          : 'UnknownError',
        code: typeof reason?.code === 'string' && SAFE_PRODUCER_ERROR_CODES.has(reason.code)
          ? reason.code
          : null,
      };
    });
}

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
    expect(sql).toContain('notification_outbox_company_event_invitation_expiry_idx');
    expect(sql).not.toContain('AND "recipientId" IS NOT NULL');
    expect(sql).toContain('historical delivery evidence survives recipient deletion');
    const schema = fs.readFileSync(path.join(root, 'prisma/schema.prisma'), 'utf8');
    expect(schema).toMatch(/recipient\s+User\?.+onDelete:\s*SetNull/);
    expect(sql).not.toMatch(/\b(?:DROP\s+TABLE|TRUNCATE|DELETE\s+FROM)\b/i);
    expect(sql).not.toMatch(/ALTER\s+COLUMN[^;]+SET\s+NOT\s+NULL/i);
  });

  it('does not modify the squashed baseline or migration lock', () => {
    const baseline = path.join(migrationRoot, '20260710120000_v76_baseline/migration.sql');
    const lock = path.join(migrationRoot, 'migration_lock.toml');
    expect(sha256(baseline)).toBe('f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6');
    expect(sha256(lock)).toBe('99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900');
  });

  it('keeps exactly one Task 4 invitation lifecycle migration', () => {
    const task4 = fs.readdirSync(migrationRoot)
      .filter((name) => name.endsWith('_tenant_access_invitation_delivery'));
    expect(task4).toEqual(['20260717120000_tenant_access_invitation_delivery']);
  });

  it('redacts secrets, SQL, payloads, and failing rows from producer rejection diagnostics', () => {
    const markers = [
      'password=review-secret',
      'token=review-token',
      'payload={"private":true}',
      'SELECT * FROM users',
      'Failing row contains',
    ];
    const reason = Object.assign(new Error(markers.join(' | ')), {
      name: 'ConflictError',
      code: 'INVITATION_ALREADY_QUEUED',
      meta: { password: markers[0], payload: markers[2] },
      cause: new Error(markers[3]),
      stack: markers[4],
    });
    const safeDiagnostics = sanitizeProducerRejections([
      { status: 'rejected', reason },
      {
        status: 'rejected',
        reason: { name: `Error:${markers[0]}`, code: `CODE:${markers[1]}` },
      },
    ]);
    expect(safeDiagnostics).toEqual([
      { name: 'ConflictError', code: 'INVITATION_ALREADY_QUEUED' },
      { name: 'UnknownError', code: null },
    ]);
    const exposesRawReason = safeDiagnostics.some((diagnostic) => (
      Object.values(diagnostic).some((value: unknown) => value === reason)
    ));
    expect(exposesRawReason).toBe(false);
    const diagnostics = JSON.stringify(safeDiagnostics);

    for (const marker of markers) expect(diagnostics).not.toContain(marker);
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
  const confirmationUserId = `task4-confirm-${suffix}`;
  const confirmationToken = `task4-confirm-token-${suffix}`;
  const confirmationInvitationId = `task4-confirm-invitation-${suffix}`;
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
    await client.$executeRawUnsafe(
      `INSERT INTO "users" (
        "id","email","passwordHash","name","companyId","updatedAt",
        "emailVerificationToken","emailVerificationExpires","emailVerificationInvitationId"
      ) VALUES ($1,$2,$3,$4,$5,CURRENT_TIMESTAMP,$6,CURRENT_TIMESTAMP + INTERVAL '1 day',$7)`,
      confirmationUserId,
      `task4-confirm-${suffix}@example.test`,
      '',
      'Confirmation User',
      companyId,
      digestInvitationToken(confirmationToken),
      confirmationInvitationId,
    );
  });

  afterAll(async () => {
    if (!client) return;
    await client.$executeRawUnsafe('DELETE FROM "notification_outbox" WHERE "companyId" IN ($1,$2)', companyId, otherCompanyId);
    await client.$executeRawUnsafe(
      'DELETE FROM "users" WHERE "companyId" IN ($1,$2)',
      companyId,
      otherCompanyId,
    );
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
    await client.$executeRawUnsafe(
      'UPDATE "notification_outbox" SET "status" = \'SENT\', "processedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1 AND "companyId" = $2',
      second, companyId,
    );
  });

  it('serializes concurrent service-level invitation producers to one active intent', async () => {
    const runProducer = () => client.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "users" WHERE "id" = $1 AND "companyId" = $2 FOR UPDATE',
        userId,
        companyId,
      );
      const current = await tx.user.findFirst({ where: { id: userId, companyId } });
      return queueInvitationIntent(tx, {
        companyId,
        user: current,
        mutation: {},
        enforceCooldown: false,
        reason: 'RESEND',
      });
    });

    const results = await Promise.allSettled([runProducer(), runProducer()]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    const rejectionDetails = sanitizeProducerRejections(results);
    expect(fulfilled, `producer rejections: ${JSON.stringify(rejectionDetails)}`).toHaveLength(1);
    expect(rejected, `producer rejections: ${JSON.stringify(rejectionDetails)}`).toHaveLength(1);
    expect(rejectionDetails[0]?.code).toBe('INVITATION_ALREADY_QUEUED');
    const active = await client.notificationOutbox.count({
      where: {
        companyId,
        recipientId: userId,
        eventType: 'TENANT_ACCESS_INVITATION',
        status: { in: ['PENDING', 'PROCESSING'] },
      },
    });
    expect(active).toBe(1);
  });

  it('serializes a complaint write behind the recipient submission row lock', async () => {
    let releaseSubmission!: () => void;
    let notifyLocked!: () => void;
    const holdSubmission = new Promise<void>((resolve) => { releaseSubmission = resolve; });
    const locked = new Promise<void>((resolve) => { notifyLocked = resolve; });
    const submission = client.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "users" WHERE "id" = $1 AND "companyId" = $2 FOR UPDATE',
        userId,
        companyId,
      );
      notifyLocked();
      await holdSubmission;
    });
    await locked;

    let complaintCommitted = false;
    const complaint = client.$transaction(async (tx: any) => {
      await tx.user.updateMany({
        where: { id: userId, companyId },
        data: { emailDeliveryComplaintAt: new Date() },
      });
      complaintCommitted = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(complaintCommitted).toBe(false);
    releaseSubmission();
    await Promise.all([submission, complaint]);
    expect((await client.user.findFirst({ where: { id: userId } }))?.emailDeliveryComplaintAt).toBeInstanceOf(Date);
  });

  it('rolls back lifecycle state when the outbox transaction fails', async () => {
    const before = await client.$queryRawUnsafe(
      'SELECT "emailVerificationInvitationId" AS value FROM "users" WHERE "id" = $1', userId,
    );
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
    expect(rows[0]?.value).toBe(before[0]?.value);
  });

  it.each(['zero', 'error'])('rolls back actual confirmation after %s correlation', async (mode) => {
    await expect(client.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "users" WHERE "id" = $1 AND "companyId" = $2 FOR UPDATE',
        confirmationUserId,
        companyId,
      );
      const current = await tx.user.findFirst({
        where: { id: confirmationUserId, companyId },
      });
      const confirmationTx = mode === 'error'
        ? new Proxy(tx, {
            get(target, property, receiver) {
              if (property === '$executeRaw') {
                return async () => { throw new Error('forced correlation failure'); };
              }
              return Reflect.get(target, property, receiver);
            },
          })
        : tx;
      return confirmInvitationInTransaction(
        confirmationTx,
        current,
        confirmationToken,
        new Date(),
      );
    })).rejects.toThrow(mode === 'zero'
      ? 'INVITATION_CORRELATION_MISSING'
      : 'forced correlation failure');

    const persisted = await client.user.findFirst({
      where: { id: confirmationUserId, companyId },
      select: {
        emailVerified: true,
        emailVerificationToken: true,
        emailVerificationInvitationId: true,
      },
    });
    expect(persisted).toEqual({
      emailVerified: false,
      emailVerificationToken: digestInvitationToken(confirmationToken),
      emailVerificationInvitationId: confirmationInvitationId,
    });
  });

  it('retains the cross-tenant recipient trigger', async () => {
    await expect(insertIntent(`task4-cross-tenant-${suffix}`, foreignUserId)).rejects.toThrow();
  });

  it('backfills pre-marker complaints and cancels only unsent siblings in a disposable schema', async () => {
    const suppliedSchema = process.env.NERYTH_TASK4_COMPLAINT_SCHEMA || '';
    const schema = suppliedSchema || `task4_complaint_${crypto.randomUUID().replace(/-/g, '')}`;
    if (!/^task4_complaint_[a-f0-9]{24,32}$/.test(schema)) {
      throw new Error('Task 4 complaint scratch schema is invalid');
    }
    const migrationSql = fs.readFileSync(complaintMigration, 'utf8');
    try {
      if (!suppliedSchema) await client.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await client.$executeRawUnsafe(`
        CREATE TABLE "${schema}"."users" (
          "id" TEXT PRIMARY KEY,
          "companyId" TEXT NOT NULL
        )
      `);
      await client.$executeRawUnsafe(`
        CREATE TABLE "${schema}"."notification_outbox" (
          "id" TEXT PRIMARY KEY,
          "companyId" TEXT NOT NULL,
          "recipientId" TEXT,
          "eventType" TEXT NOT NULL,
          "channel" TEXT NOT NULL,
          "status" TEXT NOT NULL,
          "deliveryStatus" TEXT NOT NULL,
          "deliveryStatusAt" TIMESTAMP(3),
          "processedAt" TIMESTAMP(3),
          "lockExpiresAt" TIMESTAMP(3),
          "lockToken" TEXT,
          "lastError" TEXT,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await client.$executeRawUnsafe(`
        CREATE TABLE "${schema}"."email_delivery_events" (
          "companyId" TEXT NOT NULL,
          "outboxId" TEXT NOT NULL,
          "normalizedStatus" TEXT NOT NULL,
          "occurredAt" TIMESTAMP(3) NOT NULL,
          "disposition" TEXT NOT NULL
        )
      `);
      await client.$executeRawUnsafe(
        `INSERT INTO "${schema}"."users" ("id", "companyId") VALUES ('recipient', 'company')`,
      );
      await client.$executeRawUnsafe(`
        INSERT INTO "${schema}"."notification_outbox" (
          "id", "companyId", "recipientId", "eventType", "channel", "status",
          "deliveryStatus", "deliveryStatusAt", "lockExpiresAt", "lockToken"
        ) VALUES
          ('complained', 'company', 'recipient', 'TENANT_ACCESS_INVITATION', 'EMAIL', 'SENT', 'COMPLAINED', TIMESTAMP '2026-07-18 09:00:00', NULL, NULL),
          ('pending', 'company', 'recipient', 'TENANT_ACCESS_INVITATION', 'EMAIL', 'PENDING', 'QUEUED', TIMESTAMP '2026-07-18 09:01:00', TIMESTAMP '2026-07-18 10:00:00', 'pending-lock'),
          ('processing', 'company', 'recipient', 'TENANT_ACCESS_INVITATION', 'EMAIL', 'PROCESSING', 'DEFERRED', TIMESTAMP '2026-07-18 09:02:00', TIMESTAMP '2026-07-18 10:00:00', 'processing-lock'),
          ('sent', 'company', 'recipient', 'TENANT_ACCESS_INVITATION', 'EMAIL', 'SENT', 'SMTP_ACCEPTED', TIMESTAMP '2026-07-18 09:03:00', NULL, NULL),
          ('overwritten-expired', 'company', 'recipient', 'TENANT_ACCESS_INVITATION', 'EMAIL', 'SENT', 'EXPIRED', TIMESTAMP '2026-07-18 10:00:00', NULL, NULL)
      `);
      await client.$executeRawUnsafe(`
        INSERT INTO "${schema}"."email_delivery_events" (
          "companyId", "outboxId", "normalizedStatus", "occurredAt", "disposition"
        ) VALUES ('company', 'overwritten-expired', 'COMPLAINED', TIMESTAMP '2026-07-18 09:30:00', 'APPLIED')
      `);

      await client.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        for (const statement of migrationSql.split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) {
          await tx.$executeRawUnsafe(statement);
        }
      });

      const marker = await client.$queryRawUnsafe(
        `SELECT "emailDeliveryComplaintAt" FROM "${schema}"."users" WHERE "id" = 'recipient'`,
      );
      expect(marker[0]?.emailDeliveryComplaintAt?.toISOString()).toBe('2026-07-18T09:30:00.000Z');
      const rows = await client.$queryRawUnsafe(
        `SELECT "id", "status", "deliveryStatus", "deliveryStatusAt", "processedAt", "lockToken", "lastError"
           FROM "${schema}"."notification_outbox" ORDER BY "id"`,
      );
      expect(rows).toEqual([
        expect.objectContaining({ id: 'complained', status: 'SENT', deliveryStatus: 'COMPLAINED' }),
        expect.objectContaining({ id: 'overwritten-expired', status: 'SENT', deliveryStatus: 'EXPIRED' }),
        expect.objectContaining({ id: 'pending', status: 'DEAD_LETTER', deliveryStatus: 'DROPPED', lockToken: null, lastError: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' }),
        expect.objectContaining({ id: 'processing', status: 'DEAD_LETTER', deliveryStatus: 'DROPPED', lockToken: null, lastError: 'INVITATION_COMPLAINT_RECONSENT_REQUIRED' }),
        expect.objectContaining({ id: 'sent', status: 'SENT', deliveryStatus: 'SMTP_ACCEPTED' }),
      ]);
      const cancelled = rows.filter((row: any) => row.id === 'pending' || row.id === 'processing');
      for (const row of cancelled) {
        expect(row.deliveryStatusAt.getTime()).toBeGreaterThan(new Date('2026-07-18T09:30:00.000Z').getTime());
        expect(row.processedAt.getTime()).toBe(row.deliveryStatusAt.getTime());
      }
    } finally {
      if (suppliedSchema) {
        await client.$executeRawUnsafe(`DROP TABLE IF EXISTS "${schema}"."email_delivery_events" CASCADE`);
        await client.$executeRawUnsafe(`DROP TABLE IF EXISTS "${schema}"."notification_outbox" CASCADE`);
        await client.$executeRawUnsafe(`DROP TABLE IF EXISTS "${schema}"."users" CASCADE`);
      } else {
        await client.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      }
    }
  });

  it('bounds real recipient-row contention before SMTP submission', async () => {
    const contentionUserId = `task4-contention-user-${suffix}`;
    const contentionOutboxId = `task4-contention-outbox-${suffix}`;
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await client.$executeRawUnsafe(
      `INSERT INTO "users" (
        "id","email","passwordHash","name","companyId","status","updatedAt",
        "emailVerificationToken","emailVerificationExpires","emailVerificationInvitationId"
      ) VALUES ($1,$2,'','Contention User',$3,'PENDING',CURRENT_TIMESTAMP,'contention-token',$4,$5)`,
      contentionUserId,
      `task4-contention-${suffix}@example.test`,
      companyId,
      expiresAt,
      contentionOutboxId,
    );
    await client.$executeRawUnsafe(
      `INSERT INTO "notification_outbox" (
        "id","companyId","domainEventId","eventType","recipientId","recipientNameSnapshot",
        "channel","actionUrl","title","message","status","attemptCount","availableAt","updatedAt",
        "lockExpiresAt","lockToken","deliveryStatus","deliveryStatusAt","invitationId","invitationExpiresAt"
      ) VALUES ($1,$2,$1,'TENANT_ACCESS_INVITATION',$3,'template:tenant-access-invitation',
        'EMAIL','/verify-email','TENANT_ACCESS_INVITATION','TENANT_ACCESS_INVITATION','PROCESSING',1,
        CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP + INTERVAL '2 minutes','contention-lock',
        'QUEUED',CURRENT_TIMESTAMP,$1,$4)`,
      contentionOutboxId,
      companyId,
      contentionUserId,
      expiresAt,
    );

    const adapt = (db: any) => ({
      $executeRaw: db.$executeRaw?.bind(db),
      $executeRawUnsafe: db.$executeRawUnsafe?.bind(db),
      $queryRaw: db.$queryRaw?.bind(db),
      user: {
        findFirst: ({ where, ...args }: any) => {
          const safeWhere = { ...where };
          delete safeWhere._includeDeleted;
          return db.user.findFirst({ ...args, where: safeWhere });
        },
      },
      notificationOutbox: {
        updateMany: db.notificationOutbox.updateMany.bind(db.notificationOutbox),
      },
    });
    const serviceDb = {
      ...adapt(client),
      $transaction: (run: any, options: any) => client.$transaction(
        (tx: any) => run(adapt(tx)),
        options,
      ),
    };

    let notifyLocked!: () => void;
    let releaseHolder!: () => void;
    const locked = new Promise<void>((resolve) => { notifyLocked = resolve; });
    const release = new Promise<void>((resolve) => { releaseHolder = resolve; });
    const holder = client.$transaction(async (tx: any) => {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "users" WHERE "id" = $1 AND "companyId" = $2 FOR UPDATE',
        contentionUserId,
        companyId,
      );
      notifyLocked();
      await release;
    }, { timeout: 15_000 });
    await locked;

    const startedAt = Date.now();
    const outcome = await processInvitationOutboxRow(serviceDb, {
      id: contentionOutboxId,
      companyId,
      domainEventId: contentionOutboxId,
      eventType: 'TENANT_ACCESS_INVITATION',
      recipientId: contentionUserId,
      channel: 'EMAIL',
      status: 'PROCESSING',
      attemptCount: 1,
      lockToken: 'contention-lock',
      invitationId: contentionOutboxId,
      invitationExpiresAt: expiresAt,
      deliveryStatus: 'QUEUED',
    }, new Date());
    const elapsedMs = Date.now() - startedAt;
    releaseHolder();
    await holder;

    // The recipient lock timed out before SMTP, so the durable SUBMITTING
    // marker can be safely disarmed and retried with backoff.
    expect(outcome).toBe('retry');
    expect(elapsedMs).toBeGreaterThanOrEqual(4_500);
    expect(elapsedMs).toBeLessThan(8_000);
    expect(deliveryBoundaryMocks.sendMail).not.toHaveBeenCalled();
    expect((await client.notificationOutbox.findFirst({
      where: { id: contentionOutboxId, companyId },
    }))).toEqual(expect.objectContaining({
      status: 'PENDING',
      deliveryStatus: 'DEFERRED',
      submissionDeadlineAt: null,
      lastError: 'INVITATION_RECIPIENT_LOCK_UNAVAILABLE',
    }));

    await client.notificationOutbox.deleteMany({ where: { id: contentionOutboxId, companyId } });
    await client.user.deleteMany({ where: { id: contentionUserId, companyId } });
  }, 10_000);
});
