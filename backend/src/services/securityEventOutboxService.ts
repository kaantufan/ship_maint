import crypto from 'node:crypto';
import {
  NotificationDeliveryStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
  Prisma,
} from '@prisma/client';
import { config } from '../config';
import { sendMail } from '../config/email';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { renderEmailTemplate } from '../templates/emailTemplates';
import { ConflictError } from '../utils/errors';
import { safeEmailErrorMetadata } from '../utils/emailSafety';
import { buildConfiguredEmailDeliveryCorrelation } from './emailDeliveryCorrelation';
import {
  armEmailSubmission,
  quarantineEmailSubmission,
} from './emailSubmissionQuarantineService';

export const SECURITY_PASSWORD_RESET = 'SECURITY_PASSWORD_RESET' as const;
export const SECURITY_NEW_DEVICE_LOGIN = 'SECURITY_NEW_DEVICE_LOGIN' as const;
export const SECURITY_DEVICE_DELETION_CONFIRMATION = 'SECURITY_DEVICE_DELETION_CONFIRMATION' as const;
export const SECURITY_PASSWORD_CHANGED = 'SECURITY_PASSWORD_CHANGED' as const;
export const SECURITY_EMAIL_CHANGE_NEW = 'SECURITY_EMAIL_CHANGE_NEW' as const;
export const SECURITY_EMAIL_CHANGE_OLD = 'SECURITY_EMAIL_CHANGE_OLD' as const;
export const SECURITY_ACCOUNT_DEACTIVATED = 'SECURITY_ACCOUNT_DEACTIVATED' as const;

export const SECURITY_EVENT_TYPES = [
  SECURITY_PASSWORD_RESET,
  SECURITY_NEW_DEVICE_LOGIN,
  SECURITY_DEVICE_DELETION_CONFIRMATION,
  SECURITY_PASSWORD_CHANGED,
  SECURITY_EMAIL_CHANGE_NEW,
  SECURITY_EMAIL_CHANGE_OLD,
  SECURITY_ACCOUNT_DEACTIVATED,
] as const;

export type SecurityEventType = typeof SECURITY_EVENT_TYPES[number];
export type SecurityActionPurpose = 'password-reset' | 'device-deletion' | 'email-change';

const SECURITY_ACTION_TTL_MS = 60 * 60 * 1000;
const NEW_DEVICE_ALERT_TTL_MS = 24 * 60 * 60 * 1000;
const SECURITY_OUTBOX_MAX_ATTEMPTS = 5;
const SECURITY_RECIPIENT_LOCK_TIMEOUT_MS = 5_000;
const SECURITY_SUBMISSION_TRANSACTION_TIMEOUT_MS = 130_000;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECURITY_TOKEN_CONTEXT = 'neryth-security-action-v1\n';

export interface SecurityActionClaims {
  version: 1;
  purpose: SecurityActionPurpose;
  companyId: string;
  userId: string;
  subjectId: string;
  intentId: string;
  expiresAt: number;
}

export interface PreparedSecurityAction {
  intentId: string;
  expiresAt: Date;
  tokenDigest: string;
}

export interface SecurityEmailRecipient {
  id: string;
  companyId: string;
  email: string;
  name: string;
  isActive: boolean;
  deletedAt: Date | null;
  emailDeliveryComplaintAt?: Date | null;
  pendingEmail?: string | null;
}

export interface SecurityOutboxRow {
  id: string;
  domainEventId: string;
  companyId: string;
  eventType: string;
  recipientId: string | null;
  recipientEmailSnapshot: string | null;
  channel: NotificationOutboxChannel | string;
  payload: unknown;
  status: NotificationOutboxStatus | string;
  attemptCount: number;
  availableAt: Date;
  lockToken: string;
  invitationId?: string | null;
  invitationExpiresAt?: Date | null;
  deliveryStatus?: NotificationDeliveryStatus | null;
  submissionAttemptId?: string | null;
}

interface SecurityPayload extends Prisma.InputJsonObject {
  sessionId?: string;
  browser?: string;
  os?: string;
  deviceType?: string;
  ipAddress?: string;
  occurredAt?: string;
  reason?: string;
  newEmail?: string;
}

