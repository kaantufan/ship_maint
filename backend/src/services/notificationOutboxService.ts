import crypto from 'node:crypto';
import { Prisma, NotificationDeliveryStatus, NotificationOutboxChannel, NotificationOutboxStatus, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { sendMail } from '../config/email';
import { renderEmailTemplate } from '../templates/emailTemplates';
import { sendSSEToUser } from '../routes/notificationStream';
import logger from '../config/logger';
import { safeEmailErrorMetadata } from '../utils/emailSafety';
import {
  defaultProcurementChannelEnabled,
  getProcurementNotificationPolicy,
} from './procurementNotificationPolicy';
import {
  processInvitationOutboxRow,
  TENANT_ACCESS_INVITATION_EVENT,
} from './tenantAccessInvitationDelivery';
import {
  armEmailSubmission,
  quarantineEmailSubmission,
  reconcileExpiredEmailSubmissions,
} from './emailSubmissionQuarantineService';
import { buildConfiguredEmailDeliveryCorrelation } from './emailDeliveryCorrelation';
import {
  buildSecurityActionToken,
  digestSecurityActionToken,
  isSecurityEventType,
  processSecurityEventOutboxRow,
  SECURITY_PASSWORD_RESET,
  SECURITY_EVENT_TYPES,
} from './securityEventOutboxService';

export const NOTIFICATION_OUTBOX_LEASE_MS = 60_000;
export const NOTIFICATION_OUTBOX_MAX_ATTEMPTS = 5;
export const NOTIFICATION_OUTBOX_BATCH_SIZE = 100;
const EMAIL_RECIPIENT_LOCK_TIMEOUT_MS = 5_000;
const EMAIL_SUBMISSION_TRANSACTION_TIMEOUT_MS = 130_000;
const NOTIFICATION_ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN] as const;
const RECIPIENT_FACILITY_ACCESS_REVOKED = 'NOTIFICATION_RECIPIENT_FACILITY_ACCESS_REVOKED';

type OutboxRow = {
  id: string;
  domainEventId: string;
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
  invitationId?: string | null;
  invitationExpiresAt?: Date | null;
  deliveryStatus?: NotificationDeliveryStatus | null;
};

type ClaimedOutboxRow = OutboxRow & { lockToken: string };

export type CommissioningOutboxPhase = 'provision' | 'activate';

type CommissioningRecipientState = {
  id: string;
  companyId: string;
  email: string;
  status: string;
  isActive: boolean;
  deletedAt: Date | null;
  emailVerified: boolean;
  emailVerificationToken: string | null;
  emailVerificationExpires: Date | null;
  emailVerificationInvitationId: string | null;
  passwordResetToken: string | null;
  passwordResetExpires: Date | null;
};

export type CommissioningOutboxClaim = ClaimedOutboxRow & {
  commissioningPhase: CommissioningOutboxPhase;
};

const COMMISSIONING_CLAIM_ERROR = 'COMMISSIONING_OUTBOX_NOT_EXACTLY_ONE_CURRENT_ROW';

type CommissioningClaimTransaction = {
  $queryRaw<T>(query: Prisma.Sql): Promise<T>;
};

type CommissioningClaimDb = {
  $transaction<T>(
    run: (transaction: CommissioningClaimTransaction) => Promise<T>,
    options: { maxWait: number; timeout: number },
  ): Promise<T>;
};

type RecipientScopeResult = {
  allowed: true;
  recipient: {
    id: string;
    companyId: string;
    role: UserRole;
    isActive: boolean;
    deletedAt: Date | null;
    emailDeliveryComplaintAt: Date | null;
  };
} | {
  allowed: false;
  reason: string;
};

