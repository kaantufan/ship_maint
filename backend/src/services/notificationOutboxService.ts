import crypto from 'node:crypto';
import { Prisma, NotificationOutboxChannel, NotificationOutboxStatus } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { sendMail } from '../config/email';
import { renderEmailTemplate } from '../templates/emailTemplates';
import { passwordResetTokenDigest, sendPasswordResetEmail } from './emailService';
import { sendSSEToUser } from '../routes/notificationStream';
import logger from '../config/logger';
import {
  defaultProcurementChannelEnabled,
  getProcurementNotificationPolicy,
} from './procurementNotificationPolicy';

export const NOTIFICATION_OUTBOX_LEASE_MS = 60_000;
export const NOTIFICATION_OUTBOX_MAX_ATTEMPTS = 5;
export const NOTIFICATION_OUTBOX_BATCH_SIZE = 100;

type OutboxRow = {
  id: string;
  companyId: string;
  facilityId: string | null;
  eventType: string;
  recipientId: string | null;
  recipientNameSnapshot: string;
  recipientEmailSnapshot: string | null;
  channel: NotificationOutboxChannel;
  actionUrl: string;
  title: string;
  message: string;
  payload: unknown;
  status: NotificationOutboxStatus;
  attemptCount: number;
  availableAt: Date;
  lockExpiresAt: Date | null;
  lockToken?: string | null;
};

type ClaimedOutboxRow = OutboxRow & { lockToken: string };

function validActionUrl(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  return !Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function backoff(attempt: number): Date {
  // 5s, 30s, 5m, 30m; capped so a bad event cannot create an unbounded queue.
  const seconds = Math.min(30 * 60, 5 * Math.pow(6, Math.max(0, attempt - 1)));
  return new Date(Date.now() + seconds * 1000);
}

async function claimRows(
  db: TenantPrismaClient,
  companyId: string,
  limit: number,
  now = new Date(),
): Promise<ClaimedOutboxRow[]> {
  const leaseExpiresAt = new Date(now.getTime() + NOTIFICATION_OUTBOX_LEASE_MS);
  const lockToken = crypto.randomUUID();
  return db.$transaction(async (tx: any) => {
    let rows: OutboxRow[] = [];
    if (typeof tx.$queryRaw === 'function') {
      rows = (await tx.$queryRaw(Prisma.sql`
        SELECT "id", "companyId", "facilityId", "eventType", "recipientId",
               "recipientNameSnapshot", "recipientEmailSnapshot", "channel",
               "actionUrl", "title", "message", "payload", "status",
               "attemptCount", "availableAt", "lockExpiresAt", "lockToken"
          FROM "notification_outbox"
         WHERE "companyId" = ${companyId}
           AND (
             ("status" = 'PENDING' AND "availableAt" <= CURRENT_TIMESTAMP)
             OR ("status" = 'PROCESSING' AND "lockExpiresAt" <= CURRENT_TIMESTAMP)
           )
         ORDER BY "availableAt" ASC, "createdAt" ASC, "id" ASC
         LIMIT ${Math.max(1, Math.min(limit, NOTIFICATION_OUTBOX_BATCH_SIZE))}
         FOR UPDATE SKIP LOCKED
      `)) as OutboxRow[];
    } else if (typeof tx.notificationOutbox?.findMany === 'function') {
      // Test doubles and older Prisma clients do not expose $queryRaw on a
      // transaction proxy. Production always uses the locking query above.
      rows = await tx.notificationOutbox.findMany({
        where: {
          companyId,
          OR: [
            { status: NotificationOutboxStatus.PENDING, availableAt: { lte: now } },
            { status: NotificationOutboxStatus.PROCESSING, lockExpiresAt: { lte: now } },
          ],
        },
        orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: Math.max(1, Math.min(limit, NOTIFICATION_OUTBOX_BATCH_SIZE)),
      });
    }
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    if (typeof tx.$executeRaw === 'function') {
      // DateTime columns in the legacy schema are timestamp-without-time-zone
      // and database defaults use the session timezone. Keep lease clocks in
      // the database clock domain instead of comparing a UTC JS Date to a
      // local timestamp (which would make every fresh row look future-dated).
      await tx.$executeRaw(Prisma.sql`
        UPDATE "notification_outbox"
           SET "status" = 'PROCESSING',
               "lockExpiresAt" = CURRENT_TIMESTAMP + (${NOTIFICATION_OUTBOX_LEASE_MS} * INTERVAL '1 millisecond'),
               "lockToken" = ${lockToken},
               "attemptCount" = "attemptCount" + 1,
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "companyId" = ${companyId}
           AND "id" IN (${Prisma.join(ids)})
           AND "status" IN ('PENDING', 'PROCESSING')
      `);
    } else {
      await tx.notificationOutbox.updateMany({
        where: { companyId, id: { in: ids }, status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.PROCESSING] } },
        data: {
          status: NotificationOutboxStatus.PROCESSING,
          lockExpiresAt: leaseExpiresAt,
          lockToken,
          attemptCount: { increment: 1 },
        },
      });
    }
    return rows.map((row) => ({ ...row, status: NotificationOutboxStatus.PROCESSING, lockExpiresAt: leaseExpiresAt, lockToken, attemptCount: row.attemptCount + 1 }));
  });
}