export interface SecurityOutboxMutationDb {
  notificationOutbox: SecurityOutboxUpdateDb['notificationOutbox'] & {
    create(args: {
      data: Prisma.NotificationOutboxUncheckedCreateInput;
      select: { id: true };
    }): PromiseLike<{ id: string }>;
  };
}

export interface SecurityOutboxUpdateDb {
  notificationOutbox: {
    updateMany(args: Prisma.NotificationOutboxUpdateManyArgs): Promise<{ count: number }>;
  };
}

export class SecurityEmailSuppressedError extends ConflictError {
  constructor() {
    super(
      'Security email delivery requires recipient re-consent after a complaint',
      'SECURITY_EMAIL_COMPLAINT_SUPPRESSED',
    );
    this.name = 'SecurityEmailSuppressedError';
  }
}

function tokenSecret(): string {
  if (config.jwtSecret) return config.jwtSecret;
  if (process.env.NODE_ENV === 'test') return 'neryth-test-security-action-secret-at-least-32-chars';
  throw new Error('JWT_SECRET_REQUIRED_FOR_SECURITY_ACTIONS');
}

function canonicalClaims(input: SecurityActionClaims): string {
  return JSON.stringify({
    version: input.version,
    purpose: input.purpose,
    companyId: input.companyId,
    userId: input.userId,
    subjectId: input.subjectId,
    intentId: input.intentId,
    expiresAt: input.expiresAt,
  });
}

export function buildSecurityActionToken(input: {
  purpose: SecurityActionPurpose;
  companyId: string;
  userId: string;
  subjectId: string;
  intentId: string;
  expiresAt: Date;
}): string {
  const claims: SecurityActionClaims = {
    version: 1,
    purpose: input.purpose,
    companyId: input.companyId,
    userId: input.userId,
    subjectId: input.subjectId,
    intentId: input.intentId,
    expiresAt: input.expiresAt.getTime(),
  };
  const encoded = Buffer.from(canonicalClaims(claims), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', tokenSecret())
    .update(SECURITY_TOKEN_CONTEXT, 'utf8')
    .update(encoded, 'utf8')
    .digest('base64url');
  return `${encoded}.${signature}`;
}

export function digestSecurityActionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifySecurityActionToken(
  token: unknown,
  expectedPurpose: SecurityActionPurpose,
  now = new Date(),
): SecurityActionClaims | null {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const [encoded, suppliedText, extra] = token.split('.');
  if (!encoded || !suppliedText || extra !== undefined) return null;
  const supplied = Buffer.from(suppliedText, 'base64url');
  const expected = crypto.createHmac('sha256', tokenSecret())
    .update(SECURITY_TOKEN_CONTEXT, 'utf8')
    .update(encoded, 'utf8')
    .digest();
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SecurityActionClaims>;
    if (
      claims.version !== 1
      || claims.purpose !== expectedPurpose
      || !OPAQUE_ID.test(String(claims.companyId ?? ''))
      || !OPAQUE_ID.test(String(claims.userId ?? ''))
      || !OPAQUE_ID.test(String(claims.subjectId ?? ''))
      || !OPAQUE_ID.test(String(claims.intentId ?? ''))
      || typeof claims.expiresAt !== 'number'
      || !Number.isSafeInteger(claims.expiresAt)
      || claims.expiresAt <= now.getTime()
    ) return null;
    return claims as SecurityActionClaims;
  } catch {
    return null;
  }
}

export function prepareSecurityAction(input: {
  purpose: SecurityActionPurpose;
  companyId: string;
  userId: string;
  subjectId: string;
  now?: Date;
  intentId?: string;
  expiresAt?: Date;
}): PreparedSecurityAction {
  const now = input.now ?? new Date();
  const intentId = input.intentId ?? crypto.randomUUID();
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + SECURITY_ACTION_TTL_MS);
  const token = buildSecurityActionToken({ ...input, intentId, expiresAt });
  return { intentId, expiresAt, tokenDigest: digestSecurityActionToken(token) };
}

export function isSecurityEventType(value: unknown): value is SecurityEventType {
  return typeof value === 'string' && (SECURITY_EVENT_TYPES as readonly string[]).includes(value);
}

