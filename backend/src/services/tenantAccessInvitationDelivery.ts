import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  NotificationDeliveryStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
  Prisma,
  UserStatus,
} from '@prisma/client';
import { config } from '../config';
import { sendMail } from '../config/email';
import { renderEmailTemplate } from '../templates/emailTemplates';
import { HttpError, ConflictError } from '../utils/errors';
import { nextAuthorizationUpdatedAt } from '../utils/userAuthorizationVersion';

export const TENANT_ACCESS_INVITATION_EVENT = 'TENANT_ACCESS_INVITATION';
export const INVITATION_TOKEN_PURPOSE = 'tenant-access-invitation';
export const INVITATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const INVITATION_RESEND_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_OUTBOX_ATTEMPTS = 5;
const INVITATION_SUBMISSION_LEASE_MS = 60_000;

export interface InvitationLifecycleUser {
  id: string;
  companyId: string;
  email: string;
  name: string;
  status: UserStatus | string;
  isActive: boolean;
  deletedAt: Date | null;
  emailVerified: boolean;
  emailVerificationToken: string | null;
  emailVerificationExpires: Date | null;
  emailVerificationInvitationId: string | null;
  emailVerificationResendAvailableAt: Date | null;
  updatedAt: Date;
}

export interface InvitationRoutingClaims {
  companyId: string;
  userId: string;
  invitationId: string;
  purpose: typeof INVITATION_TOKEN_PURPOSE;
}

export interface InvitationSummary {
  status: NotificationDeliveryStatus;
  executionStatus: NotificationOutboxStatus;
  lastAttemptAt: string | null;
  submittedAt: string | null;
  nextRetryAt: string | null;
  resendAvailableAt: string | null;
  resendAllowed: boolean;
}

interface QueueInvitationInput {
  companyId: string;
  user: InvitationLifecycleUser;
  now?: Date;
  mutation: Record<string, unknown>;
  enforceCooldown: boolean;
  reason?: 'CREATE' | 'APPROVE' | 'RESTORE' | 'RESEND';
}

interface ClaimedInvitationRow {
  id: string;
  companyId: string;
  eventType: string;
  recipientId: string | null;
  channel: NotificationOutboxChannel | string;
  status: NotificationOutboxStatus | string;
  attemptCount: number;
  lockToken: string;
  invitationId: string | null;
  invitationExpiresAt: Date | null;
  deliveryStatus: NotificationDeliveryStatus | null;
}

function tokenSecret(): string {
  if (config.jwtSecret) return config.jwtSecret;
  if (process.env.NODE_ENV === 'test') return 'neryth-test-invitation-secret-at-least-32-chars';
  throw new Error('JWT_SECRET_REQUIRED_FOR_INVITATIONS');
}

function validOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function buildInvitationToken(input: {
  companyId: string;
  userId: string;
  invitationId: string;
  expiresAt: Date;
}): string {
  const expiresInSeconds = Math.max(1, Math.floor((input.expiresAt.getTime() - Date.now()) / 1000));
  return jwt.sign(
    {
      companyId: input.companyId,
      userId: input.userId,
      invitationId: input.invitationId,
      purpose: INVITATION_TOKEN_PURPOSE,
    },
    tokenSecret(),
    { algorithm: 'HS256', expiresIn: expiresInSeconds },
  );
}

export function verifyInvitationRoutingToken(token: string, now = new Date()): InvitationRoutingClaims | null {
  try {
    const payload = jwt.verify(token, tokenSecret(), {
      algorithms: ['HS256'],
      clockTimestamp: Math.floor(now.getTime() / 1000),
    });
    if (!payload || typeof payload === 'string') return null;
    if (
      payload.purpose !== INVITATION_TOKEN_PURPOSE
      || !validOpaqueId(payload.companyId)
      || !validOpaqueId(payload.userId)
      || !validOpaqueId(payload.invitationId)
    ) return null;
    return {
      companyId: payload.companyId,
      userId: payload.userId,
      invitationId: payload.invitationId,
      purpose: INVITATION_TOKEN_PURPOSE,
    };
  } catch {
    return null;
  }
}

