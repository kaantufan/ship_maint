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
import {
  getTenantAccessInvitationTransportProfile,
  isEmailTransportProfileReady,
  sendMail,
} from '../config/email';
import { renderEmailTemplate } from '../templates/emailTemplates';
import { HttpError, ConflictError } from '../utils/errors';
import { nextAuthorizationUpdatedAt } from '../utils/userAuthorizationVersion';
import {
  buildConfiguredEmailDeliveryCorrelation,
  verifyEmailDeliveryCorrelation,
} from './emailDeliveryCorrelation';
import {
  armEmailSubmission,
  quarantineEmailSubmission,
} from './emailSubmissionQuarantineService';
import {
  isSendGridInvitationSenderDisabled,
  isSendGridInvitationSenderDisabledForSubmission,
} from './sendgridDeliverabilityMonitor';
import { activateFreeSelfRegistration, markEvaluationEmailVerified } from './subscriptionLifecycleService';

export const TENANT_ACCESS_INVITATION_EVENT = 'TENANT_ACCESS_INVITATION';
export const EVALUATION_REVIEW_REQUEST_EVENT = 'EVALUATION_REVIEW_REQUEST';
export const EVALUATION_REVIEW_RECIPIENT = 'support.neryth@gmail.com';
// Operator notice for a mobile account-deletion request; same fixed operator recipient.
export const MOBILE_DELETION_NOTICE_EVENT = 'MOBILE_DELETION_REQUEST_NOTICE';
export const INVITATION_TOKEN_PURPOSE = 'tenant-access-invitation';
export const INVITATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const INVITATION_RESEND_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_OUTBOX_ATTEMPTS = 5;
// Must exceed the transport's 20s connection + 20s greeting + 45s socket
// timeout budget, with room for event-loop and database scheduling delay.
const INVITATION_SUBMISSION_LEASE_MS = 120_000;
const INVITATION_RECIPIENT_LOCK_TIMEOUT_MS = 5_000;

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
  emailDeliveryComplaintAt?: Date | null;
  updatedAt: Date;
  role?: string;
  invitedById?: string | null;
  passwordHash?: string;
}

export interface InvitationRoutingClaims {
  companyId: string;
  userId: string;
  invitationId: string;
  purpose: typeof INVITATION_TOKEN_PURPOSE;
}

export function isSelfRegistrationLifecycleUser(user: Pick<
  InvitationLifecycleUser,
  'role' | 'invitedById' | 'passwordHash'
>): boolean {
  return user.role === 'ADMIN'
    && user.invitedById === null
    && typeof user.passwordHash === 'string'
    && user.passwordHash.length > 0;
}

function evaluationAdminReviewUrl(): string {
  const origin = new URL(config.adminWebAuthnOrigin);
  if (origin.protocol !== 'https:' && origin.protocol !== 'http:') {
    throw new Error('EVALUATION_ADMIN_ORIGIN_INVALID');
  }
  return new URL('/admin/registrations', origin).toString().replace(/\/$/, '');
}

export interface InvitationSummary {
  outboxId: string;
  version: string;
  status: NotificationDeliveryStatus;
  executionStatus: NotificationOutboxStatus;
  lastAttemptAt: string | null;
  submittedAt: string | null;
  nextRetryAt: string | null;
  resendAvailableAt: string | null;
  resendAllowed: boolean;
  quarantinedAt: string | null;
  reconciliationDecision: 'RETRY_APPROVED' | 'CANCELLED' | null;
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
  domainEventId: string;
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
  submissionAttemptId?: string | null;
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
  return jwt.sign(
    {
      companyId: input.companyId,
      userId: input.userId,
      invitationId: input.invitationId,
      purpose: INVITATION_TOKEN_PURPOSE,
      exp: Math.floor(input.expiresAt.getTime() / 1000),
    },
    tokenSecret(),
    // No issued-at claim: the token is reproducible from the durable intent
    // identity, allowing the database to retain only its digest while the
    // worker reconstructs the bearer value just before rendering the mail.
    { algorithm: 'HS256', noTimestamp: true },
  );
}