function securityDomainEventId(eventType: SecurityEventType, recipientId: string, intentId: string): string {
  return `${eventType}:${recipientId}:${intentId}`;
}

async function createSecurityOutboxRow(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  eventType: SecurityEventType;
  intentId: string;
  expiresAt: Date;
  payload?: SecurityPayload;
  recipientEmailSnapshot?: string | null;
  now: Date;
}): Promise<{ id: string }> {
  return tx.notificationOutbox.create({
    data: {
      companyId: input.companyId,
      facilityId: null,
      domainEventId: securityDomainEventId(input.eventType, input.recipientId, input.intentId),
      eventType: input.eventType,
      recipientId: input.recipientId,
      recipientNameSnapshot: `template:${input.eventType.toLowerCase()}`,
      recipientEmailSnapshot: input.recipientEmailSnapshot ?? null,
      channel: NotificationOutboxChannel.EMAIL,
      // Security links are reconstructed from live state only at send time.
      // Relative, token-free placeholder required by the durable outbox DB
      // constraint. The one-time action URL is reconstructed only at send time.
      actionUrl: '/',
      title: input.eventType,
      message: input.eventType,
      payload: input.payload ? input.payload : Prisma.DbNull,
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.QUEUED,
      deliveryStatusAt: input.now,
      invitationId: input.intentId,
      invitationExpiresAt: input.expiresAt,
      availableAt: input.now,
    },
    select: { id: true },
  });
}

export async function queuePasswordResetSecurityEvent(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  intentId: string;
  expiresAt: Date;
  now?: Date;
}): Promise<{ id: string }> {
  return createSecurityOutboxRow(tx, {
    ...input,
    eventType: SECURITY_PASSWORD_RESET,
    now: input.now ?? new Date(),
  });
}

export async function queueNewDeviceLoginSecurityEvent(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  deviceSessionId: string;
  browser?: string | null;
  os?: string | null;
  deviceType: string;
  ipAddress: string;
  occurredAt: Date;
  now?: Date;
}): Promise<{ id: string }> {
  const now = input.now ?? new Date();
  const bounded = (value: string | null | undefined, max: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : undefined;
  };
  return createSecurityOutboxRow(tx, {
    companyId: input.companyId,
    recipientId: input.recipientId,
    eventType: SECURITY_NEW_DEVICE_LOGIN,
    intentId: input.deviceSessionId,
    expiresAt: new Date(now.getTime() + NEW_DEVICE_ALERT_TTL_MS),
    payload: {
      sessionId: input.deviceSessionId,
      browser: bounded(input.browser, 128),
      os: bounded(input.os, 128),
      deviceType: bounded(input.deviceType, 64) ?? 'unknown',
      ipAddress: bounded(input.ipAddress, 64) ?? 'unknown',
      occurredAt: input.occurredAt.toISOString(),
    },
    now,
  });
}

export async function queueDeviceDeletionConfirmationSecurityEvent(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  deviceSessionId: string;
  intentId: string;
  expiresAt: Date;
  now?: Date;
}): Promise<{ id: string }> {
  return createSecurityOutboxRow(tx, {
    companyId: input.companyId,
    recipientId: input.recipientId,
    eventType: SECURITY_DEVICE_DELETION_CONFIRMATION,
    intentId: input.intentId,
    expiresAt: input.expiresAt,
    payload: { sessionId: input.deviceSessionId },
    now: input.now ?? new Date(),
  });
}

export async function queuePasswordChangedSecurityEvent(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  now?: Date;
}): Promise<{ id: string }> {
  const now = input.now ?? new Date();
  return createSecurityOutboxRow(tx, {
    companyId: input.companyId,
    recipientId: input.recipientId,
    eventType: SECURITY_PASSWORD_CHANGED,
    intentId: crypto.randomUUID(),
    expiresAt: new Date(now.getTime() + NEW_DEVICE_ALERT_TTL_MS),
    now,
  });
}