/** Exposed for the concurrency rehearsal; production callers normally use drainNotificationOutbox. */
export const claimNotificationOutboxRows = claimRows;

export async function renewNotificationOutboxLease(
  db: TenantPrismaClient,
  row: Pick<ClaimedOutboxRow, 'id' | 'companyId' | 'lockToken'>,
  now = new Date(),
): Promise<boolean> {
  if (typeof (db as any).$executeRaw === 'function') {
    const result = await (db as any).$executeRaw(Prisma.sql`
      UPDATE "notification_outbox"
         SET "lockExpiresAt" = CURRENT_TIMESTAMP + (${NOTIFICATION_OUTBOX_LEASE_MS} * INTERVAL '1 millisecond'),
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${row.id}
         AND "companyId" = ${row.companyId}
         AND "status" = 'PROCESSING'
         AND "lockToken" = ${row.lockToken}
    `);
    return Number(result) === 1;
  }
  const result = await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data: { lockExpiresAt: new Date(now.getTime() + NOTIFICATION_OUTBOX_LEASE_MS) },
  });
  return result.count === 1;
}

async function preferenceEnabled(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  policyType: string,
): Promise<boolean> {
  if (!row.recipientId) return false;
  if (typeof db.notificationPreference?.findFirst !== 'function') {
    return defaultProcurementChannelEnabled(row.channel);
  }
  const preference = await db.notificationPreference.findFirst({
    where: { companyId: row.companyId, userId: row.recipientId, channel: row.channel, type: policyType },
    select: { enabled: true },
  });
  return preference?.enabled ?? defaultProcurementChannelEnabled(row.channel);
}

async function markSent(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  options: { scrubPayload?: boolean } = {},
): Promise<void> {
  await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data: {
      status: NotificationOutboxStatus.SENT,
      processedAt: new Date(),
      lockExpiresAt: null,
      lockToken: null,
      lastError: null,
      ...(options.scrubPayload ? { payload: {} } : {}),
    },
  });
}

async function markFailure(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  error: unknown,
  options: { scrubTerminalPayload?: boolean } = {},
): Promise<void> {
  const message = String(error instanceof Error ? error.message : error).slice(0, 2000);
  const dead = row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS;
  const data: any = {
      status: dead ? NotificationOutboxStatus.DEAD_LETTER : NotificationOutboxStatus.PENDING,
      processedAt: dead ? new Date() : null,
      lockExpiresAt: null,
      lockToken: null,
      lastError: message,
      ...(dead && options.scrubTerminalPayload ? { payload: {} } : {}),
    };
  await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data,
  });
  if (!dead && typeof (db as any).$executeRaw === 'function') {
    const delaySeconds = Math.min(30 * 60, 5 * Math.pow(6, Math.max(0, row.attemptCount - 1)));
    await (db as any).$executeRaw(Prisma.sql`
      UPDATE "notification_outbox"
         SET "availableAt" = CURRENT_TIMESTAMP + (${delaySeconds} * INTERVAL '1 second'),
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${row.id} AND "companyId" = ${row.companyId}
    `);
  } else if (!dead) {
    await db.notificationOutbox.updateMany({
      where: { id: row.id, companyId: row.companyId },
      data: { availableAt: backoff(row.attemptCount) },
    });
  }
}

async function markDead(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  reason: string,
  options: { scrubPayload?: boolean } = {},
): Promise<void> {
  await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data: {
      status: NotificationOutboxStatus.DEAD_LETTER,
      processedAt: new Date(),
      lockExpiresAt: null,
      lockToken: null,
      lastError: reason.slice(0, 2000),
      ...(options.scrubPayload ? { payload: {} } : {}),
    },
  });
}

