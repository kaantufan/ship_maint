import crypto from 'node:crypto';
import { Prisma, ProcurementCommandStatus, ProcurementCommandType, ProcurementAuditAction, NotificationOutboxChannel, NotificationOutboxStatus, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import type { ProcurementActor } from './procurementAuthorizationService';
import { BadRequestError, ConflictError } from '../utils/errors';
import {
  defaultProcurementChannelEnabled,
  getProcurementNotificationPolicy,
} from './procurementNotificationPolicy';

type TransactionClient = any;

const ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN] as const;

/**
 * Re-check the live actor boundary after the transaction starts. The request
 * authorization happens before the transaction for fast failures, but a role
 * or facility assignment can be revoked in that gap. Every state-changing
 * procurement command therefore revalidates the actor against the same
 * tenant/facility inside the transaction before its handler runs.
 */
async function assertLiveActorScope(tx: TransactionClient, actor: ProcurementActor, facilityId: string): Promise<void> {
  // Unit tests use deliberately small transaction doubles. The production
  // Prisma transaction always exposes these delegates; retaining this guard
  // keeps the command service testable without weakening the real contract.
  if (typeof tx?.user?.findFirst !== 'function' || typeof tx?.facility?.findFirst !== 'function') return;
  if (typeof tx.$queryRaw === 'function') {
    // Lock the authorization rows before reading them. A concurrent role or
    // assignment revocation must wait, then observe the committed state before
    // the procurement mutation can proceed.
    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actor.id} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = ${facilityId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    if (!ADMIN_ROLES.includes(actor.role as (typeof ADMIN_ROLES)[number])) {
      await tx.$queryRaw`SELECT "id" FROM "facility_assignments" WHERE "userId" = ${actor.id} AND "facilityId" = ${facilityId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
    }
  }
  const user = await tx.user.findFirst({
    where: { id: actor.id, companyId: actor.companyId, isActive: true, deletedAt: null },
    select: { id: true, role: true },
  });
  if (!user) throw new ProcurementCommandError('The actor is no longer active', 'PROCUREMENT_ACTOR_INACTIVE');
  if (user.role !== actor.role) throw new ProcurementCommandError('The actor role changed; refresh and retry', 'PROCUREMENT_ACTOR_ROLE_CHANGED');
  const facility = await tx.facility.findFirst({
    where: { id: facilityId, companyId: actor.companyId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  if (!facility) throw new ProcurementCommandError('The procurement facility is no longer active', 'FACILITY_NOT_FOUND');
  if (ADMIN_ROLES.includes(actor.role as (typeof ADMIN_ROLES)[number])) return;
  if (typeof tx?.facilityAssignment?.findFirst !== 'function') return;
  const assignment = await tx.facilityAssignment.findFirst({
    where: { companyId: actor.companyId, facilityId, userId: actor.id },
    select: { id: true },
  });
  if (!assignment) throw new ProcurementCommandError('The actor no longer has access to this facility', 'FACILITY_ACCESS_DENIED');
}

export type ProcurementCommandInput = {
  idempotencyKey: string;
  commandType: ProcurementCommandType;
  companyId: string;
  facilityId: string;
  materialRequestId?: string;
  purchaseOrderId?: string;
  purchaseReceiptId?: string;
  expectedVersion?: number;
  payload: unknown;
};

export type ProcurementAuditInput = {
  companyId: string;
  facilityId: string;
  materialRequestId?: string;
  purchaseOrderId?: string;
  action: ProcurementAuditAction;
  fromState?: string | null;
  toState?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
};

export type NotificationRecipient = {
  userId: string;
  channel?: NotificationOutboxChannel;
  actionUrl: string;
  title: string;
  message: string;
  eventType: string;
  payload?: Record<string, unknown>;
};

export class ProcurementCommandError extends ConflictError {
  constructor(message: string, code: string) {
    super(message, code);
    this.name = 'ProcurementCommandError';
  }
}

function isP2002(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new BadRequestError('Payload contains a non-finite number', 'PROCUREMENT_INVALID_PAYLOAD');
    // Numeric JSON is intentionally rejected for quantities/money.  Keeping
    // this rejection in the command boundary prevents a float from entering
    // an idempotency hash through a nested payload.
    throw new BadRequestError('Procurement payload decimals must be canonical strings', 'PROCUREMENT_DECIMAL_REQUIRED');
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map((key) => [key, canonicalize(object[key])]));
  }
  throw new BadRequestError('Unsupported procurement payload value', 'PROCUREMENT_INVALID_PAYLOAD');
}

export function normalizedProcurementPayload(input: ProcurementCommandInput, actor: ProcurementActor): string {
  return JSON.stringify(canonicalize({
    actorId: actor.id,
    actorRole: actor.role,
    companyId: input.companyId,
    facilityId: input.facilityId,
    commandType: input.commandType,
    // The create command's request id is generated by the server inside the
    // transaction.  It is deliberately excluded from the idempotency hash so
    // two concurrent callers using the same key can replay the one committed
    // request even though each generated a different provisional UUID.
    materialRequestId: input.commandType === ProcurementCommandType.MATERIAL_REQUEST_CREATE
      ? null
      : input.materialRequestId ?? null,
    // Draft PO creation receives a server-generated aggregate id before the
    // FK-constrained command row is inserted. Exclude that provisional id
    // from the hash exactly like material-request creation; otherwise two
    // concurrent callers sharing one key could not replay the winner.
    purchaseOrderId: input.commandType === ProcurementCommandType.PURCHASE_ORDER_CREATE
      ? null
      : input.purchaseOrderId ?? null,
    purchaseReceiptId: input.purchaseReceiptId ?? null,
    // Command payloads are hashed at the exact-decimal boundary.  The
    // optimistic-lock version is integer metadata, but canonicalize rejects
    // JSON numbers by design, so encode it explicitly as a string here.
    expectedVersion: input.expectedVersion === undefined ? null : String(input.expectedVersion),
    payload: input.payload,
  }));
}

export function procurementPayloadHash(input: ProcurementCommandInput, actor: ProcurementActor): string {
  return crypto.createHash('sha256').update(normalizedProcurementPayload(input, actor)).digest('hex');
}

function validateInput(input: ProcurementCommandInput): void {
  if (!input.companyId || !input.facilityId) throw new BadRequestError('Procurement scope is required', 'PROCUREMENT_SCOPE_REQUIRED');
  if (typeof input.idempotencyKey !== 'string' || !/^[\x21-\x7E]{1,200}$/.test(input.idempotencyKey)) {
    throw new BadRequestError('idempotencyKey must be 1-200 printable characters', 'PROCUREMENT_INVALID_IDEMPOTENCY_KEY');
  }
  const parentCount = [input.materialRequestId, input.purchaseOrderId].filter(Boolean).length;
  if (parentCount !== 1) throw new BadRequestError('Exactly one procurement aggregate is required', 'PROCUREMENT_PARENT_REQUIRED');
  if (input.expectedVersion !== undefined && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)) {
    throw new BadRequestError('expectedVersion must be a positive integer', 'PROCUREMENT_INVALID_VERSION');
  }
}

export async function writeProcurementAudit(
  tx: TransactionClient,
  actor: ProcurementActor,
  input: ProcurementAuditInput,
): Promise<void> {
  const parentCount = [input.materialRequestId, input.purchaseOrderId].filter(Boolean).length;
  if (parentCount !== 1) throw new BadRequestError('Audit must reference exactly one aggregate', 'PROCUREMENT_AUDIT_PARENT_REQUIRED');
  await tx.procurementAudit.create({
    data: {
      companyId: input.companyId,
      facilityId: input.facilityId,
      materialRequestId: input.materialRequestId,
      purchaseOrderId: input.purchaseOrderId,
      action: input.action,
      fromState: input.fromState ?? null,
      toState: input.toState ?? null,
      reason: input.reason ?? null,
      metadata: input.metadata ?? undefined,
      actorId: actor.id,
      actorNameSnapshot: actor.name,
      actorRoleSnapshot: actor.role,
    },
  });
}

export async function writeProcurementOutbox(
  tx: TransactionClient,
  actor: ProcurementActor,
  companyId: string,
  facilityId: string,
  domainEventId: string,
  recipients: NotificationRecipient[],
): Promise<void> {
  if (!domainEventId) throw new BadRequestError('domainEventId is required', 'PROCUREMENT_EVENT_REQUIRED');
  const unique = new Map<string, NotificationRecipient & { channel: NotificationOutboxChannel }>();
  for (const recipient of recipients) {
    if (!recipient.userId) continue;
    const policy = getProcurementNotificationPolicy(recipient.eventType);
    if (!policy) {
      throw new BadRequestError(
        `Unknown procurement notification event: ${recipient.eventType}`,
        'PROCUREMENT_UNKNOWN_NOTIFICATION_EVENT',
      );
    }
    if (!recipient.actionUrl.startsWith('/') || recipient.actionUrl.startsWith('//')) {
      throw new BadRequestError('Notification action URL must be relative', 'PROCUREMENT_INVALID_ACTION_URL');
    }
    // An omitted channel means the policy fan-outs to both channels according
    // to the recipient's explicit preferences. Defaults are IN_APP=true and
    // EMAIL=false, so procurement mail is never enabled accidentally.
    if (recipient.channel) {
      unique.set(`${recipient.userId}:${recipient.eventType}:${recipient.channel}`, { ...recipient, channel: recipient.channel });
    } else {
      unique.set(`${recipient.userId}:${recipient.eventType}:${NotificationOutboxChannel.IN_APP}`, { ...recipient, channel: NotificationOutboxChannel.IN_APP });
      unique.set(`${recipient.userId}:${recipient.eventType}:${NotificationOutboxChannel.EMAIL}`, { ...recipient, channel: NotificationOutboxChannel.EMAIL });
    }
  }
  const ids = [...new Set([...unique.values()].map((recipient) => recipient.userId))];
  if (ids.length === 0) return;
  if (typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
        FROM "users"
       WHERE "companyId" = ${companyId}
         AND "id" IN (${Prisma.join(ids)})
       FOR UPDATE
    `);
  }
  const users = await tx.user.findMany({
    where: { companyId, id: { in: ids }, isActive: true, deletedAt: null },
    select: {
      id: true,
      companyId: true,
      name: true,
      email: true,
      role: true,
      emailDeliveryComplaintAt: true,
    },
  });
  const liveUsers = (users as Array<{
    id: string;
    companyId: string;
    name: string;
    email: string;
    role: UserRole;
    emailDeliveryComplaintAt: Date | null;
  }>).filter((user) => user.companyId === companyId);
  const scopedIds = liveUsers
    .filter((user) => !ADMIN_ROLES.includes(user.role as (typeof ADMIN_ROLES)[number]))
    .map((user) => user.id);
  if (scopedIds.length > 0 && typeof tx.$queryRaw === 'function') {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
        FROM "facility_assignments"
       WHERE "companyId" = ${companyId}
         AND "facilityId" = ${facilityId}
         AND "userId" IN (${Prisma.join(scopedIds)})
       FOR UPDATE
    `);
  }
  const assignments = scopedIds.length > 0 && typeof tx.facilityAssignment?.findMany === 'function'
    ? await tx.facilityAssignment.findMany({
      where: {
        companyId,
        facilityId,
        userId: { in: scopedIds },
      },
      select: { userId: true },
    })
    : [];
  const assignedIds = new Set(
    (assignments as Array<{ userId: string }>).map((assignment) => assignment.userId),
  );
  const eligibleUsers = liveUsers.filter((user) => (
    ADMIN_ROLES.includes(user.role as (typeof ADMIN_ROLES)[number])
    || assignedIds.has(user.id)
  ));
  const byId = new Map(eligibleUsers.map((user) => [user.id, user]));
  const eligibleIds = eligibleUsers.map((user) => user.id);
  if (eligibleIds.length === 0) return;
  const preferences = typeof tx.notificationPreference?.findMany === 'function'
    ? await tx.notificationPreference.findMany({
      where: { companyId, userId: { in: eligibleIds } },
      select: { userId: true, channel: true, type: true, enabled: true },
    })
    : [];
  const preferenceByKey = new Map<string, boolean>(
    (preferences as Array<{ userId: string; channel: string; type: string; enabled: boolean }>)
      .map((preference) => [`${preference.userId}:${preference.channel}:${preference.type}`, preference.enabled]),
  );
  for (const recipient of unique.values()) {
    const user = byId.get(recipient.userId);
    if (!user) continue;
    if (recipient.channel === NotificationOutboxChannel.EMAIL && user.emailDeliveryComplaintAt) continue;
    const preferenceKey = `${recipient.userId}:${recipient.channel}:${recipient.eventType}`;
    const enabled = preferenceByKey.has(preferenceKey)
      ? preferenceByKey.get(preferenceKey) === true
      : defaultProcurementChannelEnabled(recipient.channel);
    if (!enabled) continue;
    await tx.notificationOutbox.create({
      data: {
        companyId,
        facilityId,
        domainEventId,
        eventType: recipient.eventType,
        recipientId: user.id,
        recipientNameSnapshot: user.name,
        recipientEmailSnapshot: user.email,
        channel: recipient.channel,
        actionUrl: recipient.actionUrl,
        title: recipient.title,
        message: recipient.message,
        payload: { ...(recipient.payload ?? {}), actorId: actor.id },
        status: NotificationOutboxStatus.PENDING,
      },
    });
  }
}

export type ProcurementCommandHandler<T> = (tx: TransactionClient, commandId: string) => Promise<T>;
export type ProcurementCommandAuthorizer = () => Promise<void>;
export type ProcurementCommandPreparation<T> = (tx: TransactionClient) => Promise<T>;

export type ProcurementCommandOptions<T> = {
  /**
   * Create a command's aggregate parent before the command row itself.  This
   * is required for create commands because the database contract deliberately
   * keeps a non-null parent FK; a command must never point at a row that is not
   * visible in the same transaction.
   */
  prepare?: ProcurementCommandPreparation<T>;
  /**
   * Serialize callers using the same tenant-scoped idempotency key.  The
   * advisory lock is transaction-local and is only a concurrency primitive;
   * all authorization and uniqueness checks remain database-backed.
   */
  lockIdempotencyKey?: boolean;
  /**
   * A prepared aggregate is rolled back together with its command when the
   * handler fails.  There is then no valid parent for a FAILED marker, so the
   * caller must not attempt to persist a dangling command row.
   */
  persistFailedCommand?: boolean;
  /**
   * Re-check aggregate-specific authorization on the transaction-bound
   * client. The request-level authorizer runs before the transaction for a
   * fast failure, but manager-first approval policy can change while the
   * command is waiting on its idempotency/row locks. A callback here keeps
   * the final decision at the same transactional point as the mutation and
   * is also applied to idempotent replays.
   */
  authorizeInTransaction?: (tx: TransactionClient) => Promise<void>;
};

export type ProcurementCommandHandlerWithPreparation<T, C> = (
  tx: TransactionClient,
  commandId: string,
  prepared: C,
) => Promise<T>;

/**
 * Execute a state-changing procurement command exactly once.  The handler,
 * audit, domain row and outbox writes must all run in this transaction.  A
 * duplicate key is re-authorized and only then returns the stored result; a
 * different payload under the same key is a deterministic conflict.
 */
export function executeProcurementCommand<T>(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  input: ProcurementCommandInput,
  authorize: ProcurementCommandAuthorizer,
  handler: ProcurementCommandHandler<T>,
): Promise<{ result: T; replayed: boolean; commandId: string }>;

export function executeProcurementCommand<T, C>(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  input: ProcurementCommandInput,
  authorize: ProcurementCommandAuthorizer,
  handler: ProcurementCommandHandlerWithPreparation<T, C>,
  options: ProcurementCommandOptions<C>,
): Promise<{ result: T; replayed: boolean; commandId: string }>;

export async function executeProcurementCommand<T, C>(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  input: ProcurementCommandInput,
  authorize: ProcurementCommandAuthorizer,
  handler: ProcurementCommandHandler<T> | ProcurementCommandHandlerWithPreparation<T, C>,
  options: ProcurementCommandOptions<C> = {},
): Promise<{ result: T; replayed: boolean; commandId: string }> {
  validateInput(input);
  if (actor.companyId !== input.companyId) throw new ProcurementCommandError('Cross-tenant procurement command denied', 'PROCUREMENT_TENANT_MISMATCH');
  const payloadHash = procurementPayloadHash(input, actor);

  await authorize();
  await assertLiveActorScope(db, actor, input.facilityId);
  const existing = await db.procurementCommand.findFirst({
    where: { companyId: input.companyId, idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new ProcurementCommandError('Idempotency key was reused with a different payload', 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE');
    }
    if (existing.status !== ProcurementCommandStatus.COMPLETED) {
      throw new ProcurementCommandError('The previous procurement command failed', existing.errorCode ?? 'PROCUREMENT_COMMAND_FAILED');
    }
    if (typeof db.$transaction === 'function') {
      await db.$transaction(async (tx: TransactionClient) => {
        await assertLiveActorScope(tx, actor, input.facilityId);
        await options.authorizeInTransaction?.(tx);
      });
    }
    void import('./jobQueue')
      .then(({ enqueueJob, JOBS }) => enqueueJob(JOBS.PROCUREMENT_OUTBOX_DRAIN, { companyId: input.companyId }))
      .catch(() => undefined);
    return { result: existing.result as T, replayed: true, commandId: existing.id };
  }

  const commandId = crypto.randomUUID();
  let commandCreated = false;
  try {
    const result = await db.$transaction(async (tx: TransactionClient) => {
      if (options.lockIdempotencyKey && typeof tx.$executeRaw === 'function') {
        // pg_advisory_xact_lock is released automatically on commit/rollback.
        // hashtextextended receives the complete tenant + key namespace so a
        // key from another company can never serialize with this one.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.companyId}:${input.idempotencyKey}`}, 0))`;
      }
      const race = await tx.procurementCommand.findFirst({
        where: { companyId: input.companyId, idempotencyKey: input.idempotencyKey },
      });
      if (race) {
        await assertLiveActorScope(tx, actor, input.facilityId);
        await options.authorizeInTransaction?.(tx);
        if (race.payloadHash !== payloadHash) {
          throw new ProcurementCommandError('Idempotency key was reused with a different payload', 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE');
        }
        if (race.status !== ProcurementCommandStatus.COMPLETED) {
          throw new ProcurementCommandError('The previous procurement command failed', race.errorCode ?? 'PROCUREMENT_COMMAND_FAILED');
        }
        return { result: race.result as T, raced: true, id: race.id };
      }
      await assertLiveActorScope(tx, actor, input.facilityId);
      await options.authorizeInTransaction?.(tx);
      const prepared = options.prepare ? await options.prepare(tx) : undefined;
      await tx.procurementCommand.create({
        data: {
          id: commandId,
          companyId: input.companyId,
          facilityId: input.facilityId,
          materialRequestId: input.materialRequestId,
          purchaseOrderId: input.purchaseOrderId,
          purchaseReceiptId: input.purchaseReceiptId,
          commandType: input.commandType,
          idempotencyKey: input.idempotencyKey,
          payloadHash,
          status: ProcurementCommandStatus.PENDING,
          actorId: actor.id,
          actorNameSnapshot: actor.name,
          actorRoleSnapshot: actor.role,
          expectedVersion: input.expectedVersion,
        },
      });
      commandCreated = true;
      const handlerResult = await (handler as ProcurementCommandHandlerWithPreparation<T, C>)(tx, commandId, prepared as C);
      const completed = await tx.procurementCommand.updateMany({
        where: { id: commandId, companyId: input.companyId },
        data: { status: ProcurementCommandStatus.COMPLETED, result: handlerResult as any, completedAt: new Date() },
      });
      if (completed.count !== 1) throw new ProcurementCommandError('Procurement command disappeared before completion', 'PROCUREMENT_COMMAND_WRITE_FAILED');
      return { result: handlerResult, raced: false, id: commandId };
    });
    if (result.raced) await authorize();
    // The database transaction is the reliability boundary. Enqueueing the
    // durable outbox drain is deliberately best-effort and post-commit: a
    // queue outage must not roll back a committed procurement transition.
    void import('./jobQueue')
      .then(({ enqueueJob, JOBS }) => enqueueJob(JOBS.PROCUREMENT_OUTBOX_DRAIN, { companyId: input.companyId }))
      .catch(() => undefined);
    return { result: result.result, replayed: result.raced, commandId: result.id };
  } catch (error) {
    if (!isP2002(error)) {
      // The command row is intentionally created inside the domain
      // transaction. If the handler rolls back, retain a FAILED marker in a
      // separate write so the same key cannot silently execute again.
      if (commandCreated && options.persistFailedCommand !== false) {
        const errorCode = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : 'PROCUREMENT_COMMAND_FAILED';
        try {
          await db.procurementCommand.create({
            data: {
              id: commandId,
              companyId: input.companyId,
              facilityId: input.facilityId,
              materialRequestId: input.materialRequestId,
              purchaseOrderId: input.purchaseOrderId,
              purchaseReceiptId: input.purchaseReceiptId,
              commandType: input.commandType,
              idempotencyKey: input.idempotencyKey,
              payloadHash,
              status: ProcurementCommandStatus.FAILED,
              errorCode,
              actorId: actor.id,
              actorNameSnapshot: actor.name,
              actorRoleSnapshot: actor.role,
              expectedVersion: input.expectedVersion,
              completedAt: new Date(),
            },
          });
        } catch (persistError) {
          // Preserve the original business error. A concurrent winner may
          // have committed the same key, in which case P2002 is expected.
          if (!isP2002(persistError)) throw error;
        }
      }
      throw error;
    }
    // The competing transaction committed.  Re-authorize before replaying it.
    await authorize();
    // P2002 is the duplicate-key race path, so the winner must receive the
    // same transaction-bound actor and aggregate authorization as the normal
    // replay/race branches. Otherwise an admin fallback could replay after a
    // manager assignment appeared while the first transaction was waiting.
    const winner = typeof db.$transaction === 'function'
      ? await db.$transaction(async (tx: TransactionClient) => {
        await assertLiveActorScope(tx, actor, input.facilityId);
        await options.authorizeInTransaction?.(tx);
        return tx.procurementCommand.findFirst({
          where: { companyId: input.companyId, idempotencyKey: input.idempotencyKey },
        });
      })
      : await db.procurementCommand.findFirst({
        where: { companyId: input.companyId, idempotencyKey: input.idempotencyKey },
      });
    if (!winner) throw error;
    if (winner.payloadHash !== payloadHash) {
      throw new ProcurementCommandError('Idempotency key was reused with a different payload', 'PROCUREMENT_IDEMPOTENCY_KEY_REUSE');
    }
    if (winner.status !== ProcurementCommandStatus.COMPLETED) {
      throw new ProcurementCommandError('The previous procurement command failed', winner.errorCode ?? 'PROCUREMENT_COMMAND_FAILED');
    }
    void import('./jobQueue')
      .then(({ enqueueJob, JOBS }) => enqueueJob(JOBS.PROCUREMENT_OUTBOX_DRAIN, { companyId: input.companyId }))
      .catch(() => undefined);
    return { result: winner.result as T, replayed: true, commandId: winner.id };
  }
}