async function resolveRecipientScope(
  db: TenantPrismaClient,
  row: Pick<OutboxRow, 'recipientId' | 'companyId' | 'facilityId'>,
  lockRows = false,
): Promise<RecipientScopeResult> {
  if (!row.recipientId) return { allowed: false, reason: 'NOTIFICATION_RECIPIENT_MISSING' };
  if (lockRows && typeof (db as any).$queryRaw === 'function') {
    await (db as any).$queryRaw(Prisma.sql`
      SELECT "id"
        FROM "users"
       WHERE "id" = ${row.recipientId}
         AND "companyId" = ${row.companyId}
       FOR UPDATE
    `);
  }
  const recipient = await db.user.findFirst({
    where: {
      id: row.recipientId,
      companyId: row.companyId,
      isActive: true,
      deletedAt: null,
    },
    select: {
      id: true,
      companyId: true,
      role: true,
      isActive: true,
      deletedAt: true,
      emailDeliveryComplaintAt: true,
    },
  });
  if (
    !recipient
    || recipient.companyId !== row.companyId
    || recipient.deletedAt
    || !recipient.isActive
  ) {
    return { allowed: false, reason: 'NOTIFICATION_RECIPIENT_UNAVAILABLE' };
  }
  if (NOTIFICATION_ADMIN_ROLES.includes(
    recipient.role as (typeof NOTIFICATION_ADMIN_ROLES)[number],
  )) {
    return { allowed: true, recipient };
  }
  if (!row.facilityId) {
    return { allowed: false, reason: 'NOTIFICATION_RECIPIENT_FACILITY_SCOPE_REQUIRED' };
  }
  if (lockRows && typeof (db as any).$queryRaw === 'function') {
    await (db as any).$queryRaw(Prisma.sql`
      SELECT "id"
        FROM "facility_assignments"
       WHERE "companyId" = ${row.companyId}
         AND "facilityId" = ${row.facilityId}
         AND "userId" = ${row.recipientId}
       FOR UPDATE
    `);
  }
  if (typeof (db as any).facilityAssignment?.findFirst !== 'function') {
    return { allowed: false, reason: RECIPIENT_FACILITY_ACCESS_REVOKED };
  }
  const assignment = await (db as any).facilityAssignment.findFirst({
    where: {
      companyId: row.companyId,
      facilityId: row.facilityId,
      userId: row.recipientId,
    },
    select: { id: true },
  });
  if (!assignment) return { allowed: false, reason: RECIPIENT_FACILITY_ACCESS_REVOKED };
  return { allowed: true, recipient };
}

async function withRecipientScopeLock<T>(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  run: (lockedDb: TenantPrismaClient, scope: RecipientScopeResult) => Promise<T>,
): Promise<T> {
  if (typeof (db as any).$transaction !== 'function') {
    return run(db, await resolveRecipientScope(db, row));
  }
  return (db as any).$transaction(async (tx: TenantPrismaClient) => (
    run(tx, await resolveRecipientScope(tx, row, true))
  ));
}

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

