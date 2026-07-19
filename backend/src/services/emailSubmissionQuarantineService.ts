import crypto from 'node:crypto';
import {
  NotificationDeliveryStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
  Prisma,
} from '@prisma/client';
import { buildEmailTransportMessageId, type EmailTransportProfile } from '../config/email';
import type { TenantPrismaClient } from '../config/tenantPrisma';

export const EMAIL_SUBMISSION_DEADLINE_MS = 120_000;
export const EMAIL_SUBMISSION_RECONCILE_BATCH_SIZE = 100;

export interface ClaimedEmailOutboxIdentity {
  id: string;
  companyId: string;
  channel: NotificationOutboxChannel | string;
  lockToken: string;
  domainEventId: string;
}

export interface ArmedEmailSubmission {
  attemptId: string;
  startedAt: Date;
  deadlineAt: Date;
  transportMessageId: string;
  transportCorrelationId: string;
}

export async function armEmailSubmission(
  db: TenantPrismaClient | any,
  row: ClaimedEmailOutboxIdentity,
  now: Date,
  transportCorrelationId: string,
  transportProfile: EmailTransportProfile = 'default',
): Promise<ArmedEmailSubmission | null> {
  if (row.channel !== NotificationOutboxChannel.EMAIL) return null;
  const attemptId = crypto.randomUUID();
  const transportMessageId = buildEmailTransportMessageId(transportCorrelationId, transportProfile);
  if (!transportMessageId) return null;
  const deadlineAt = new Date(now.getTime() + EMAIL_SUBMISSION_DEADLINE_MS);
  const armed = await db.notificationOutbox.updateMany({
    where: {
      id: row.id,
      companyId: row.companyId,
      channel: NotificationOutboxChannel.EMAIL,
      status: NotificationOutboxStatus.PROCESSING,
      lockToken: row.lockToken,
      OR: [
        { deliveryStatus: null },
        { deliveryStatus: { in: [
          NotificationDeliveryStatus.QUEUED,
          NotificationDeliveryStatus.DEFERRED,
        ] } },
      ],
    },
    data: {
      deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      deliveryStatusAt: now,
      submissionAttemptId: attemptId,
      submissionStartedAt: now,
      submissionDeadlineAt: deadlineAt,
      transportMessageId,
      lockExpiresAt: deadlineAt,
      quarantinedAt: null,
      quarantineReason: null,
      // Reconciliation metadata is durable operator evidence. A retry approval
      // may arm this same row again, but must not erase who authorized it or why.
      lastError: null,
    },
  });
  if (armed.count !== 1) return null;
  return {
    attemptId,
    startedAt: now,
    deadlineAt,
    transportMessageId,
    transportCorrelationId,
  };
}

export async function quarantineEmailSubmission(
  db: TenantPrismaClient | any,
  row: Pick<ClaimedEmailOutboxIdentity, 'id' | 'companyId' | 'lockToken'>,
  attemptId: string,
  reason: string,
  now = new Date(),
): Promise<boolean> {
  const quarantined = await db.notificationOutbox.updateMany({
    where: {
      id: row.id,
      companyId: row.companyId,
      status: NotificationOutboxStatus.PROCESSING,
      lockToken: row.lockToken,
      deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      submissionAttemptId: attemptId,
    },
    data: {
      status: NotificationOutboxStatus.QUARANTINED,
      deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
      deliveryStatusAt: now,
      quarantinedAt: now,
      quarantineReason: reason.slice(0, 200),
      processedAt: now,
      lockExpiresAt: null,
      lockToken: null,
      lastError: 'EMAIL_SUBMISSION_UNKNOWN',
    },
  });
  return quarantined.count === 1;
}

export async function reconcileExpiredEmailSubmissions(
  db: TenantPrismaClient | any,
  companyId: string,
  now = new Date(),
  limit = EMAIL_SUBMISSION_RECONCILE_BATCH_SIZE,
): Promise<number> {
  const boundedLimit = Math.max(1, Math.min(limit, EMAIL_SUBMISSION_RECONCILE_BATCH_SIZE));
  if (typeof db.$queryRaw === 'function') {
    const rows = await db.$queryRaw(Prisma.sql`
      WITH stale AS (
        SELECT "id"
          FROM "notification_outbox"
         WHERE "companyId" = ${companyId}
           AND "channel" = 'EMAIL'
           AND "status" = 'PROCESSING'
           AND "deliveryStatus" = 'SUBMITTING'
           AND "submissionDeadlineAt" <= ${now}
         ORDER BY "submissionDeadlineAt" ASC, "id" ASC
         LIMIT ${boundedLimit}
         FOR UPDATE SKIP LOCKED
      )
      UPDATE "notification_outbox" AS o
         SET "status" = 'QUARANTINED',
             "deliveryStatus" = 'SUBMISSION_UNKNOWN',
             "deliveryStatusAt" = ${now},
             "quarantinedAt" = ${now},
             "quarantineReason" = 'SUBMISSION_DEADLINE_EXPIRED',
             "processedAt" = ${now},
             "lockExpiresAt" = NULL,
             "lockToken" = NULL,
             "lastError" = 'EMAIL_SUBMISSION_UNKNOWN',
             "updatedAt" = CURRENT_TIMESTAMP
        FROM stale
       WHERE o."id" = stale."id"
         AND o."companyId" = ${companyId}
         AND o."status" = 'PROCESSING'
         AND o."deliveryStatus" = 'SUBMITTING'
      RETURNING o."id"
    `) as Array<{ id: string }>;
    return rows.length;
  }

  const candidates = await db.notificationOutbox.findMany({
    where: {
      companyId,
      channel: NotificationOutboxChannel.EMAIL,
      status: NotificationOutboxStatus.PROCESSING,
      deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      submissionDeadlineAt: { lte: now },
    },
    select: { id: true },
    orderBy: [{ submissionDeadlineAt: 'asc' }, { id: 'asc' }],
    take: boundedLimit,
  });
  if (candidates.length === 0) return 0;
  const updated = await db.notificationOutbox.updateMany({
    where: {
      companyId,
      id: { in: candidates.map((candidate: { id: string }) => candidate.id) },
      channel: NotificationOutboxChannel.EMAIL,
      status: NotificationOutboxStatus.PROCESSING,
      deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      submissionDeadlineAt: { lte: now },
    },
    data: {
      status: NotificationOutboxStatus.QUARANTINED,
      deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
      deliveryStatusAt: now,
      quarantinedAt: now,
      quarantineReason: 'SUBMISSION_DEADLINE_EXPIRED',
      processedAt: now,
      lockExpiresAt: null,
      lockToken: null,
      lastError: 'EMAIL_SUBMISSION_UNKNOWN',
    },
  });
  return updated.count;
}