async function deliverInApp(db: TenantPrismaClient, row: ClaimedOutboxRow, notificationType: string): Promise<void> {
  if (!row.recipientId) throw new Error('NOTIFICATION_RECIPIENT_MISSING');
  const metadata = {
    ...(row.facilityId ? { facilityId: row.facilityId } : {}),
    actionUrl: row.actionUrl,
    outboxId: row.id,
    eventType: row.eventType,
    ...(row.payload && typeof row.payload === 'object' ? row.payload : {}),
  };
  const notification = await db.notification.upsert({
    where: { companyId_outboxId: { companyId: row.companyId, outboxId: row.id } },
    update: { userId: row.recipientId, type: notificationType as any, title: row.title, message: row.message, metadata, isRead: false },
    create: { outboxId: row.id, userId: row.recipientId, companyId: row.companyId, type: notificationType as any, title: row.title, message: row.message, metadata },
  });
  // SSE is explicitly best effort; durable in-app persistence is complete
  // before this call and must never be rolled back by a dead client.
  try {
    sendSSEToUser(row.recipientId, { type: 'notification', data: { id: notification.id, title: row.title, message: row.message, notificationType: row.eventType, actionUrl: row.actionUrl, createdAt: notification.createdAt } });
  } catch (error) {
    logger.debug('Notification SSE delivery skipped', { outboxId: row.id, error });
  }
}

async function deliverEmail(row: ClaimedOutboxRow, policyType: string): Promise<void> {
  if (!row.recipientEmailSnapshot) throw new Error('NOTIFICATION_EMAIL_MISSING');
  const rendered = renderEmailTemplate('PROCUREMENT_EVENT', {
    title: row.title,
    message: row.message,
    actionUrl: row.actionUrl,
    eventType: policyType,
    payload: row.payload,
  });
  const sent = await sendMail({ to: row.recipientEmailSnapshot, subject: rendered.subject, html: rendered.html, text: rendered.text });
  if (!sent) throw new Error('NOTIFICATION_EMAIL_PROVIDER_FAILED');
}

function passwordResetPayload(row: ClaimedOutboxRow): { tokenDigest: string; expiresAt: Date } | null {
  if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) return null;
  const payload = row.payload as Record<string, unknown>;
  const tokenDigest = typeof payload.resetTokenDigest === 'string' ? payload.resetTokenDigest : '';
  const expiresAt = new Date(typeof payload.resetExpiresAt === 'string' ? payload.resetExpiresAt : '');
  if (!/^[a-f0-9]{64}$/.test(tokenDigest) || !Number.isFinite(expiresAt.getTime())) return null;
  return { tokenDigest, expiresAt };
}

async function currentPasswordResetCredential(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  payload: { tokenDigest: string; expiresAt: Date },
): Promise<string | null> {
  const current = await db.user.findFirst({
    where: {
      id: row.recipientId!,
      companyId: row.companyId,
    },
    select: {
      email: true,
      isActive: true,
      passwordResetToken: true,
      passwordResetExpires: true,
      updatedAt: true,
    },
  });
  if (
    !current?.passwordResetToken
    || !current.passwordResetExpires
    || current.passwordResetExpires.getTime() !== payload.expiresAt.getTime()
    || passwordResetTokenDigest(current.passwordResetToken) !== payload.tokenDigest
  ) return null;

  if (
    !current.isActive
    || current.email !== row.recipientEmailSnapshot
    || payload.expiresAt <= new Date()
  ) {
    // Clear only the credential generation represented by this outbox row.
    // If another reset won the race, the exact token+expiry CAS preserves it.
    await db.user.updateMany({
      where: {
        id: row.recipientId!,
        companyId: row.companyId,
        email: current.email,
        isActive: current.isActive,
        passwordResetToken: current.passwordResetToken,
        passwordResetExpires: current.passwordResetExpires,
        updatedAt: current.updatedAt,
      },
      // Reset-delivery metadata is outside the authorization fingerprint.
      data: {
        passwordResetToken: null,
        passwordResetExpires: null,
        updatedAt: current.updatedAt,
      },
    });
    return null;
  }
  return current.passwordResetToken;
}