function emailSubmissionFailure(error: unknown): { code: string; retryable: boolean; state?: string } | undefined {
  if (
    !error
    || typeof error !== 'object'
    || (error as { name?: unknown }).name !== 'EmailSubmissionError'
    || typeof (error as { code?: unknown }).code !== 'string'
    || typeof (error as { retryable?: unknown }).retryable !== 'boolean'
  ) {
    return undefined;
  }
  const safeError = safeEmailErrorMetadata(error);
  if (!safeError.errorCode) return undefined;
  return {
    code: safeError.errorCode,
    retryable: (error as { retryable: boolean }).retryable,
    state: typeof (error as { state?: unknown }).state === 'string'
      ? (error as { state: string }).state
      : undefined,
  };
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
        SELECT "id", "domainEventId", "companyId", "facilityId", "eventType", "recipientId",
               "recipientNameSnapshot", "recipientEmailSnapshot", "channel",
               "actionUrl", "title", "message", "payload", "status",
               "attemptCount", "availableAt", "lockExpiresAt", "lockToken",
               "invitationId", "invitationExpiresAt", "deliveryStatus"
          FROM "notification_outbox"
         WHERE "companyId" = ${companyId}
           AND (
             ("status" = 'PENDING' AND "availableAt" <= CURRENT_TIMESTAMP)
             OR (
               "status" = 'PROCESSING'
               AND "lockExpiresAt" <= CURRENT_TIMESTAMP
               AND ("deliveryStatus" IS NULL OR "deliveryStatus" NOT IN ('SUBMITTING', 'SUBMISSION_UNKNOWN'))
             )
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
            {
              status: NotificationOutboxStatus.PROCESSING,
              lockExpiresAt: { lte: now },
              OR: [
                { deliveryStatus: null },
                { deliveryStatus: { notIn: [
                  NotificationDeliveryStatus.SUBMITTING,
                  NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
                ] } },
              ],
            },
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
               "lastAttemptAt" = CURRENT_TIMESTAMP,
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "companyId" = ${companyId}
           AND "id" IN (${Prisma.join(ids)})
           AND "status" IN ('PENDING', 'PROCESSING')
           AND ("deliveryStatus" IS NULL OR "deliveryStatus" NOT IN ('SUBMITTING', 'SUBMISSION_UNKNOWN'))
      `);
    } else {
      await tx.notificationOutbox.updateMany({
        where: {
          companyId,
          id: { in: ids },
          status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.PROCESSING] },
          OR: [
            { deliveryStatus: null },
            { deliveryStatus: { notIn: [
              NotificationDeliveryStatus.SUBMITTING,
              NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
            ] } },
          ],
        },
        data: {
          status: NotificationOutboxStatus.PROCESSING,
          lockExpiresAt: leaseExpiresAt,
          lockToken,
          attemptCount: { increment: 1 },
          lastAttemptAt: now,
        },
      });
    }
    return rows.map((row) => ({ ...row, status: NotificationOutboxStatus.PROCESSING, lockExpiresAt: leaseExpiresAt, lockToken, attemptCount: row.attemptCount + 1 }));
  });
}

/**
 * Claims exactly one commissioning identity-email row while the ordinary
 * outbox workers remain quiesced. This is deliberately not a general-purpose
 * drain: the recipient row is locked first, the current one-time intent is
 * re-derived from live user state, and every pre-submission field is included
 * in the final CAS.
 */
export async function claimCommissioningNotificationOutboxRow(
  db: TenantPrismaClient,
  input: {
    phase: CommissioningOutboxPhase;
    companyId: string;
    recipientEmail: string;
  },
): Promise<CommissioningOutboxClaim> {
  const commissioningDb = db as unknown as Partial<CommissioningClaimDb>;
  if (typeof commissioningDb.$transaction !== 'function') {
    throw new Error('COMMISSIONING_OUTBOX_TRANSACTION_UNAVAILABLE');
  }
  return commissioningDb.$transaction(async (tx) => {
    const recipients = await tx.$queryRaw<CommissioningRecipientState[]>(Prisma.sql`
      SELECT "id", "companyId", "email", "status", "isActive", "deletedAt", "emailVerified",
             "emailVerificationToken", "emailVerificationExpires", "emailVerificationInvitationId",
             "passwordResetToken", "passwordResetExpires"
        FROM "users"
       WHERE "companyId" = ${input.companyId}
         AND "email" = ${input.recipientEmail}
       FOR UPDATE
    `);
    if (recipients.length !== 1) throw new Error(COMMISSIONING_CLAIM_ERROR);
    const recipient = recipients[0];
    if (
      recipient.companyId !== input.companyId
      || !recipient.isActive
      || recipient.deletedAt
    ) {
      throw new Error(COMMISSIONING_CLAIM_ERROR);
    }

    const eventType = input.phase === 'provision'
      ? TENANT_ACCESS_INVITATION_EVENT
      : SECURITY_PASSWORD_RESET;
    const currentExpiresAt = input.phase === 'provision'
      ? recipient.emailVerificationExpires
      : recipient.passwordResetExpires;
    if (
      !(currentExpiresAt instanceof Date)
      || (input.phase === 'provision' && (
        recipient.status !== 'PENDING'
        || recipient.emailVerified
        || !recipient.emailVerificationToken
        || !recipient.emailVerificationInvitationId
      ))
      || (input.phase === 'activate' && !recipient.passwordResetToken)
    ) {
      throw new Error(COMMISSIONING_CLAIM_ERROR);
    }

    const currentInvitationId = input.phase === 'provision'
      ? recipient.emailVerificationInvitationId
      : null;
    const candidates = await tx.$queryRaw<OutboxRow[]>(Prisma.sql`
      SELECT "id", "domainEventId", "companyId", "facilityId", "eventType", "recipientId",
             "recipientNameSnapshot", "recipientEmailSnapshot", "channel", "actionUrl",
             "title", "message", "payload", "status", "attemptCount", "availableAt",
             "lockExpiresAt", "lockToken", "invitationId", "invitationExpiresAt", "deliveryStatus"
        FROM "notification_outbox"
       WHERE "companyId" = ${input.companyId}
         AND "recipientId" = ${recipient.id}
         AND "eventType" = ${eventType}
         AND "channel" = 'EMAIL'
         AND "status" = 'PENDING'
         AND "deliveryStatus" = 'QUEUED'
         AND "attemptCount" = 0
         AND "availableAt" <= CURRENT_TIMESTAMP
         AND "lockExpiresAt" IS NULL
         AND "lockToken" IS NULL
         AND "lastAttemptAt" IS NULL
         AND "submittedAt" IS NULL
         AND "acceptedRecipientCount" IS NULL
         AND "rejectedRecipientCount" IS NULL
         AND "providerMessageId" IS NULL
         AND "providerNextRetryAt" IS NULL
         AND "submissionAttemptId" IS NULL
         AND "submissionStartedAt" IS NULL
         AND "submissionDeadlineAt" IS NULL
         AND "transportMessageId" IS NULL
         AND "quarantinedAt" IS NULL
         AND "quarantineReason" IS NULL
         AND "reconciledAt" IS NULL
         AND "reconciledById" IS NULL
         AND "reconciliationDecision" IS NULL
         AND "reconciliationNote" IS NULL
         AND "invitationId" IS NOT NULL
         AND "invitationExpiresAt" = ${currentExpiresAt}
         AND "invitationExpiresAt" > CURRENT_TIMESTAMP
         ${currentInvitationId
           ? Prisma.sql`AND "invitationId" = ${currentInvitationId}`
           : Prisma.empty}
       ORDER BY "createdAt" ASC, "id" ASC
       FOR UPDATE
    `);

    const currentCandidates = input.phase === 'activate'
      ? candidates.filter((candidate) => {
        if (!candidate.invitationId || !candidate.invitationExpiresAt) return false;
        const token = buildSecurityActionToken({
          purpose: 'password-reset',
          companyId: input.companyId,
          userId: recipient.id,
          subjectId: recipient.id,
          intentId: candidate.invitationId,
          expiresAt: candidate.invitationExpiresAt,
        });
        return digestSecurityActionToken(token) === recipient.passwordResetToken;
      })
      : candidates;
    if (currentCandidates.length !== 1) throw new Error(COMMISSIONING_CLAIM_ERROR);

    const candidate = currentCandidates[0];
    const lockToken = crypto.randomUUID();
    const claimed = await tx.$queryRaw<ClaimedOutboxRow[]>(Prisma.sql`
      UPDATE "notification_outbox"
         SET "status" = 'PROCESSING',
             "lockExpiresAt" = CURRENT_TIMESTAMP + (${NOTIFICATION_OUTBOX_LEASE_MS} * INTERVAL '1 millisecond'),
             "lockToken" = ${lockToken},
             "attemptCount" = 1,
             "lastAttemptAt" = CURRENT_TIMESTAMP,
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "id" = ${candidate.id}
         AND "domainEventId" = ${candidate.domainEventId}
         AND "companyId" = ${input.companyId}
         AND "recipientId" = ${recipient.id}
         AND "eventType" = ${eventType}
         AND "channel" = 'EMAIL'
         AND "status" = 'PENDING'
         AND "deliveryStatus" = 'QUEUED'
         AND "attemptCount" = 0
         AND "availableAt" <= CURRENT_TIMESTAMP
         AND "lockExpiresAt" IS NULL
         AND "lockToken" IS NULL
         AND "lastAttemptAt" IS NULL
         AND "submittedAt" IS NULL
         AND "acceptedRecipientCount" IS NULL
         AND "rejectedRecipientCount" IS NULL
         AND "providerMessageId" IS NULL
         AND "providerNextRetryAt" IS NULL
         AND "submissionAttemptId" IS NULL
         AND "submissionStartedAt" IS NULL
         AND "submissionDeadlineAt" IS NULL
         AND "transportMessageId" IS NULL
         AND "quarantinedAt" IS NULL
         AND "quarantineReason" IS NULL
         AND "reconciledAt" IS NULL
         AND "reconciledById" IS NULL
         AND "reconciliationDecision" IS NULL
         AND "reconciliationNote" IS NULL
         AND "invitationId" = ${candidate.invitationId}
         AND "invitationExpiresAt" = ${candidate.invitationExpiresAt}
         AND "invitationExpiresAt" > CURRENT_TIMESTAMP
       RETURNING "id", "domainEventId", "companyId", "facilityId", "eventType", "recipientId",
                 "recipientNameSnapshot", "recipientEmailSnapshot", "channel", "actionUrl",
                 "title", "message", "payload", "status", "attemptCount", "availableAt",
                 "lockExpiresAt", "lockToken", "invitationId", "invitationExpiresAt", "deliveryStatus"
    `);
    if (claimed.length !== 1 || !claimed[0].lockToken) throw new Error(COMMISSIONING_CLAIM_ERROR);
    return { ...claimed[0], commissioningPhase: input.phase };
  }, {
    maxWait: EMAIL_RECIPIENT_LOCK_TIMEOUT_MS,
    timeout: EMAIL_SUBMISSION_TRANSACTION_TIMEOUT_MS,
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

async function markSent(db: TenantPrismaClient, row: ClaimedOutboxRow): Promise<boolean> {
  const result = await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data: { status: NotificationOutboxStatus.SENT, processedAt: new Date(), lockExpiresAt: null, lockToken: null, lastError: null },
  });
  return result.count === 1;
}

async function markFailure(db: TenantPrismaClient, row: ClaimedOutboxRow, error: unknown): Promise<boolean> {
  const safeError = safeEmailErrorMetadata(error);
  const internalErrorCodes = new Set([
    'NOTIFICATION_RECIPIENT_MISSING',
    'NOTIFICATION_EMAIL_MISSING',
  ]);
  const message = safeError.errorCode
    || (error instanceof Error && internalErrorCodes.has(error.message) ? error.message : undefined)
    || 'NOTIFICATION_OUTBOX_INTERNAL_FAILURE';
  const dead = row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS;
  const data: any = {
      status: dead ? NotificationOutboxStatus.DEAD_LETTER : NotificationOutboxStatus.PENDING,
      processedAt: dead ? new Date() : null,
      lockExpiresAt: null,
      lockToken: null,
      lastError: message,
      availableAt: dead ? row.availableAt : backoff(row.attemptCount),
    };
  const result = await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data,
  });
  return result.count === 1;
}

async function markDead(db: TenantPrismaClient, row: ClaimedOutboxRow, reason: string): Promise<boolean> {
  const result = await db.notificationOutbox.updateMany({
    where: { id: row.id, companyId: row.companyId, status: NotificationOutboxStatus.PROCESSING, lockToken: row.lockToken },
    data: { status: NotificationOutboxStatus.DEAD_LETTER, processedAt: new Date(), lockExpiresAt: null, lockToken: null, lastError: reason.slice(0, 2000) },
  });
  return result.count === 1;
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
    logger.debug('Notification SSE delivery skipped', {
      outboxId: row.id,
      errorType: error instanceof Error ? error.name : typeof error,
    });
  }
}

async function deliverEmail(row: ClaimedOutboxRow, policyType: string, correlationId: string) {
  if (!row.recipientEmailSnapshot) throw new Error('NOTIFICATION_EMAIL_MISSING');
  const rendered = renderEmailTemplate('PROCUREMENT_EVENT', {
    title: row.title,
    message: row.message,
    actionUrl: row.actionUrl,
    eventType: policyType,
    payload: row.payload,
  });
  return sendMail(
    {
      to: row.recipientEmailSnapshot,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      correlationId,
    },
    { maxAttempts: 1 },
  );
}

async function finalizeEmailFailure(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  attemptId: string,
  failure: { code: string; retryable: boolean },
  now = new Date(),
): Promise<'dead' | 'retry' | 'unknown'> {
  const dead = !failure.retryable || row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS;
  const updated = await db.notificationOutbox.updateMany({
    where: {
      id: row.id,
      companyId: row.companyId,
      status: NotificationOutboxStatus.PROCESSING,
      lockToken: row.lockToken,
      deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
      submissionAttemptId: attemptId,
    },
    data: {
      status: dead ? NotificationOutboxStatus.DEAD_LETTER : NotificationOutboxStatus.PENDING,
      deliveryStatus: dead ? NotificationDeliveryStatus.DROPPED : NotificationDeliveryStatus.DEFERRED,
      deliveryStatusAt: now,
      processedAt: dead ? now : null,
      lockExpiresAt: null,
      lockToken: null,
      submissionDeadlineAt: null,
      lastError: failure.code,
      availableAt: dead ? row.availableAt : backoff(row.attemptCount),
    },
  });
  if (updated.count !== 1) return 'unknown';
  return dead ? 'dead' : 'retry';
}

async function withEmailRecipientSubmissionLock<T>(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
  run: (lockedDb: TenantPrismaClient) => Promise<T>,
  onLockUnavailable: () => Promise<T>,
): Promise<T> {
  if (!row.recipientId || typeof (db as any).$transaction !== 'function') return run(db);
  try {
    return await (db as any).$transaction(async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        if (typeof tx.$executeRawUnsafe === 'function') {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${EMAIL_RECIPIENT_LOCK_TIMEOUT_MS}ms'`);
        }
        const locked = await tx.$queryRaw(Prisma.sql`
          SELECT "id"
            FROM "users"
           WHERE "id" = ${row.recipientId}
             AND "companyId" = ${row.companyId}
           FOR UPDATE
        `) as Array<{ id: string }>;
        if (locked.length !== 1) return run(tx);
      }
      return run(tx);
    }, {
      maxWait: EMAIL_RECIPIENT_LOCK_TIMEOUT_MS,
      timeout: EMAIL_SUBMISSION_TRANSACTION_TIMEOUT_MS,
    });
  } catch (error) {
    const value = error && typeof error === 'object'
      ? error as { code?: unknown; meta?: { code?: unknown } }
      : null;
    if (value?.code === '55P03' || (value?.code === 'P2010' && value.meta?.code === '55P03')) {
      return onLockUnavailable();
    }
    throw error;
  }
}