function retryAtForActive(row: any, now: Date): Date {
  const candidates = [row.availableAt, row.lockExpiresAt]
    .filter((value): value is Date => value instanceof Date && value > now);
  return candidates.sort((a, b) => a.getTime() - b.getTime())[0]
    ?? new Date(now.getTime() + INVITATION_RESEND_COOLDOWN_MS);
}

function cooldownError(retryAt: Date): HttpError {
  return new HttpError(
    409,
    'INVITATION_RESEND_COOLDOWN',
    'Invitation resend is temporarily unavailable',
    { retryAt: retryAt.toISOString() },
  );
}

/**
 * Persist one invitation lifecycle mutation and its delivery intent. This must
 * be invoked with the tenant-scoped transaction client that already owns the
 * target row lock. It deliberately returns no token.
 */
export async function queueInvitationIntent(tx: any, input: QueueInvitationInput): Promise<{
  invitationId: string;
  expiresAt: Date;
  resendAvailableAt: Date;
  outboxId: string;
  tokenReused: boolean;
}> {
  const now = input.now ?? new Date();
  if (input.user.companyId !== input.companyId) {
    throw new ConflictError('Invitation target changed', 'INVITATION_TARGET_CHANGED');
  }
  const effectiveIsActive = typeof input.mutation.isActive === 'boolean'
    ? input.mutation.isActive
    : input.user.isActive;
  const effectiveDeletedAt = Object.prototype.hasOwnProperty.call(input.mutation, 'deletedAt')
    ? input.mutation.deletedAt
    : input.user.deletedAt;
  const effectiveStatus = input.mutation.status ?? input.user.status;
  if (
    effectiveDeletedAt !== null
    || !effectiveIsActive
    || effectiveStatus !== UserStatus.PENDING
    // Never permit a mutation to roll a verified snapshot back to unverified.
    || input.user.emailVerified
  ) {
    throw new ConflictError(
      'Invitation target is not eligible for delivery',
      'INVITATION_TARGET_INELIGIBLE',
    );
  }
  if (input.user.emailVerificationInvitationId) {
    const complainedInvitation = await tx.notificationOutbox.findFirst({
      where: {
        companyId: input.companyId,
        recipientId: input.user.id,
        eventType: TENANT_ACCESS_INVITATION_EVENT,
        invitationId: input.user.emailVerificationInvitationId,
        channel: NotificationOutboxChannel.EMAIL,
        deliveryStatus: NotificationDeliveryStatus.COMPLAINED,
      },
      select: { id: true },
    });
    if (complainedInvitation) {
      throw new ConflictError(
        'Invitation delivery requires recipient re-consent after a complaint',
        'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
      );
    }
  }
  if (
    input.enforceCooldown
    && input.user.emailVerificationResendAvailableAt
    && input.user.emailVerificationResendAvailableAt > now
  ) {
    throw cooldownError(input.user.emailVerificationResendAvailableAt);
  }

  const tokenIsValid = Boolean(
    input.user.emailVerificationToken
    && input.user.emailVerificationExpires
    && input.user.emailVerificationExpires > now,
  );
  const invitationId = tokenIsValid && input.user.emailVerificationInvitationId
    ? input.user.emailVerificationInvitationId
    : crypto.randomUUID();
  const expiresAt = tokenIsValid
    ? input.user.emailVerificationExpires!
    : new Date(now.getTime() + INVITATION_TOKEN_TTL_MS);
  const token = tokenIsValid
    ? input.user.emailVerificationToken!
    : buildInvitationToken({
      companyId: input.companyId,
      userId: input.user.id,
      invitationId,
      expiresAt,
    });

  const active = await tx.notificationOutbox.findFirst({
    where: {
      companyId: input.companyId,
      recipientId: input.user.id,
      invitationId,
      eventType: TENANT_ACCESS_INVITATION_EVENT,
      channel: NotificationOutboxChannel.EMAIL,
      status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.PROCESSING] },
    },
    select: { status: true, availableAt: true, lockExpiresAt: true },
  });
  if (active) {
    throw new HttpError(
      409,
      'INVITATION_ALREADY_QUEUED',
      'An invitation attempt is already queued',
      { retryAt: retryAtForActive(active, now).toISOString() },
    );
  }

  if (
    !tokenIsValid
    && input.user.emailVerificationInvitationId
    && typeof tx.notificationOutbox.updateMany === 'function'
  ) {
    await tx.notificationOutbox.updateMany({
      where: {
        companyId: input.companyId,
        recipientId: input.user.id,
        eventType: TENANT_ACCESS_INVITATION_EVENT,
        invitationId: input.user.emailVerificationInvitationId,
        status: NotificationOutboxStatus.PENDING,
      },
      data: {
        status: NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: NotificationDeliveryStatus.EXPIRED,
        deliveryStatusAt: now,
        processedAt: now,
        lastError: 'INVITATION_EXPIRED',
      },
    });
  }

  const resendAvailableAt = new Date(now.getTime() + INVITATION_RESEND_COOLDOWN_MS);
  const updatedAt = nextAuthorizationUpdatedAt(input.user.updatedAt);
  const updated = await tx.user.updateMany({
    where: {
      id: input.user.id,
      companyId: input.companyId,
      updatedAt: input.user.updatedAt,
      deletedAt: input.user.deletedAt,
    },
    data: {
      ...input.mutation,
      emailVerified: false,
      emailVerificationToken: token,
      emailVerificationExpires: expiresAt,
      emailVerificationInvitationId: invitationId,
      emailVerificationResendAvailableAt: resendAvailableAt,
      updatedAt,
    },
  });
  if (updated.count !== 1) {
    throw new ConflictError('Tenant access state changed; reload and retry', 'STALE_VERSION');
  }

  const deliveryId = crypto.randomUUID();
  const outbox = await tx.notificationOutbox.create({
    data: {
      id: deliveryId,
      companyId: input.companyId,
      facilityId: null,
      domainEventId: deliveryId,
      eventType: TENANT_ACCESS_INVITATION_EVENT,
      recipientId: input.user.id,
      recipientNameSnapshot: 'template:tenant-access-invitation',
      recipientEmailSnapshot: null,
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/verify-email',
      title: 'TENANT_ACCESS_INVITATION',
      message: 'TENANT_ACCESS_INVITATION',
      payload: null,
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.QUEUED,
      deliveryStatusAt: now,
      invitationId,
      invitationExpiresAt: expiresAt,
      availableAt: now,
    },
    select: { id: true },
  });
  return {
    invitationId,
    expiresAt,
    resendAvailableAt,
    outboxId: outbox.id,
    tokenReused: tokenIsValid,
  };
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