export async function queueAccountDeactivatedSecurityEvent(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  recipientEmailSnapshot: string;
  now?: Date;
}): Promise<{ id: string }> {
  const now = input.now ?? new Date();
  return createSecurityOutboxRow(tx, {
    companyId: input.companyId,
    recipientId: input.recipientId,
    recipientEmailSnapshot: input.recipientEmailSnapshot,
    eventType: SECURITY_ACCOUNT_DEACTIVATED,
    intentId: crypto.randomUUID(),
    expiresAt: new Date(now.getTime() + NEW_DEVICE_ALERT_TTL_MS),
    now,
  });
}

export async function queueEmailChangeSecurityEvents(tx: SecurityOutboxMutationDb, input: {
  companyId: string;
  recipientId: string;
  oldEmail: string;
  newEmail: string;
  intentId: string;
  expiresAt: Date;
  now?: Date;
}): Promise<{ newEmailOutboxId: string; oldEmailOutboxId: string }> {
  const now = input.now ?? new Date();
  const newEmail = await createSecurityOutboxRow(tx, {
    companyId: input.companyId,
    recipientId: input.recipientId,
    eventType: SECURITY_EMAIL_CHANGE_NEW,
    intentId: input.intentId,
    expiresAt: input.expiresAt,
    now,
  });
  const oldEmail = await createSecurityOutboxRow(tx, {
    companyId: input.companyId,
    recipientId: input.recipientId,
    recipientEmailSnapshot: input.oldEmail,
    eventType: SECURITY_EMAIL_CHANGE_OLD,
    intentId: input.intentId,
    expiresAt: input.expiresAt,
    payload: { newEmail: input.newEmail },
    now,
  });
  return { newEmailOutboxId: newEmail.id, oldEmailOutboxId: oldEmail.id };
}

function payloadOf(row: SecurityOutboxRow): SecurityPayload {
  if (!row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) return {};
  const input = row.payload as Record<string, unknown>;
  const bounded = (value: unknown, max: number): string | undefined => (
    typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined
  );
  const sessionId = typeof input.sessionId === 'string' && OPAQUE_ID.test(input.sessionId)
    ? input.sessionId
    : undefined;
  const occurredAt = bounded(input.occurredAt, 64);
  return {
    sessionId,
    browser: bounded(input.browser, 128),
    os: bounded(input.os, 128),
    deviceType: bounded(input.deviceType, 64),
    ipAddress: bounded(input.ipAddress, 64),
    occurredAt: occurredAt && Number.isFinite(new Date(occurredAt).getTime()) ? occurredAt : undefined,
    reason: bounded(input.reason, 128),
    newEmail: bounded(input.newEmail, 320),
  };
}

function retryAt(attemptCount: number, now: Date): Date {
  const seconds = Math.min(30 * 60, 5 * Math.pow(6, Math.max(0, attemptCount - 1)));
  return new Date(now.getTime() + seconds * 1000);
}

async function finalize(
  db: any,
  row: SecurityOutboxRow,
  data: Record<string, unknown>,
  attemptId?: string,
): Promise<boolean> {
  const updated = await db.notificationOutbox.updateMany({
    where: {
      id: row.id,
      companyId: row.companyId,
      eventType: row.eventType,
      status: NotificationOutboxStatus.PROCESSING,
      lockToken: row.lockToken,
      ...(attemptId ? {
        deliveryStatus: NotificationDeliveryStatus.SUBMITTING,
        submissionAttemptId: attemptId,
      } : {}),
    },
    data,
  });
  return updated.count === 1;
}

async function terminalize(
  db: any,
  row: SecurityOutboxRow,
  deliveryStatus: NotificationDeliveryStatus,
  reason: string,
  now: Date,
  attemptId?: string,
): Promise<'dead' | 'retry'> {
  const updated = await finalize(db, row, {
    status: NotificationOutboxStatus.DEAD_LETTER,
    deliveryStatus,
    deliveryStatusAt: now,
    processedAt: now,
    lockExpiresAt: null,
    lockToken: null,
    submissionDeadlineAt: null,
    lastError: reason,
  }, attemptId);
  return updated ? 'dead' : 'retry';
}