async function processPasswordResetOutboxRow(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
): Promise<'sent' | 'dead' | 'retry'> {
  if (
    row.channel !== NotificationOutboxChannel.EMAIL
    || row.actionUrl !== '/reset-password'
    || !row.recipientId
    || !row.recipientEmailSnapshot
  ) {
    await markDead(db, row, 'INVALID_PASSWORD_RESET_OUTBOX', { scrubPayload: true });
    return 'dead';
  }
  const payload = passwordResetPayload(row);
  if (!payload) {
    await markDead(db, row, 'INVALID_PASSWORD_RESET_PAYLOAD', { scrubPayload: true });
    return 'dead';
  }
  if (!(await renewNotificationOutboxLease(db, row))) return 'retry';

  // Read the bearer credential only from the user row. The outbox stores a
  // one-way digest so backups/dead-letter inspection cannot recover the link.
  const token = await currentPasswordResetCredential(db, row, payload);
  if (!token) {
    await markDead(db, row, 'PASSWORD_RESET_CREDENTIAL_SUPERSEDED', { scrubPayload: true });
    return 'dead';
  }

  try {
    // SMTP and the database cannot share an atomic commit. Re-check as close as
    // possible to the provider call; a concurrent newer request invalidates
    // this token in the user row and makes any old email fail closed.
    if (!(await renewNotificationOutboxLease(db, row))) return 'retry';
    if ((await currentPasswordResetCredential(db, row, payload)) !== token) {
      await markDead(db, row, 'PASSWORD_RESET_CREDENTIAL_SUPERSEDED', { scrubPayload: true });
      return 'dead';
    }
    const delivered = await sendPasswordResetEmail(
      row.recipientEmailSnapshot,
      token,
      row.recipientNameSnapshot,
    );
    if (!delivered) throw new Error('PASSWORD_RESET_EMAIL_PROVIDER_FAILED');

    // Honest at-least-once boundary: a crash after SMTP accepts the message but
    // before SENT is committed may send the same still-valid token again. We do
    // not revoke it after a possible send, because that would turn a delivered
    // link into a denial of service. Supersession always invalidates it instead.
    if ((await currentPasswordResetCredential(db, row, payload)) !== token) {
      await markDead(db, row, 'PASSWORD_RESET_CREDENTIAL_SUPERSEDED_DURING_DELIVERY', { scrubPayload: true });
      return 'dead';
    }
    await markSent(db, row, { scrubPayload: true });
    return 'sent';
  } catch {
    // Never persist or log a provider error that could echo the credential.
    await markFailure(
      db,
      row,
      new Error('PASSWORD_RESET_EMAIL_PROVIDER_FAILED'),
      { scrubTerminalPayload: true },
    );
    return row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS ? 'dead' : 'retry';
  }
}

export async function processNotificationOutboxRow(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
): Promise<'sent' | 'dead' | 'retry'> {
  if (row.eventType === 'PASSWORD_RESET') {
    return processPasswordResetOutboxRow(db, row);
  }
  const policy = getProcurementNotificationPolicy(row.eventType);
  if (!policy) {
    await markDead(db, row, `UNKNOWN_NOTIFICATION_EVENT:${row.eventType}`);
    return 'dead';
  }
  if (!validActionUrl(row.actionUrl)) {
    await markDead(db, row, 'INVALID_NOTIFICATION_ACTION_URL');
    return 'dead';
  }
  if (!(await renewNotificationOutboxLease(db, row))) return 'retry';
  if (!(await preferenceEnabled(db, row, policy.preferenceType))) {
    await markSent(db, row);
    return 'sent';
  }
  try {
    if (row.channel === NotificationOutboxChannel.IN_APP) {
      await deliverInApp(db, row, policy.notificationType);
    } else {
      await deliverEmail(row, policy.preferenceType);
    }
    await markSent(db, row);
    return 'sent';
  } catch (error) {
    await markFailure(db, row, error);
    return row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS ? 'dead' : 'retry';
  }
}

export async function drainNotificationOutbox(
  companyId?: string,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<{ claimed: number; sent: number; retried: number; dead: number }> {
  const companies = companyId
    ? [{ id: companyId }]
    : await prisma.company.findMany({ select: { id: true } });
  const totals = { claimed: 0, sent: 0, retried: 0, dead: 0 };
  const maxBatches = Math.max(1, Math.min(options.maxBatches ?? 10, 100));
  for (const company of companies) {
    const db = getTenantPrisma(company.id);
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const rows = await claimRows(db, company.id, options.batchSize ?? NOTIFICATION_OUTBOX_BATCH_SIZE);
      if (rows.length === 0) break;
      totals.claimed += rows.length;
      for (const row of rows) {
        const outcome = await processNotificationOutboxRow(db, row);
        if (outcome === 'sent') totals.sent += 1;
        else if (outcome === 'dead') totals.dead += 1;
        else totals.retried += 1;
      }
      if (rows.length < (options.batchSize ?? NOTIFICATION_OUTBOX_BATCH_SIZE)) break;
    }
  }
  return totals;
}

export async function replayNotificationOutbox(
  db: TenantPrismaClient,
  companyId: string,
  outboxId: string,
): Promise<boolean> {
  const result = await db.notificationOutbox.updateMany({
    where: { id: outboxId, companyId, status: NotificationOutboxStatus.DEAD_LETTER },
    data: { status: NotificationOutboxStatus.PENDING, availableAt: new Date(), processedAt: null, lockExpiresAt: null, lockToken: null, lastError: null, attemptCount: 0 },
  });
  return result.count === 1;
}