const DELIVERY_STATES_WITHOUT_RETRY = new Set<NotificationDeliveryStatus>([
  NotificationDeliveryStatus.CONFIRMED,
  NotificationDeliveryStatus.EXPIRED,
  NotificationDeliveryStatus.BOUNCED,
  NotificationDeliveryStatus.DROPPED,
  NotificationDeliveryStatus.COMPLAINED,
]);

function invitationNextRetryAt(
  row: any,
  deliveryStatus: NotificationDeliveryStatus,
  now: Date,
): string | null {
  if (DELIVERY_STATES_WITHOUT_RETRY.has(deliveryStatus)) return null;
  if (row.status === NotificationOutboxStatus.PENDING) return iso(row.availableAt);
  if (deliveryStatus !== NotificationDeliveryStatus.DEFERRED || !row.providerNextRetryAt) return null;

  const providerNextRetryAt = row.providerNextRetryAt instanceof Date
    ? row.providerNextRetryAt
    : new Date(row.providerNextRetryAt);
  if (!Number.isFinite(providerNextRetryAt.getTime()) || providerNextRetryAt <= now) return null;
  return providerNextRetryAt.toISOString();
}

export function getInvitationSummary(
  user: Pick<
    InvitationLifecycleUser,
    'status' | 'isActive' | 'deletedAt' | 'emailVerified' | 'emailVerificationResendAvailableAt'
  >,
  row: any | null,
  now = new Date(),
): InvitationSummary | null {
  if (!row?.deliveryStatus || !row?.status) return null;
  const expired = row.invitationExpiresAt instanceof Date
    && row.invitationExpiresAt <= now
    && row.deliveryStatus !== NotificationDeliveryStatus.CONFIRMED;
  const status = expired ? NotificationDeliveryStatus.EXPIRED : row.deliveryStatus;
  const resendAvailableAt = user.emailVerificationResendAvailableAt;
  const active = row.status === NotificationOutboxStatus.PENDING || row.status === NotificationOutboxStatus.PROCESSING;
  const terminal = row.status === NotificationOutboxStatus.SENT
    || row.status === NotificationOutboxStatus.FAILED
    || row.status === NotificationOutboxStatus.DEAD_LETTER;
  const eligibleUser = user.status === UserStatus.PENDING
    && user.isActive
    && user.deletedAt === null
    && !user.emailVerified;
  return {
    status,
    executionStatus: row.status,
    lastAttemptAt: iso(row.lastAttemptAt),
    submittedAt: iso(row.submittedAt),
    nextRetryAt: invitationNextRetryAt(row, status, now),
    resendAvailableAt: iso(resendAvailableAt),
    resendAllowed: eligibleUser
      && status !== NotificationDeliveryStatus.COMPLAINED
      && terminal
      && !active
      && (!resendAvailableAt || resendAvailableAt <= now),
  };
}