function typedSubmissionFailure(error: unknown): { code: string; retryable: boolean; ambiguous: boolean } {
  const safe = safeEmailErrorMetadata(error);
  const typed = error && typeof error === 'object'
    && (error as { name?: unknown }).name === 'EmailSubmissionError'
    && typeof (error as { code?: unknown }).code === 'string'
    && typeof (error as { retryable?: unknown }).retryable === 'boolean';
  const code = safe.errorCode ?? 'SECURITY_EMAIL_SUBMISSION_FAILED';
  const state = typed && typeof (error as { state?: unknown }).state === 'string'
    ? (error as { state: string }).state
    : undefined;
  return {
    code,
    retryable: typed ? (error as { retryable: boolean }).retryable : false,
    ambiguous: !typed
      || state === 'unknown'
      || code === 'EMAIL_SUBMISSION_UNKNOWN'
      || code === 'EMAIL_PROVIDER_RESPONSE_INVALID',
  };
}

async function withRecipientLock<T>(
  db: any,
  row: SecurityOutboxRow,
  run: (tx: any) => Promise<T>,
  onUnavailable: () => Promise<T>,
): Promise<T> {
  if (!row.recipientId || typeof db.$transaction !== 'function') return run(db);
  try {
    return await db.$transaction(async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        if (typeof tx.$executeRawUnsafe === 'function') {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${SECURITY_RECIPIENT_LOCK_TIMEOUT_MS}ms'`);
        }
        const locked = await tx.$queryRaw(Prisma.sql`
          SELECT "id"
            FROM "users"
           WHERE "id" = ${row.recipientId}
             AND "companyId" = ${row.companyId}
           FOR UPDATE
        `) as Array<{ id: string }>;
        if (locked.length !== 1) {
          return terminalize(tx, row, NotificationDeliveryStatus.DROPPED, 'SECURITY_RECIPIENT_UNAVAILABLE', new Date()) as T;
        }
      }
      return run(tx);
    }, {
      maxWait: SECURITY_RECIPIENT_LOCK_TIMEOUT_MS,
      timeout: SECURITY_SUBMISSION_TRANSACTION_TIMEOUT_MS,
    });
  } catch (error) {
    const value = error && typeof error === 'object'
      ? error as { code?: unknown; meta?: { code?: unknown } }
      : null;
    if (value?.code === '55P03' || (value?.code === 'P2010' && value.meta?.code === '55P03')) {
      return onUnavailable();
    }
    throw error;
  }
}

function exactExpiry(left: Date | null | undefined, right: Date): boolean {
  return left instanceof Date && left.getTime() === right.getTime();
}