export async function processNotificationOutboxRow(
  db: TenantPrismaClient,
  row: ClaimedOutboxRow,
): Promise<'sent' | 'dead' | 'retry' | 'unknown'> {
  if (isSecurityEventType(row.eventType)) {
    if (!(await renewNotificationOutboxLease(db, row))) return 'retry';
    return processSecurityEventOutboxRow(db, row);
  }
  if (row.eventType === TENANT_ACCESS_INVITATION_EVENT) {
    if (!validActionUrl(row.actionUrl)) {
      return (await markDead(db, row, 'INVALID_NOTIFICATION_ACTION_URL')) ? 'dead' : 'retry';
    }
    if (!(await renewNotificationOutboxLease(db, row))) return 'retry';
    const invitationOutcome = await processInvitationOutboxRow(db, row as any);
    return invitationOutcome === 'lost_lease' ? 'retry' : invitationOutcome;
  }
  const policy = getProcurementNotificationPolicy(row.eventType);
  if (!policy) {
    return (await markDead(db, row, `UNKNOWN_NOTIFICATION_EVENT:${row.eventType}`)) ? 'dead' : 'retry';
  }
  if (!validActionUrl(row.actionUrl)) {
    return (await markDead(db, row, 'INVALID_NOTIFICATION_ACTION_URL')) ? 'dead' : 'retry';
  }
  if (!(await renewNotificationOutboxLease(db, row))) return 'retry';
  if (row.channel === NotificationOutboxChannel.IN_APP) {
    return withRecipientScopeLock(db, row, async (lockedDb, scope) => {
      if (!scope.allowed) {
        return (await markDead(lockedDb, row, scope.reason)) ? 'dead' : 'retry';
      }
      if (!(await preferenceEnabled(lockedDb, row, policy.preferenceType))) {
        return (await markSent(lockedDb, row)) ? 'sent' : 'retry';
      }
      try {
        await deliverInApp(lockedDb, row, policy.notificationType);
        return (await markSent(lockedDb, row)) ? 'sent' : 'retry';
      } catch (error) {
        if (!(await markFailure(lockedDb, row, error))) return 'retry';
        return row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS ? 'dead' : 'retry';
      }
    });
  }

  const initialScope = await resolveRecipientScope(db, row);
  if (!initialScope.allowed) {
    return (await markDead(db, row, initialScope.reason)) ? 'dead' : 'retry';
  }
  if (!(await preferenceEnabled(db, row, policy.preferenceType))) {
    return (await markSent(db, row)) ? 'sent' : 'retry';
  }
  if (!row.recipientEmailSnapshot) {
    const missing = new Error('NOTIFICATION_EMAIL_MISSING');
    if (!(await markFailure(db, row, missing))) return 'retry';
    return row.attemptCount >= NOTIFICATION_OUTBOX_MAX_ATTEMPTS ? 'dead' : 'retry';
  }
  const recipientId = initialScope.recipient.id;
  const recipient = initialScope.recipient;
  if (recipient.emailDeliveryComplaintAt) {
    return (await markDead(db, row, 'EMAIL_COMPLAINT_SUPPRESSED')) ? 'dead' : 'retry';
  }

  const armed = await armEmailSubmission(
    db,
    row,
    new Date(),
    buildConfiguredEmailDeliveryCorrelation(row.companyId, row.id),
  );
  if (!armed) return 'retry';
  return withEmailRecipientSubmissionLock<'sent' | 'dead' | 'retry' | 'unknown'>(db, row, async (lockedDb) => {
    const lockedScope = await resolveRecipientScope(lockedDb, row, true);
    if (!lockedScope.allowed) {
      return finalizeEmailFailure(lockedDb, row, armed.attemptId, {
        code: lockedScope.reason,
        retryable: false,
      });
    }
    const lockedRecipient = lockedScope.recipient;
    if (lockedRecipient.emailDeliveryComplaintAt) {
      return finalizeEmailFailure(lockedDb, row, armed.attemptId, {
        code: 'EMAIL_COMPLAINT_SUPPRESSED',
        retryable: false,
      });
    }

    // The correlation token is stable for one outbox row, so a late callback
    // from a prior attempt can race with an operator-approved retry. Lock and
    // revalidate the exact durable attempt before the SMTP side effect; a
    // finalization CAS alone would detect the race only after duplicate mail.
    let lockedAttempt: number;
    if (typeof (lockedDb as any).$queryRaw === 'function') {
      lockedAttempt = (await (lockedDb as any).$queryRaw(Prisma.sql`
        SELECT "id"
          FROM "notification_outbox"
         WHERE "id" = ${row.id}
           AND "companyId" = ${row.companyId}
           AND "recipientId" = ${recipientId}
           AND "eventType" = ${row.eventType}
           AND "status" = 'PROCESSING'
           AND "lockToken" = ${row.lockToken}
           AND "deliveryStatus" = 'SUBMITTING'
           AND "submissionAttemptId" = ${armed.attemptId}
           AND "transportMessageId" = ${armed.transportMessageId}
         FOR UPDATE
      `) as Array<{ id: string }>).length;
    } else {
      const checked = await lockedDb.notificationOutbox.updateMany({
        where: {
          id: row.id,
          companyId: row.companyId,
          recipientId,
          eventType: row.eventType,
          status: NotificationOutboxStatus.PROCESSING,
          lockToken: row.lockToken,
          deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
          submissionAttemptId: armed.attemptId,
          transportMessageId: armed.transportMessageId,
        },
        data: { lockExpiresAt: armed.deadlineAt },
      });
      lockedAttempt = checked.count;
    }
    if (lockedAttempt !== 1) return 'retry';

    let result;
    try {
      result = await deliverEmail(row, policy.preferenceType, armed.transportCorrelationId);
    } catch (error) {
      const submissionFailure = emailSubmissionFailure(error);
      const ambiguous = !submissionFailure
        || submissionFailure.state === 'unknown'
        || submissionFailure.code === 'EMAIL_SUBMISSION_UNKNOWN'
        || submissionFailure.code === 'EMAIL_PROVIDER_RESPONSE_INVALID';
      if (ambiguous) {
        await quarantineEmailSubmission(
          lockedDb,
          row,
          armed.attemptId,
          submissionFailure?.code ?? 'EMAIL_SUBMISSION_RESULT_UNKNOWN',
        );
        return 'unknown';
      }
      return finalizeEmailFailure(lockedDb, row, armed.attemptId, submissionFailure);
    }

    const completedAt = new Date();
    try {
      const finalized = await lockedDb.notificationOutbox.updateMany({
        where: {
          id: row.id,
          companyId: row.companyId,
          status: NotificationOutboxStatus.PROCESSING,
          lockToken: row.lockToken,
          deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
          submissionAttemptId: armed.attemptId,
        },
        data: {
          status: NotificationOutboxStatus.SENT,
          deliveryStatus: NotificationDeliveryStatus.SMTP_ACCEPTED,
          deliveryStatusAt: completedAt,
          submittedAt: completedAt,
          acceptedRecipientCount: result.acceptedRecipientCount,
          rejectedRecipientCount: result.rejectedRecipientCount,
          providerMessageId: result.messageId ?? null,
          processedAt: completedAt,
          lockExpiresAt: null,
          lockToken: null,
          submissionDeadlineAt: null,
          lastError: null,
        },
      });
      return finalized.count === 1 ? 'sent' : 'unknown';
    } catch (error) {
      logger.error('Accepted email could not be durably finalized', {
        companyId: row.companyId,
        outboxId: row.id,
        errorType: error instanceof Error ? error.name : typeof error,
      });
      return 'unknown';
    }
  }, async () => {
    await quarantineEmailSubmission(db, row, armed.attemptId, 'EMAIL_RECIPIENT_LOCK_TIMEOUT');
    return 'unknown';
  });
}