function isTypedSubmissionError(error: unknown): error is { code: string; retryable: boolean } {
  return Boolean(
    error && typeof error === 'object'
    && (error as any).name === 'EmailSubmissionError'
    && typeof (error as any).code === 'string'
    && typeof (error as any).retryable === 'boolean',
  );
}

function safeSubmissionCode(error: unknown): string {
  return isTypedSubmissionError(error) && /^EMAIL_[A-Z0-9_]+$/.test(error.code)
    ? error.code
    : 'INVITATION_SUBMISSION_FAILED';
}

function retryAvailableAt(attemptCount: number, now: Date): Date {
  const seconds = Math.min(30 * 60, 5 * Math.pow(6, Math.max(0, attemptCount - 1)));
  return new Date(now.getTime() + seconds * 1000);
}

async function guardedFinalize(
  db: any,
  row: ClaimedInvitationRow,
  data: Record<string, unknown>,
  allowTerminalCurrent = false,
): Promise<boolean> {
  const result = await db.notificationOutbox.updateMany({
    where: {
      id: row.id,
      companyId: row.companyId,
      status: NotificationOutboxStatus.PROCESSING,
      lockToken: row.lockToken,
      ...(allowTerminalCurrent
        ? {}
        : { deliveryStatus: { notIn: [NotificationDeliveryStatus.CONFIRMED, NotificationDeliveryStatus.EXPIRED] } }),
    },
    data,
  });
  return result.count === 1;
}

async function terminalizeInvalidRecipient(
  db: any,
  row: ClaimedInvitationRow,
  status: NotificationDeliveryStatus,
  reason: string,
  now: Date,
): Promise<'dead' | 'lost_lease'> {
  const finalized = await guardedFinalize(db, row, {
    status: NotificationOutboxStatus.DEAD_LETTER,
    deliveryStatus: status,
    deliveryStatusAt: now,
    processedAt: now,
    lockExpiresAt: null,
    lockToken: null,
    lastError: reason,
  }, status === NotificationDeliveryStatus.CONFIRMED || status === NotificationDeliveryStatus.EXPIRED);
  return finalized ? 'dead' : 'lost_lease';
}