export function digestInvitationToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function invitationTokenMatches(stored: unknown, token: string): boolean {
  if (typeof stored !== 'string') return false;
  const expectedDigest = Buffer.from(digestInvitationToken(token), 'utf8');
  const suppliedDigest = Buffer.from(stored, 'utf8');
  return (
    suppliedDigest.length === expectedDigest.length
    && crypto.timingSafeEqual(suppliedDigest, expectedDigest)
  );
}

function materializeInvitationToken(current: {
  emailVerificationToken: string | null;
  emailVerificationInvitationId: string | null;
  emailVerificationExpires: Date | null;
  companyId: string;
  id: string;
}): string | null {
  if (!current.emailVerificationToken || !current.emailVerificationExpires) return null;
  if (current.emailVerificationInvitationId) {
    const reconstructed = buildInvitationToken({
      companyId: current.companyId,
      userId: current.id,
      invitationId: current.emailVerificationInvitationId,
      expiresAt: current.emailVerificationExpires,
    });
    if (invitationTokenMatches(current.emailVerificationToken, reconstructed)) return reconstructed;
  }
  return null;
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
  const isSelfRegistration = (input.reason === 'CREATE' || input.reason === 'RESEND')
    && isSelfRegistrationLifecycleUser(input.user);
  if (
    effectiveDeletedAt !== null
    || (!effectiveIsActive && !isSelfRegistration)
    || effectiveStatus !== UserStatus.PENDING
    // Never permit a mutation to roll a verified snapshot back to unverified.
    || input.user.emailVerified
  ) {
    throw new ConflictError(
      'Invitation target is not eligible for delivery',
      'INVITATION_TARGET_INELIGIBLE',
    );
  }
  if (input.user.emailDeliveryComplaintAt) {
    throw new ConflictError(
      'Invitation delivery requires recipient re-consent after a complaint',
      'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
    );
  }
  const complainedInvitation = await tx.notificationOutbox.findFirst({
    where: {
      companyId: input.companyId,
      recipientId: input.user.id,
      eventType: TENANT_ACCESS_INVITATION_EVENT,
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
    && input.user.emailVerificationExpires > now
    && input.user.emailVerificationInvitationId,
  );
  const invitationId = tokenIsValid && input.user.emailVerificationInvitationId
    ? input.user.emailVerificationInvitationId
    : crypto.randomUUID();
  const expiresAt = tokenIsValid
    ? input.user.emailVerificationExpires!
    : new Date(now.getTime() + INVITATION_TOKEN_TTL_MS);
  const token = tokenIsValid && input.user.emailVerificationInvitationId
    ? materializeInvitationToken({
      emailVerificationToken: input.user.emailVerificationToken!,
      emailVerificationInvitationId: input.user.emailVerificationInvitationId,
      emailVerificationExpires: expiresAt,
      companyId: input.companyId,
      id: input.user.id,
    }) ?? buildInvitationToken({
      companyId: input.companyId,
      userId: input.user.id,
      invitationId,
      expiresAt,
    })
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
      OR: [
        { status: { in: [
          NotificationOutboxStatus.PENDING,
          NotificationOutboxStatus.PROCESSING,
          NotificationOutboxStatus.QUARANTINED,
        ] } },
        { deliveryStatus: { in: [
          NotificationDeliveryStatus.SUBMITTING,
          NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        ] } },
      ],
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
        status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.QUARANTINED] },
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
      emailVerificationToken: digestInvitationToken(token),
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
  const deliveryCorrelation = buildConfiguredEmailDeliveryCorrelation(input.companyId, deliveryId);
  const outbox = await tx.notificationOutbox.create({
    data: {
      id: deliveryId,
      companyId: input.companyId,
      facilityId: null,
      domainEventId: deliveryCorrelation,
      eventType: TENANT_ACCESS_INVITATION_EVENT,
      recipientId: input.user.id,
      recipientNameSnapshot: 'template:tenant-access-invitation',
      recipientEmailSnapshot: null,
      channel: NotificationOutboxChannel.EMAIL,
      actionUrl: '/verify-email',
      title: 'TENANT_ACCESS_INVITATION',
      message: 'TENANT_ACCESS_INVITATION',
      payload: Prisma.DbNull,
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
  NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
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
    'status' | 'isActive' | 'deletedAt' | 'emailVerified' | 'emailVerificationResendAvailableAt' | 'emailDeliveryComplaintAt'
  >,
  row: any | null,
  now = new Date(),
): InvitationSummary | null {
  if (!row?.deliveryStatus || !row?.status) return null;
  const expired = row.invitationExpiresAt instanceof Date
    && row.invitationExpiresAt <= now
    && ![
      NotificationDeliveryStatus.CONFIRMED,
      NotificationDeliveryStatus.COMPLAINED,
    ].includes(row.deliveryStatus);
  const status = user.emailVerified || row.deliveryStatus === NotificationDeliveryStatus.CONFIRMED
    ? NotificationDeliveryStatus.CONFIRMED
    : user.emailDeliveryComplaintAt
      ? NotificationDeliveryStatus.COMPLAINED
      : expired ? NotificationDeliveryStatus.EXPIRED : row.deliveryStatus;
  const resendAvailableAt = user.emailVerificationResendAvailableAt;
  const active = row.status === NotificationOutboxStatus.PENDING
    || row.status === NotificationOutboxStatus.PROCESSING
    || row.status === NotificationOutboxStatus.QUARANTINED;
  const terminal = row.status === NotificationOutboxStatus.SENT
    || row.status === NotificationOutboxStatus.FAILED
    || row.status === NotificationOutboxStatus.DEAD_LETTER;
  const eligibleUser = user.status === UserStatus.PENDING
    && user.isActive
    && user.deletedAt === null
    && !user.emailVerified
    && !user.emailDeliveryComplaintAt;
  return {
    outboxId: row.id,
    version: iso(row.updatedAt)!,
    status,
    executionStatus: row.status,
    lastAttemptAt: iso(row.lastAttemptAt),
    submittedAt: iso(row.submittedAt),
    nextRetryAt: invitationNextRetryAt(row, status, now),
    resendAvailableAt: iso(resendAvailableAt),
    quarantinedAt: iso(row.quarantinedAt),
    reconciliationDecision: row.reconciliationDecision ?? null,
    resendAllowed: eligibleUser
      && status !== NotificationDeliveryStatus.COMPLAINED
      && status !== NotificationDeliveryStatus.SUBMISSION_UNKNOWN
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

function remainingInvitationLifetime(expiresAt: Date, now: Date): string {
  const minutes = Math.max(1, Math.floor((expiresAt.getTime() - now.getTime()) / 60_000));
  if (minutes < 120) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.max(1, Math.floor(minutes / 60));
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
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
      ...(row.submissionAttemptId
        ? {
          deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
          submissionAttemptId: row.submissionAttemptId,
        }
        : allowTerminalCurrent
          ? {}
          : { deliveryStatus: { notIn: [
            NotificationDeliveryStatus.CONFIRMED,
            NotificationDeliveryStatus.EXPIRED,
            NotificationDeliveryStatus.COMPLAINED,
            NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
          ] } }),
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

async function withRecipientSubmissionLock<T>(
  db: any,
  row: ClaimedInvitationRow,
  run: (lockedDb: any) => Promise<T>,
  onLockUnavailable: () => Promise<T> | T,
): Promise<T> {
  if (typeof db.$transaction !== 'function') return run(db);
  try {
    return await db.$transaction(async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        if (typeof tx.$executeRawUnsafe === 'function') {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${INVITATION_RECIPIENT_LOCK_TIMEOUT_MS}ms'`);
        }
        const locked = await tx.$queryRaw(Prisma.sql`
          SELECT "id"
            FROM "users"
           WHERE "id" = ${row.recipientId}
             AND "companyId" = ${row.companyId}
           FOR UPDATE
        `) as Array<{ id: string }>;
        if (locked.length !== 1) {
          return terminalizeInvalidRecipient(
            tx,
            row,
            NotificationDeliveryStatus.DROPPED,
            'INVITATION_RECIPIENT_UNAVAILABLE',
            new Date(),
          ) as T;
        }
      }
      return run(tx);
    }, {
      maxWait: 5_000,
      timeout: INVITATION_SUBMISSION_LEASE_MS + 10_000,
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

export async function processInvitationOutboxRow(
  db: any,
  row: ClaimedInvitationRow,
  now = new Date(),
  clock: () => Date = () => new Date(),
): Promise<'sent' | 'retry' | 'dead' | 'unknown' | 'lost_lease'> {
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
  const invitationExpiresAt = row.invitationExpiresAt;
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
      emailDeliveryComplaintAt: true,
      role: true,
      invitedById: true,
      passwordHash: true,
    },
  });
  if (
    !current
    || current.companyId !== row.companyId
    || current.deletedAt
    || (!current.isActive && !isSelfRegistrationLifecycleUser(current))
  ) {
    return terminalizeInvalidRecipient(db, row, NotificationDeliveryStatus.DROPPED, 'INVITATION_RECIPIENT_UNAVAILABLE', now);
  }
  if (current.emailDeliveryComplaintAt) {
    return terminalizeInvalidRecipient(
      db,
      row,
      NotificationDeliveryStatus.DROPPED,
      'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
      now,
    );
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
  const transportProfile = getTenantAccessInvitationTransportProfile();
  const usesSendGrid = transportProfile === 'sendgrid_invitation';
  if (!isEmailTransportProfileReady(transportProfile)) {
    const finalized = await guardedFinalize(db, row, {
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      deliveryStatusAt: preSubmitAt,
      availableAt: retryAvailableAt(row.attemptCount, preSubmitAt),
      processedAt: null,
      lockExpiresAt: null,
      lockToken: null,
      submissionDeadlineAt: null,
      lastError: usesSendGrid ? 'SENDGRID_INVITATION_SMTP_UNAVAILABLE' : 'INVITATION_SMTP_UNAVAILABLE',
    });
    return finalized ? 'retry' : 'lost_lease';
  }
  if (usesSendGrid && await isSendGridInvitationSenderDisabled()) {
    const finalized = await guardedFinalize(db, row, {
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      deliveryStatusAt: preSubmitAt,
      availableAt: retryAvailableAt(row.attemptCount, preSubmitAt),
      processedAt: null,
      lockExpiresAt: null,
      lockToken: null,
      submissionDeadlineAt: null,
      lastError: 'SENDGRID_INVITATION_SENDER_DISABLED',
    });
    return finalized ? 'retry' : 'lost_lease';
  }
  let transportCorrelationId: string;
  try {
    // Mint from the durable tenant/outbox identity at submission time. This
    // keeps rows queued before provider enablement callback-resolvable without
    // trusting a legacy domainEventId or silently falling back to a UUID.
    transportCorrelationId = buildConfiguredEmailDeliveryCorrelation(row.companyId, row.id);
    const resolved = verifyEmailDeliveryCorrelation(transportCorrelationId);
    const isLegacyDefaultCorrelation = !usesSendGrid && transportCorrelationId === row.id;
    if (
      !isLegacyDefaultCorrelation
      && (!resolved || resolved.companyId !== row.companyId || resolved.outboxId !== row.id)
    ) {
      throw new Error('SENDGRID_INVITATION_CORRELATION_INVALID');
    }
  } catch {
    const finalized = await guardedFinalize(db, row, {
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      deliveryStatusAt: preSubmitAt,
      availableAt: retryAvailableAt(row.attemptCount, preSubmitAt),
      processedAt: null,
      lockExpiresAt: null,
      lockToken: null,
      submissionDeadlineAt: null,
      lastError: 'SENDGRID_INVITATION_CORRELATION_INVALID',
    });
    return finalized ? 'retry' : 'lost_lease';
  }
  // Commit the exact submission attempt before any SMTP side effect. A crash
  // after this CAS leaves a durable marker that ordinary reclaim excludes.
  const armed = await armEmailSubmission(db, row, preSubmitAt, transportCorrelationId, transportProfile);
  if (!armed) return 'lost_lease';
  const armedRow: ClaimedInvitationRow = {
    ...row,
    deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
    submissionAttemptId: armed.attemptId,
  };
  // The recipient row is the linearization boundary shared with complaint
  // persistence and resend. Holding it through the one-shot SMTP submission
  // prevents a complaint committed before submission from racing past this
  // final check. The bounded 120s lease exceeds the transport timeout budget.
  return withRecipientSubmissionLock(db, armedRow, async (lockedDb) => {
    const lockedAt = clock();
    const lockedCurrent = await lockedDb.user.findFirst({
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
        emailDeliveryComplaintAt: true,
        role: true,
        invitedById: true,
        invitedBy: { select: { name: true } },
        company: { select: { name: true } },
        passwordHash: true,
      },
    });
    if (
      !lockedCurrent
      || lockedCurrent.companyId !== row.companyId
      || lockedCurrent.deletedAt
      || (!lockedCurrent.isActive && !isSelfRegistrationLifecycleUser(lockedCurrent))
    ) {
      return terminalizeInvalidRecipient(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.DROPPED,
        'INVITATION_RECIPIENT_UNAVAILABLE',
        lockedAt,
      );
    }
    if (lockedCurrent.emailDeliveryComplaintAt) {
      return terminalizeInvalidRecipient(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.DROPPED,
        'INVITATION_COMPLAINT_RECONSENT_REQUIRED',
        lockedAt,
      );
    }
    if (lockedCurrent.emailVerified) {
      return terminalizeInvalidRecipient(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.CONFIRMED,
        'INVITATION_CONFIRMED_BEFORE_SUBMISSION',
        lockedAt,
      );
    }
    if (
      lockedCurrent.status !== UserStatus.PENDING
      || lockedCurrent.emailVerificationInvitationId !== row.invitationId
      || !lockedCurrent.emailVerificationToken
      || !lockedCurrent.emailVerificationExpires
      || lockedCurrent.emailVerificationExpires <= lockedAt
      || invitationExpiresAt <= lockedAt
    ) {
      return terminalizeInvalidRecipient(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.EXPIRED,
        'INVITATION_EXPIRED_OR_SUPERSEDED',
        lockedAt,
      );
    }
    const verificationToken = materializeInvitationToken(lockedCurrent);
    if (!verificationToken) {
      return terminalizeInvalidRecipient(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.EXPIRED,
        'INVITATION_TOKEN_UNAVAILABLE',
        lockedAt,
      );
    }
    const verificationUrl = `${config.appUrl}/verify-email?token=${encodeURIComponent(verificationToken)}`;
    // Open sign-ups share this path; they are not invited by anyone, so they get the plain verification mail.
    const invited = !isSelfRegistrationLifecycleUser(lockedCurrent);
    const rendered = renderEmailTemplate('EMAIL_VERIFICATION', {
      userName: lockedCurrent.name,
      companyName: invited ? lockedCurrent.company?.name : undefined,
      inviterName: invited ? lockedCurrent.invitedBy?.name : undefined,
      roleLabel: invited && typeof lockedCurrent.role === 'string'
        ? lockedCurrent.role.toLowerCase().replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase())
        : undefined,
      verificationUrl,
      expiresIn: remainingInvitationLifetime(lockedCurrent.emailVerificationExpires, lockedAt),
    });
    const submissionReadyAt = clock();
    if (
      lockedCurrent.emailVerificationExpires <= submissionReadyAt
      || invitationExpiresAt <= submissionReadyAt
    ) {
      return terminalizeInvalidRecipient(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.EXPIRED,
        'INVITATION_EXPIRED_BEFORE_SUBMISSION',
        submissionReadyAt,
      );
    }
    // Preserve the recipient -> outbox lock order used by complaint and
    // confirmation flows, then prove this exact durable attempt is current.
    let lockedAttempt: number;
    if (typeof lockedDb.$queryRaw === 'function') {
      lockedAttempt = (await lockedDb.$queryRaw(Prisma.sql`
          SELECT "id"
            FROM "notification_outbox"
           WHERE "id" = ${row.id}
             AND "companyId" = ${row.companyId}
             AND "status" = 'PROCESSING'
             AND "lockToken" = ${row.lockToken}
             AND "invitationId" = ${row.invitationId}
             AND "deliveryStatus" = 'SUBMITTING'
             AND "submissionAttemptId" = ${armed.attemptId}
           FOR UPDATE
        `) as Array<{ id: string }>).length;
    } else {
      const checked = await lockedDb.notificationOutbox.updateMany({
        where: {
          id: row.id,
          companyId: row.companyId,
          status: NotificationOutboxStatus.PROCESSING,
          lockToken: row.lockToken,
          invitationId: row.invitationId,
          deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
          submissionAttemptId: armed.attemptId,
        },
        data: { lockExpiresAt: armed.deadlineAt },
      });
      lockedAttempt = checked.count;
    }
    if (lockedAttempt !== 1) return 'lost_lease';
    if (usesSendGrid && await isSendGridInvitationSenderDisabledForSubmission(lockedDb)) {
      const disabledAt = clock();
      const finalized = await guardedFinalize(lockedDb, armedRow, {
        status: NotificationOutboxStatus.PENDING,
        deliveryStatus: NotificationDeliveryStatus.DEFERRED,
        deliveryStatusAt: disabledAt,
        availableAt: retryAvailableAt(row.attemptCount, disabledAt),
        processedAt: null,
        lockExpiresAt: null,
        lockToken: null,
        submissionDeadlineAt: null,
        lastError: 'SENDGRID_INVITATION_SENDER_DISABLED',
      });
      return finalized ? 'retry' : 'lost_lease';
    }
    let result;
    try {
      result = await sendMail({
        to: lockedCurrent.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        correlationId: armed.transportCorrelationId,
        transportMessageId: armed.transportMessageId,
      }, { maxAttempts: 1, transportProfile });
    } catch (error) {
      const completedAt = clock();
      const ambiguous = !isTypedSubmissionError(error)
        || (error as any).state === 'unknown'
        || error.code === 'EMAIL_SUBMISSION_UNKNOWN'
        || error.code === 'EMAIL_PROVIDER_RESPONSE_INVALID';
      if (ambiguous) {
        const quarantined = await quarantineEmailSubmission(
          lockedDb,
          armedRow,
          armed.attemptId,
          safeSubmissionCode(error),
          completedAt,
        );
        return quarantined ? 'unknown' : 'lost_lease';
      }
      const retryable = error.retryable;
      const exhausted = row.attemptCount >= MAX_OUTBOX_ATTEMPTS;
      const shouldRetry = retryable && !exhausted;
      const finalized = await guardedFinalize(lockedDb, armedRow, {
        status: shouldRetry ? NotificationOutboxStatus.PENDING : NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: shouldRetry ? NotificationDeliveryStatus.DEFERRED : NotificationDeliveryStatus.DROPPED,
        deliveryStatusAt: completedAt,
        availableAt: shouldRetry ? retryAvailableAt(row.attemptCount, completedAt) : row.invitationExpiresAt,
        processedAt: shouldRetry ? null : completedAt,
        lockExpiresAt: null,
        lockToken: null,
        submissionDeadlineAt: null,
        lastError: safeSubmissionCode(error),
      });
      if (!finalized) return 'lost_lease';
      return shouldRetry ? 'retry' : 'dead';
    }

    // Finalization is deliberately outside the transport catch. If this DB
    // update or its transaction commit fails after SMTP acceptance, the
    // committed SUBMITTING marker remains and a future drain cannot resend it.
    const completedAt = clock();
    const finalized = await guardedFinalize(lockedDb, armedRow, {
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
    });
    return finalized ? 'sent' : 'lost_lease';
  }, async () => {
    // No recipient lock means SMTP was not called. Disarm this exact attempt
    // with CAS; only this definitely pre-submit path may return to PENDING.
    const deferredAt = clock();
    const finalized = await guardedFinalize(db, armedRow, {
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      deliveryStatusAt: deferredAt,
      availableAt: retryAvailableAt(row.attemptCount, deferredAt),
      processedAt: null,
      lockExpiresAt: null,
      lockToken: null,
      submissionDeadlineAt: null,
      lastError: 'INVITATION_RECIPIENT_LOCK_UNAVAILABLE',
    });
    return finalized ? 'retry' : 'lost_lease';
  });
}

export async function confirmInvitationInTransaction(
  tx: any,
  current: InvitationLifecycleUser,
  token: string,
  now = new Date(),
): Promise<boolean> {
  const isSelfRegistration = isSelfRegistrationLifecycleUser(current);
  let selfRegistrationCompany: { id: string; name: string; subdomain: string; status: string; isActive: boolean; plan?: string } | null = null;
  if (
    current.deletedAt
    || (!current.isActive && !isSelfRegistration)
    || current.status !== UserStatus.PENDING
    || current.emailVerified
    || !invitationTokenMatches(current.emailVerificationToken, token)
    || !current.emailVerificationExpires
    || current.emailVerificationExpires <= now
  ) return false;
  const invitationId = current.emailVerificationInvitationId;
  if (isSelfRegistration) {
    if (
      typeof tx.$queryRaw !== 'function'
      || typeof tx.company?.findFirst !== 'function'
      || typeof tx.company?.updateMany !== 'function'
    ) return false;
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "companies"
      WHERE "id" = ${current.companyId}
      FOR UPDATE
    `);
    const company = await tx.company.findFirst({
      where: { id: current.companyId },
      select: { id: true, name: true, subdomain: true, status: true, isActive: true, plan: true },
    });
    if (!company || company.status !== 'pending' || company.isActive !== false) return false;
    selfRegistrationCompany = company;
  }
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
      emailVerificationToken: digestInvitationToken(token),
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
  if (isSelfRegistration && selfRegistrationCompany?.plan === 'free') {
    // Open sign-up: verification activates the Free plan; no operator review mail.
    await activateFreeSelfRegistration(tx, {
      companyId: current.companyId,
      ownerUserId: current.id,
      now,
      eventDedupeKey: `email-verified:${current.emailVerificationInvitationId || current.id}`,
    });
  } else if (
    isSelfRegistration
  ) {
    const verification = await markEvaluationEmailVerified(tx, {
      companyId: current.companyId,
      ownerUserId: current.id,
      now,
      eventDedupeKey: `email-verified:${current.emailVerificationInvitationId || current.id}`,
    });
    if (!verification.transitioned) throw new Error('SELF_REGISTRATION_COMPANY_STATE_CHANGED');
    const adminReviewUrl = evaluationAdminReviewUrl();
    await tx.notificationOutbox.create({
      data: {
        companyId: current.companyId,
        facilityId: null,
        domainEventId: `evaluation-review-request:${verification.enrollment.id}`,
        eventType: EVALUATION_REVIEW_REQUEST_EVENT,
        recipientId: null,
        recipientNameSnapshot: 'Neryth Platform Review',
        recipientEmailSnapshot: EVALUATION_REVIEW_RECIPIENT,
        channel: NotificationOutboxChannel.EMAIL,
        actionUrl: new URL(adminReviewUrl).pathname,
        title: '30-day evaluation review request',
        message: 'A verified evaluation request is awaiting platform-admin review.',
        payload: {
          companyName: selfRegistrationCompany!.name,
          workspaceCode: selfRegistrationCompany!.subdomain,
          ownerName: current.name,
          ownerEmail: current.email,
          verifiedAt: now.toISOString(),
        },
        status: NotificationOutboxStatus.PENDING,
        deliveryStatus: NotificationDeliveryStatus.QUEUED,
        availableAt: now,
      },
    });
  }
  if (invitationId) {
    if (typeof tx.$executeRaw === 'function') {
      const correlated = await tx.$executeRaw(Prisma.sql`
        UPDATE "notification_outbox"
           SET "deliveryStatus" = 'CONFIRMED',
               "deliveryStatusAt" = ${now},
               "status" = CASE
                 WHEN "status" = 'QUARANTINED' OR "deliveryStatus" IN ('SUBMITTING', 'SUBMISSION_UNKNOWN')
                   THEN 'SENT'::"NotificationOutboxStatus"
                 WHEN "status" = 'PENDING' THEN 'DEAD_LETTER'::"NotificationOutboxStatus"
                 ELSE "status"
               END,
               "processedAt" = CASE
                 WHEN "status" IN ('PENDING', 'QUARANTINED') OR "deliveryStatus" IN ('SUBMITTING', 'SUBMISSION_UNKNOWN')
                   THEN ${now}
                 ELSE "processedAt"
               END,
               "lockExpiresAt" = CASE
                 WHEN "status" IN ('PENDING', 'QUARANTINED') OR "deliveryStatus" IN ('SUBMITTING', 'SUBMISSION_UNKNOWN')
                   THEN NULL
                 ELSE "lockExpiresAt"
               END,
               "lockToken" = CASE
                 WHEN "status" IN ('PENDING', 'QUARANTINED') OR "deliveryStatus" IN ('SUBMITTING', 'SUBMISSION_UNKNOWN')
                   THEN NULL
                 ELSE "lockToken"
               END,
               "submissionDeadlineAt" = CASE
                 WHEN "deliveryStatus" IN ('SUBMITTING', 'SUBMISSION_UNKNOWN') THEN NULL
                 ELSE "submissionDeadlineAt"
               END,
               "lastError" = CASE
                 WHEN "status" = 'PENDING' THEN 'INVITATION_CONFIRMED_BEFORE_SUBMISSION'
                 WHEN "status" = 'QUARANTINED' OR "deliveryStatus" IN ('SUBMITTING', 'SUBMISSION_UNKNOWN') THEN NULL
                 ELSE "lastError"
               END,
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
      const ambiguous = await tx.notificationOutbox.updateMany({
        where: {
          companyId: current.companyId,
          recipientId: current.id,
          eventType: TENANT_ACCESS_INVITATION_EVENT,
          invitationId,
          deliveryStatus: { in: [
            NotificationDeliveryStatus.SUBMITTING,
            NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
          ] },
        },
        data: {
          status: NotificationOutboxStatus.SENT,
          deliveryStatus: NotificationDeliveryStatus.CONFIRMED,
          deliveryStatusAt: now,
          processedAt: now,
          lockExpiresAt: null,
          lockToken: null,
          submissionDeadlineAt: null,
          lastError: null,
        },
      });
      const confirmed = await tx.notificationOutbox.updateMany({
        where: {
          companyId: current.companyId,
          recipientId: current.id,
          eventType: TENANT_ACCESS_INVITATION_EVENT,
          invitationId,
          deliveryStatus: { not: NotificationDeliveryStatus.EXPIRED },
          status: { not: NotificationOutboxStatus.QUARANTINED },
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
      const affected = Number(ambiguous?.count ?? 0)
        + Number(confirmed?.count ?? 0)
        + Number(terminalized?.count ?? 0);
      if (!(affected >= 1)) {
        throw new Error('INVITATION_CORRELATION_MISSING');
      }
    }
  }
  return true;
}

const TRANSITIONS: Readonly<Record<NotificationDeliveryStatus, ReadonlySet<NotificationDeliveryStatus>>> = {
  QUEUED: new Set(['SMTP_ACCEPTED', 'DEFERRED', 'DROPPED', 'CONFIRMED', 'EXPIRED']),
  SUBMITTING: new Set(['SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  SUBMISSION_UNKNOWN: new Set(['SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  DEFERRED: new Set(['SMTP_ACCEPTED', 'DEFERRED', 'PROVIDER_DELIVERED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  SMTP_ACCEPTED: new Set(['SMTP_ACCEPTED', 'PROVIDER_DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  PROVIDER_DELIVERED: new Set(['BOUNCED', 'COMPLAINED', 'CONFIRMED', 'EXPIRED']),
  BOUNCED: new Set(['CONFIRMED', 'EXPIRED']),
  DROPPED: new Set(['CONFIRMED', 'EXPIRED']),
  COMPLAINED: new Set(['CONFIRMED', 'EXPIRED']),
  CONFIRMED: new Set(['CONFIRMED', 'COMPLAINED']),
  EXPIRED: new Set(['EXPIRED', 'COMPLAINED']),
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
  // Complaint is recipient-level suppression truth. A provider callback may
  // arrive after local expiry even when its occurredAt predates that expiry;
  // discarding it would permit future mail without renewed consent.
  if (
    (from === NotificationDeliveryStatus.EXPIRED || from === NotificationDeliveryStatus.CONFIRMED)
    && to === NotificationDeliveryStatus.COMPLAINED
  ) return true;
  if (currentStatusAt && eventTime < currentStatusAt) return false;
  return TRANSITIONS[from as NotificationDeliveryStatus].has(to as NotificationDeliveryStatus);
}