async function buildLiveDelivery(
  db: any,
  row: SecurityOutboxRow,
  recipient: SecurityEmailRecipient,
  now: Date,
): Promise<{ template: SecurityEventType; data: Record<string, unknown> } | null> {
  if (!row.invitationId || !row.invitationExpiresAt || row.invitationExpiresAt <= now) return null;
  if (row.eventType === SECURITY_PASSWORD_RESET) {
    const current = await db.user.findFirst({
      where: { id: recipient.id, companyId: row.companyId, _includeDeleted: true },
      select: { passwordResetToken: true, passwordResetExpires: true },
    });
    const token = buildSecurityActionToken({
      purpose: 'password-reset',
      companyId: row.companyId,
      userId: recipient.id,
      subjectId: recipient.id,
      intentId: row.invitationId,
      expiresAt: row.invitationExpiresAt,
    });
    if (
      !current
      || current.passwordResetToken !== digestSecurityActionToken(token)
      || !exactExpiry(current.passwordResetExpires, row.invitationExpiresAt)
    ) return null;
    return {
      template: SECURITY_PASSWORD_RESET,
      data: {
        userName: recipient.name,
        resetUrl: `${config.appUrl}/reset-password?token=${encodeURIComponent(token)}`,
        expiresIn: '1 hour',
      },
    };
  }

  if (row.eventType === SECURITY_EMAIL_CHANGE_NEW) {
    const current = await db.user.findFirst({
      where: { id: recipient.id, companyId: row.companyId, _includeDeleted: true },
      select: {
        pendingEmail: true,
        pendingEmailChangeToken: true,
        pendingEmailChangeExpires: true,
        pendingEmailChangeIntentId: true,
      },
    });
    const token = buildSecurityActionToken({
      purpose: 'email-change',
      companyId: row.companyId,
      userId: recipient.id,
      subjectId: recipient.id,
      intentId: row.invitationId,
      expiresAt: row.invitationExpiresAt,
    });
    if (
      !current?.pendingEmail
      || current.pendingEmailChangeIntentId !== row.invitationId
      || current.pendingEmailChangeToken !== digestSecurityActionToken(token)
      || !exactExpiry(current.pendingEmailChangeExpires, row.invitationExpiresAt)
    ) return null;
    return {
      template: SECURITY_EMAIL_CHANGE_NEW,
      data: {
        userName: recipient.name,
        confirmUrl: `${config.appUrl}/verify-email?purpose=email-change&token=${encodeURIComponent(token)}`,
        expiresIn: '1 hour',
      },
      to: current.pendingEmail,
    } as { template: SecurityEventType; data: Record<string, unknown>; to: string };
  }

  if (row.eventType === SECURITY_EMAIL_CHANGE_OLD) {
    return {
      template: SECURITY_EMAIL_CHANGE_OLD,
      data: {
        userName: recipient.name,
        newEmail: payloadOf(row).newEmail ?? recipient.pendingEmail ?? recipient.email,
        requestedAt: now.toISOString(),
      },
    };
  }

  if (row.eventType === SECURITY_PASSWORD_CHANGED) {
    return {
      template: SECURITY_PASSWORD_CHANGED,
      data: { userName: recipient.name, occurredAt: now.toISOString() },
    };
  }

  if (row.eventType === SECURITY_ACCOUNT_DEACTIVATED) {
    return {
      template: SECURITY_ACCOUNT_DEACTIVATED,
      data: { userName: recipient.name, occurredAt: now.toISOString() },
    };
  }

  const payload = payloadOf(row);
  if (!payload.sessionId) return null;
  if (row.eventType === SECURITY_NEW_DEVICE_LOGIN) {
    if (
      row.invitationId !== payload.sessionId
      || !payload.deviceType
      || !payload.ipAddress
      || !payload.occurredAt
    ) return null;
    return {
      template: SECURITY_NEW_DEVICE_LOGIN,
      data: {
        userName: recipient.name,
        browser: payload.browser,
        os: payload.os,
        deviceType: payload.deviceType,
        ipAddress: payload.ipAddress,
        occurredAt: payload.occurredAt,
        devicesUrl: `${config.appUrl}/devices`,
      },
    };
  }

  const session = await db.deviceSession.findFirst({
    where: {
      id: payload.sessionId,
      userId: recipient.id,
      companyId: row.companyId,
      isActive: true,
    },
    select: {
      id: true,
      browser: true,
      os: true,
      deviceType: true,
      ipAddress: true,
      createdAt: true,
      deleteConfirmToken: true,
      deleteConfirmExpires: true,
    },
  });
  if (!session) return null;

  const token = buildSecurityActionToken({
    purpose: 'device-deletion',
    companyId: row.companyId,
    userId: recipient.id,
    subjectId: session.id,
    intentId: row.invitationId,
    expiresAt: row.invitationExpiresAt,
  });
  if (
    session.deleteConfirmToken !== digestSecurityActionToken(token)
    || !exactExpiry(session.deleteConfirmExpires, row.invitationExpiresAt)
  ) return null;
  return {
    template: SECURITY_DEVICE_DELETION_CONFIRMATION,
    data: {
      userName: recipient.name,
      browser: session.browser,
      os: session.os,
      deviceType: session.deviceType,
      confirmUrl: `${config.appUrl}/devices/confirm-delete?token=${encodeURIComponent(token)}`,
      expiresIn: '1 hour',
    },
  };
}