export async function reconcileExpiredInvitationDeliveries(
  db: TenantPrismaClient,
  companyId: string,
  now = new Date(),
  limit = NOTIFICATION_OUTBOX_BATCH_SIZE,
): Promise<number> {
  const candidates = await db.notificationOutbox.findMany({
    where: {
      companyId,
      eventType: TENANT_ACCESS_INVITATION_EVENT,
      invitationExpiresAt: { lte: now },
      status: { in: [
        NotificationOutboxStatus.PENDING,
        NotificationOutboxStatus.QUARANTINED,
        NotificationOutboxStatus.SENT,
        NotificationOutboxStatus.DEAD_LETTER,
      ] },
      deliveryStatus: { notIn: [
        NotificationDeliveryStatus.CONFIRMED,
        NotificationDeliveryStatus.EXPIRED,
        NotificationDeliveryStatus.COMPLAINED,
      ] },
    },
    select: { id: true, status: true },
    orderBy: [{ invitationExpiresAt: 'asc' }, { id: 'asc' }],
    take: Math.max(1, Math.min(limit, NOTIFICATION_OUTBOX_BATCH_SIZE)),
  });
  if (candidates.length === 0) return 0;

  const pendingIds = candidates
    .filter((row: { status: NotificationOutboxStatus }) => (
      row.status === NotificationOutboxStatus.PENDING
      || row.status === NotificationOutboxStatus.QUARANTINED
    ))
    .map((row: { id: string }) => row.id);
  const historyIds = candidates
    .filter((row: { status: NotificationOutboxStatus }) => row.status !== NotificationOutboxStatus.PENDING)
    .map((row: { id: string }) => row.id);
  let changed = 0;
  if (historyIds.length > 0) {
    const terminalHistory = await db.notificationOutbox.updateMany({
      where: {
        companyId,
        id: { in: historyIds },
        status: { in: [NotificationOutboxStatus.SENT, NotificationOutboxStatus.DEAD_LETTER] },
        deliveryStatus: { notIn: [
          NotificationDeliveryStatus.CONFIRMED,
          NotificationDeliveryStatus.EXPIRED,
          NotificationDeliveryStatus.COMPLAINED,
        ] },
      },
      data: { deliveryStatus: NotificationDeliveryStatus.EXPIRED, deliveryStatusAt: now },
    });
    changed += terminalHistory.count;
  }
  if (pendingIds.length > 0) {
    const pending = await db.notificationOutbox.updateMany({
      where: {
        companyId,
        id: { in: pendingIds },
        status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.QUARANTINED] },
        deliveryStatus: { notIn: [
          NotificationDeliveryStatus.CONFIRMED,
          NotificationDeliveryStatus.EXPIRED,
          NotificationDeliveryStatus.COMPLAINED,
        ] },
      },
      data: {
        status: NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: NotificationDeliveryStatus.EXPIRED,
        deliveryStatusAt: now,
        processedAt: now,
        lastError: 'INVITATION_EXPIRED',
      },
    });
    changed += pending.count;
  }
  return changed;
}