export async function processInvitationOutboxRow(
  db: any,
  row: ClaimedInvitationRow,
  now = new Date(),
  clock: () => Date = () => new Date(),
): Promise<'sent' | 'retry' | 'dead' | 'lost_lease'> {
  if (
    row.deliveryStatus === NotificationDeliveryStatus.CONFIRMED
    || row.deliveryStatus === NotificationDeliveryStatus.EXPIRED
  ) {
    return terminalizeInvalidRecipient(
      db,
      row,
      row.deliveryStatus,
      'INVITATION_TERMINAL_BEFORE_SUBMISSION',
      now,
    );
  }
  if (
    row.eventType !== TENANT_ACCESS_INVITATION_EVENT
    || row.channel !== NotificationOutboxChannel.EMAIL
    || !row.recipientId
    || !row.invitationId
    || !row.invitationExpiresAt
  ) {
    return terminalizeInvalidRecipient(db, row, NotificationDeliveryStatus.DROPPED, 'INVITATION_ROW_INVALID', now);
  }
  const current = await db.user.findFirst({
    where: { id: row.recipientId, _includeDeleted: true },
    select: {
      id: true,
      companyId: true,
      email: true,
      name: true,
      status: true,
      isActive: true,
      deletedAt: true,
      emailVerified: true,
      emailVerificationToken: true,
      emailVerificationExpires: true,
      emailVerificationInvitationId: true,
    },
  });
  if (!current || current.companyId !== row.companyId || current.deletedAt || !current.isActive) {
    return terminalizeInvalidRecipient(db, row, NotificationDeliveryStatus.DROPPED, 'INVITATION_RECIPIENT_UNAVAILABLE', now);
  }
  if (current.emailVerified) {
    return terminalizeInvalidRecipient(db, row, NotificationDeliveryStatus.CONFIRMED, 'INVITATION_CONFIRMED_BEFORE_SUBMISSION', now);
  }
  if (
    current.status !== UserStatus.PENDING
    || current.emailVerificationInvitationId !== row.invitationId
    || !current.emailVerificationToken
    || !current.emailVerificationExpires
    || current.emailVerificationExpires <= now
    || row.invitationExpiresAt <= now
  ) {
    return terminalizeInvalidRecipient(db, row, NotificationDeliveryStatus.EXPIRED, 'INVITATION_EXPIRED_OR_SUPERSEDED', now);
  }

  const verificationUrl = `${config.appUrl}/verify-email?token=${encodeURIComponent(current.emailVerificationToken)}`;
  const rendered = renderEmailTemplate('EMAIL_VERIFICATION', {
    userName: current.name,
    verificationUrl,
    expiresIn: '24 hours',
  });
  const preSubmitAt = clock();
  if (current.emailVerificationExpires <= preSubmitAt || row.invitationExpiresAt <= preSubmitAt) {
    return terminalizeInvalidRecipient(
      db,
      row,
      NotificationDeliveryStatus.EXPIRED,
      'INVITATION_EXPIRED_BEFORE_SUBMISSION',
      preSubmitAt,
    );
  }
  // Rendering can be non-trivial and the account lifecycle may be invalidated
  // while this worker still holds a stale in-memory recipient snapshot. Renew
  // the exact lease immediately before the irreversible SMTP submission.
  const renewed = typeof db.$executeRaw === 'function'
    ? Number(await db.$executeRaw(Prisma.sql`
        UPDATE "notification_outbox"
           SET "lockExpiresAt" = CURRENT_TIMESTAMP + (${INVITATION_SUBMISSION_LEASE_MS} * INTERVAL '1 millisecond'),
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "id" = ${row.id}
           AND "companyId" = ${row.companyId}
           AND "status" = 'PROCESSING'
           AND "lockToken" = ${row.lockToken}
           AND "invitationId" = ${row.invitationId}
           AND "deliveryStatus" NOT IN ('CONFIRMED', 'EXPIRED')
      `))
    : (await db.notificationOutbox.updateMany({
        where: {
          id: row.id,
          companyId: row.companyId,
          status: NotificationOutboxStatus.PROCESSING,
          lockToken: row.lockToken,
          invitationId: row.invitationId,
          deliveryStatus: {
            notIn: [NotificationDeliveryStatus.CONFIRMED, NotificationDeliveryStatus.EXPIRED],
          },
        },
        data: {
          lockExpiresAt: new Date(preSubmitAt.getTime() + INVITATION_SUBMISSION_LEASE_MS),
        },
      })).count;
  if (renewed !== 1) return 'lost_lease';
  try {
    const result = await sendMail({
      to: current.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      correlationId: row.id,
    }, { maxAttempts: 1 });
    const completedAt = clock();
    const finalized = await guardedFinalize(db, row, {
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
      lastError: null,
    });
    return finalized ? 'sent' : 'lost_lease';
  } catch (error) {
    const completedAt = clock();
    const retryable = !isTypedSubmissionError(error) || error.retryable;
    const exhausted = row.attemptCount >= MAX_OUTBOX_ATTEMPTS;
    const shouldRetry = retryable && !exhausted;
    const finalized = await guardedFinalize(db, row, {
      status: shouldRetry ? NotificationOutboxStatus.PENDING : NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: shouldRetry ? NotificationDeliveryStatus.DEFERRED : NotificationDeliveryStatus.DROPPED,
      deliveryStatusAt: completedAt,
      availableAt: shouldRetry ? retryAvailableAt(row.attemptCount, completedAt) : row.invitationExpiresAt,
      processedAt: shouldRetry ? null : completedAt,
      lockExpiresAt: null,
      lockToken: null,
      lastError: safeSubmissionCode(error),
    });
    if (!finalized) return 'lost_lease';
    return shouldRetry ? 'retry' : 'dead';
  }
}