export async function processSecurityEventOutboxRow(
  db: TenantPrismaClient | any,
  row: SecurityOutboxRow,
  now = new Date(),
  clock: () => Date = () => new Date(),
): Promise<'sent' | 'dead' | 'retry' | 'unknown'> {
  if (
    !isSecurityEventType(row.eventType)
    || row.channel !== NotificationOutboxChannel.EMAIL
    || !row.recipientId
    || (row.recipientEmailSnapshot !== null
      && row.eventType !== SECURITY_EMAIL_CHANGE_OLD
      && row.eventType !== SECURITY_ACCOUNT_DEACTIVATED)
    || !row.invitationId
    || !row.invitationExpiresAt
  ) {
    return terminalize(db, row, NotificationDeliveryStatus.DROPPED, 'SECURITY_OUTBOX_ROW_INVALID', now);
  }
  if (row.invitationExpiresAt <= now) {
    return terminalize(db, row, NotificationDeliveryStatus.EXPIRED, 'SECURITY_ACTION_EXPIRED', now);
  }
  const armed = await armEmailSubmission(
    db,
    row,
    now,
    buildConfiguredEmailDeliveryCorrelation(row.companyId, row.id),
  );
  if (!armed) return 'retry';
  const armedRow = { ...row, submissionAttemptId: armed.attemptId };

  return withRecipientLock(db, armedRow, async (lockedDb) => {
    const lockedAt = clock();
    const recipient = await lockedDb.user.findFirst({
      where: { id: row.recipientId, companyId: row.companyId, _includeDeleted: true },
      select: {
        id: true,
        companyId: true,
        email: true,
        name: true,
        isActive: true,
        deletedAt: true,
        emailDeliveryComplaintAt: true,
        pendingEmail: true,
      },
    }) as SecurityEmailRecipient | null;
    if (
      !recipient
      || recipient.companyId !== row.companyId
      || ((!recipient.isActive || recipient.deletedAt)
        && row.eventType !== SECURITY_ACCOUNT_DEACTIVATED)
    ) {
      return terminalize(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.DROPPED,
        'SECURITY_RECIPIENT_UNAVAILABLE',
        lockedAt,
        armed.attemptId,
      );
    }
    if (recipient.emailDeliveryComplaintAt) {
      return terminalize(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.DROPPED,
        'EMAIL_COMPLAINT_SUPPRESSED',
        lockedAt,
        armed.attemptId,
      );
    }
    const delivery = await buildLiveDelivery(lockedDb, armedRow, recipient, lockedAt);
    if (!delivery) {
      return terminalize(
        lockedDb,
        armedRow,
        NotificationDeliveryStatus.EXPIRED,
        'SECURITY_ACTION_SUPERSEDED_OR_INVALID',
        lockedAt,
        armed.attemptId,
      );
    }

    let lockedAttempt: number;
    if (typeof lockedDb.$queryRaw === 'function') {
      lockedAttempt = (await lockedDb.$queryRaw(Prisma.sql`
        SELECT "id"
          FROM "notification_outbox"
         WHERE "id" = ${row.id}
           AND "companyId" = ${row.companyId}
           AND "recipientId" = ${row.recipientId}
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
          recipientId: row.recipientId,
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

    const rendered = renderEmailTemplate(delivery.template, delivery.data);
    let result;
    try {
      result = await sendMail({
        to: (delivery as { to?: string }).to ?? row.recipientEmailSnapshot ?? recipient.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        correlationId: armed.transportCorrelationId,
        transportMessageId: armed.transportMessageId,
      }, { maxAttempts: 1 });
    } catch (error) {
      const failure = typedSubmissionFailure(error);
      const completedAt = clock();
      if (failure.ambiguous) {
        const quarantined = await quarantineEmailSubmission(
          lockedDb,
          armedRow,
          armed.attemptId,
          failure.code,
          completedAt,
        );
        return quarantined ? 'unknown' : 'retry';
      }
      const shouldRetry = failure.retryable && row.attemptCount < SECURITY_OUTBOX_MAX_ATTEMPTS;
      const finalized = await finalize(lockedDb, armedRow, {
        status: shouldRetry ? NotificationOutboxStatus.PENDING : NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: shouldRetry ? NotificationDeliveryStatus.DEFERRED : NotificationDeliveryStatus.DROPPED,
        deliveryStatusAt: completedAt,
        availableAt: shouldRetry ? retryAt(row.attemptCount, completedAt) : row.availableAt,
        processedAt: shouldRetry ? null : completedAt,
        lockExpiresAt: null,
        lockToken: null,
        submissionDeadlineAt: null,
        lastError: failure.code,
      }, armed.attemptId);
      if (!finalized) return 'retry';
      return shouldRetry ? 'retry' : 'dead';
    }

    const completedAt = clock();
    const finalized = await finalize(lockedDb, armedRow, {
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
    }, armed.attemptId);
    return finalized ? 'sent' : 'unknown';
  }, async () => {
    const deferredAt = clock();
    const finalized = await finalize(db, armedRow, {
      status: NotificationOutboxStatus.PENDING,
      deliveryStatus: NotificationDeliveryStatus.DEFERRED,
      deliveryStatusAt: deferredAt,
      availableAt: retryAt(row.attemptCount, deferredAt),
      processedAt: null,
      lockExpiresAt: null,
      lockToken: null,
      submissionDeadlineAt: null,
      lastError: 'SECURITY_RECIPIENT_LOCK_UNAVAILABLE',
    }, armed.attemptId);
    return finalized ? 'retry' : 'unknown';
  });
}

export async function confirmSecurityEventInTransaction(
  tx: SecurityOutboxUpdateDb,
  input: {
    companyId: string;
    recipientId: string;
    eventType: typeof SECURITY_PASSWORD_RESET | typeof SECURITY_DEVICE_DELETION_CONFIRMATION | typeof SECURITY_EMAIL_CHANGE_NEW;
    intentId: string;
    now?: Date;
  },
): Promise<number> {
  const now = input.now ?? new Date();
  const result = await tx.notificationOutbox.updateMany({
    where: {
      companyId: input.companyId,
      recipientId: input.recipientId,
      eventType: input.eventType,
      invitationId: input.intentId,
      channel: NotificationOutboxChannel.EMAIL,
      deliveryStatus: { notIn: [
        NotificationDeliveryStatus.COMPLAINED,
        NotificationDeliveryStatus.EXPIRED,
      ] },
    },
    data: {
      deliveryStatus: NotificationDeliveryStatus.CONFIRMED,
      deliveryStatusAt: now,
      status: NotificationOutboxStatus.SENT,
      processedAt: now,
      lockExpiresAt: null,
      lockToken: null,
      lastError: null,
    },
  });
  // Zero rows is the supported legacy path for tokens issued before the
  // durable security outbox existed. More than one indicates corruption.
  if (result.count > 1) throw new Error('SECURITY_EVENT_CONFIRMATION_AMBIGUOUS');
  return result.count;
}

/**
 * Expire an identity action without stealing an in-flight provider lease.
 * Pending rows become terminal; processing rows retain their worker-owned
 * status/lock and are made unusable by the delivery lifecycle immediately.
 */
export async function expireSecurityEventIntentsInTransaction(
  tx: SecurityOutboxUpdateDb,
  input: {
    companyId: string;
    recipientId: string;
    eventTypes: readonly SecurityEventType[];
    intentId?: string | null;
    reason: 'SECURITY_ACTION_SUPERSEDED' | 'IDENTITY_LIFECYCLE_INVALIDATED';
    now?: Date;
  },
): Promise<void> {
  if (input.eventTypes.length === 0) return;
  const now = input.now ?? new Date();
  const eventType = input.eventTypes.length === 1
    ? input.eventTypes[0]
    : { in: [...input.eventTypes] };
  const lifecycle = {
    companyId: input.companyId,
    recipientId: input.recipientId,
    eventType,
    ...(input.intentId ? { invitationId: input.intentId } : {}),
  };

  await tx.notificationOutbox.updateMany({
    where: {
      ...lifecycle,
      status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.QUARANTINED] },
      deliveryStatus: { notIn: [
        NotificationDeliveryStatus.CONFIRMED,
        NotificationDeliveryStatus.EXPIRED,
      ] },
    },
    data: {
      status: NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: NotificationDeliveryStatus.EXPIRED,
      deliveryStatusAt: now,
      processedAt: now,
      lockExpiresAt: null,
      lockToken: null,
      lastError: input.reason,
    },
  });
  await tx.notificationOutbox.updateMany({
    where: {
      ...lifecycle,
      status: NotificationOutboxStatus.PROCESSING,
      deliveryStatus: { notIn: [
        NotificationDeliveryStatus.CONFIRMED,
        NotificationDeliveryStatus.EXPIRED,
      ] },
    },
    data: {
      deliveryStatus: NotificationDeliveryStatus.EXPIRED,
      deliveryStatusAt: now,
      lastError: input.reason,
    },
  });
}