export async function drainNotificationOutbox(
  companyId?: string,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<{ claimed: number; sent: number; retried: number; dead: number; quarantined: number }> {
  const companies = companyId
    ? [{ id: companyId }]
    : await prisma.company.findMany({ select: { id: true } });
  const totals = { claimed: 0, sent: 0, retried: 0, dead: 0, quarantined: 0 };
  const maxBatches = Math.max(1, Math.min(options.maxBatches ?? 10, 100));
  for (const company of companies) {
    const db = getTenantPrisma(company.id);
    totals.quarantined += await reconcileExpiredEmailSubmissions(db, company.id);
    await reconcileExpiredInvitationDeliveries(db, company.id);
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const rows = await claimRows(db, company.id, options.batchSize ?? NOTIFICATION_OUTBOX_BATCH_SIZE);
      if (rows.length === 0) break;
      totals.claimed += rows.length;
      for (const row of rows) {
        const outcome = await processNotificationOutboxRow(db, row);
        if (outcome === 'sent') totals.sent += 1;
        else if (outcome === 'dead') totals.dead += 1;
        else if (outcome === 'retry') totals.retried += 1;
        else totals.quarantined += 1;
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
  const run = async (tx: TenantPrismaClient): Promise<boolean> => {
    if (typeof (tx as any).$queryRaw === 'function') {
      await (tx as any).$queryRaw(Prisma.sql`
        SELECT "id"
          FROM "notification_outbox"
         WHERE "id" = ${outboxId}
           AND "companyId" = ${companyId}
         FOR UPDATE
      `);
    }
    if (typeof (tx as any).notificationOutbox?.findFirst !== 'function') return false;
    const candidate = await (tx as any).notificationOutbox.findFirst({
      where: {
        id: outboxId,
        companyId,
        status: NotificationOutboxStatus.DEAD_LETTER,
        eventType: { notIn: [TENANT_ACCESS_INVITATION_EVENT, ...SECURITY_EVENT_TYPES] },
        OR: [
          { deliveryStatus: null },
          { deliveryStatus: { not: NotificationDeliveryStatus.SUBMISSION_UNKNOWN } },
        ],
      },
      select: {
        id: true,
        companyId: true,
        facilityId: true,
        recipientId: true,
      },
    });
    if (!candidate) return false;
    const scope = await resolveRecipientScope(tx, candidate, true);
    if (!scope.allowed) {
      await tx.notificationOutbox.updateMany({
        where: {
          id: outboxId,
          companyId,
          status: NotificationOutboxStatus.DEAD_LETTER,
        },
        data: {
          processedAt: new Date(),
          lockExpiresAt: null,
          lockToken: null,
          lastError: scope.reason,
        },
      });
      return false;
    }
    const result = await tx.notificationOutbox.updateMany({
      where: {
        id: outboxId,
        companyId,
        status: NotificationOutboxStatus.DEAD_LETTER,
        eventType: { notIn: [TENANT_ACCESS_INVITATION_EVENT, ...SECURITY_EVENT_TYPES] },
        OR: [
          { deliveryStatus: null },
          { deliveryStatus: { not: NotificationDeliveryStatus.SUBMISSION_UNKNOWN } },
        ],
      },
      data: {
        status: NotificationOutboxStatus.PENDING,
        availableAt: new Date(),
        processedAt: null,
        lockExpiresAt: null,
        lockToken: null,
        lastError: null,
        attemptCount: 0,
      },
    });
    return result.count === 1;
  };
  if (typeof (db as any).$transaction === 'function') {
    return (db as any).$transaction((tx: TenantPrismaClient) => run(tx));
  }
  return run(db);
}