export async function confirmInvitationInTransaction(
  tx: any,
  current: InvitationLifecycleUser,
  token: string,
  now = new Date(),
): Promise<boolean> {
  if (
    current.deletedAt
    || !current.isActive
    || current.status !== UserStatus.PENDING
    || current.emailVerified
    || current.emailVerificationToken !== token
    || !current.emailVerificationExpires
    || current.emailVerificationExpires <= now
  ) return false;
  const invitationId = current.emailVerificationInvitationId;
  if (invitationId && typeof tx.notificationOutbox.findFirst === 'function') {
    const terminal = await tx.notificationOutbox.findFirst({
      where: {
        companyId: current.companyId,
        recipientId: current.id,
        eventType: TENANT_ACCESS_INVITATION_EVENT,
        invitationId,
        deliveryStatus: NotificationDeliveryStatus.EXPIRED,
      },
      select: { id: true },
    });
    if (terminal) return false;
  }
  const consumed = await tx.user.updateMany({
    where: {
      id: current.id,
      companyId: current.companyId,
      emailVerificationToken: token,
      emailVerificationExpires: current.emailVerificationExpires,
      emailVerificationInvitationId: invitationId,
      status: UserStatus.PENDING,
      emailVerified: false,
      updatedAt: current.updatedAt,
    },
    data: {
      emailVerified: true,
      emailVerificationToken: null,
      emailVerificationExpires: null,
      emailVerificationInvitationId: null,
      emailVerificationResendAvailableAt: null,
    },
  });
  if (consumed.count !== 1) return false;
  if (invitationId) {
    if (typeof tx.$executeRaw === 'function') {
      const correlated = await tx.$executeRaw(Prisma.sql`
        UPDATE "notification_outbox"
           SET "deliveryStatus" = 'CONFIRMED',
               "deliveryStatusAt" = ${now},
               "status" = CASE WHEN "status" = 'PENDING' THEN 'DEAD_LETTER'::"NotificationOutboxStatus" ELSE "status" END,
               "processedAt" = CASE WHEN "status" = 'PENDING' THEN ${now} ELSE "processedAt" END,
               "lastError" = CASE WHEN "status" = 'PENDING' THEN 'INVITATION_CONFIRMED_BEFORE_SUBMISSION' ELSE "lastError" END,
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "companyId" = ${current.companyId}
           AND "recipientId" = ${current.id}
           AND "eventType" = ${TENANT_ACCESS_INVITATION_EVENT}
           AND "invitationId" = ${invitationId}
           AND "deliveryStatus" <> 'EXPIRED'
      `);
      if (!(Number(correlated) >= 1)) {
        throw new Error('INVITATION_CORRELATION_MISSING');
      }
    } else {
      // Test/legacy transaction doubles do not expose raw SQL. Production uses
      // the single conditional statement above so a live PROCESSING lease is
      // never cleared without its lock token.
      const confirmed = await tx.notificationOutbox.updateMany({
        where: {
          companyId: current.companyId,
          recipientId: current.id,
          eventType: TENANT_ACCESS_INVITATION_EVENT,
          invitationId,
          deliveryStatus: { not: NotificationDeliveryStatus.EXPIRED },
        },
        data: {
          deliveryStatus: NotificationDeliveryStatus.CONFIRMED,
          deliveryStatusAt: now,
        },
      });
      const terminalized = await tx.notificationOutbox.updateMany({
        where: {
          companyId: current.companyId,
          recipientId: current.id,
          eventType: TENANT_ACCESS_INVITATION_EVENT,
          invitationId,
          status: NotificationOutboxStatus.PENDING,
        },
        data: {
          status: NotificationOutboxStatus.DEAD_LETTER,
          processedAt: now,
          lockExpiresAt: null,
          lockToken: null,
          lastError: 'INVITATION_CONFIRMED_BEFORE_SUBMISSION',
        },
      });
      const affected = Number(confirmed.count) + Number(terminalized.count);
      if (!(affected >= 1)) {
        throw new Error('INVITATION_CORRELATION_MISSING');
      }
    }
  }
  return true;
}

const TRANSITIONS: Readonly<Record<NotificationDeliveryStatus, ReadonlySet<NotificationDeliveryStatus>>> = {
  QUEUED: new Set(['SMTP_ACCEPTED', 'DEFERRED', 'DROPPED', 'CONFIRMED', 'EXPIRED']),
  DEFERRED: new Set(['SMTP_ACCEPTED', 'DEFERRED', 'PROVIDER_DELIVERED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  SMTP_ACCEPTED: new Set(['PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  PROVIDER_DELIVERED: new Set(['BOUNCED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  BOUNCED: new Set(['CONFIRMED', 'EXPIRED']),
  DROPPED: new Set(['CONFIRMED', 'EXPIRED']),
  COMPLAINED: new Set(['CONFIRMED', 'EXPIRED']),
  CONFIRMED: new Set(['CONFIRMED']),
  EXPIRED: new Set(['EXPIRED']),
};

/** Frozen Task 5 guard: callers must resolve stored outbox/company scope first. */
export function isAllowedInvitationDeliveryTransition(
  from: NotificationDeliveryStatus | string,
  to: NotificationDeliveryStatus | string,
  currentStatusAt: Date | null,
  eventTime: Date,
): boolean {
  if (!(from in TRANSITIONS) || !(to in NotificationDeliveryStatus)) return false;
  if (
    from === to
    && (from === NotificationDeliveryStatus.CONFIRMED || from === NotificationDeliveryStatus.EXPIRED)
  ) return true;
  if (currentStatusAt && eventTime < currentStatusAt) return false;
  return TRANSITIONS[from as NotificationDeliveryStatus].has(to as NotificationDeliveryStatus);
}

export async function getStoredInvitationDeliveryCorrelation(
  db: any,
  outboxId: string,
): Promise<{ outboxId: string; companyId: string } | null> {
  const row = await db.notificationOutbox.findFirst({
    where: { id: outboxId, eventType: TENANT_ACCESS_INVITATION_EVENT },
    select: { id: true, companyId: true },
  });
  return row ? { outboxId: row.id, companyId: row.companyId } : null;
}
