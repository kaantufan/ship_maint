import {
  LogAction,
  NotificationDeliveryStatus,
  NotificationOutboxChannel,
  NotificationOutboxStatus,
  NotificationReconciliationDecision,
  Prisma,
  UserRole,
} from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { isProcurementNotificationEvent } from './procurementNotificationPolicy';
import { isEmailReconciliationReasonCodeAllowed } from './emailReconciliationPolicy';

export interface GenericEmailReconciliationActor {
  id: string;
  companyId: string;
  name?: string;
  role: UserRole;
}

export interface GenericEmailReconciliationInput {
  expectedOutboxVersion: unknown;
  decision: unknown;
  reasonCode: unknown;
}

function normalizeInput(input: GenericEmailReconciliationInput): {
  expectedOutboxVersion: Date;
  decision: NotificationReconciliationDecision;
  reasonCode: string;
} {
  if (typeof input.expectedOutboxVersion !== 'string') {
    throw new BadRequestError('expectedOutboxVersion is required', 'EXPECTED_OUTBOX_VERSION_REQUIRED');
  }
  const expectedOutboxVersion = new Date(input.expectedOutboxVersion);
  if (
    !Number.isFinite(expectedOutboxVersion.getTime())
    || expectedOutboxVersion.toISOString() !== input.expectedOutboxVersion
  ) {
    throw new BadRequestError('expectedOutboxVersion is invalid', 'EXPECTED_OUTBOX_VERSION_REQUIRED');
  }
  if (
    input.decision !== NotificationReconciliationDecision.RETRY_APPROVED
    && input.decision !== NotificationReconciliationDecision.CANCELLED
  ) {
    throw new BadRequestError('decision is invalid', 'EMAIL_RECONCILIATION_INVALID');
  }
  if (!isEmailReconciliationReasonCodeAllowed(input.decision, input.reasonCode)) {
    throw new BadRequestError(
      'reasonCode is invalid for this reconciliation decision',
      'EMAIL_RECONCILIATION_REASON_CODE_INVALID',
    );
  }
  return { expectedOutboxVersion, decision: input.decision, reasonCode: input.reasonCode };
}

export async function reconcileGenericEmailOutbox(
  db: TenantPrismaClient,
  actor: GenericEmailReconciliationActor,
  outboxId: string,
  input: GenericEmailReconciliationInput,
  now = new Date(),
): Promise<{ id: string; status: NotificationOutboxStatus; deliveryStatus: NotificationDeliveryStatus }> {
  if (actor.role !== UserRole.ADMIN) {
    throw new ForbiddenError('Only tenant administrators can reconcile email delivery', 'EMAIL_RECONCILIATION_ADMIN_REQUIRED');
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(outboxId)) {
    throw new BadRequestError('outboxId is invalid', 'EMAIL_RECONCILIATION_INVALID');
  }
  const normalized = normalizeInput(input);
  const candidate = await db.notificationOutbox.findFirst({
    where: { id: outboxId, companyId: actor.companyId, channel: NotificationOutboxChannel.EMAIL },
    select: { id: true, recipientId: true, eventType: true },
  });
  if (!candidate?.recipientId || !isProcurementNotificationEvent(candidate.eventType)) {
    throw new NotFoundError('Email reconciliation target not found', 'EMAIL_RECONCILIATION_NOT_FOUND');
  }

  return db.$transaction(async (tx: any) => {
    if (typeof tx.$queryRaw === 'function') {
      const lockedRecipient = await tx.$queryRaw(Prisma.sql`
        SELECT "id"
          FROM "users"
         WHERE "id" = ${candidate.recipientId}
           AND "companyId" = ${actor.companyId}
         FOR UPDATE
      `) as Array<{ id: string }>;
      if (lockedRecipient.length !== 1) {
        throw new NotFoundError('Email reconciliation target not found', 'EMAIL_RECONCILIATION_NOT_FOUND');
      }
      const lockedOutbox = await tx.$queryRaw(Prisma.sql`
        SELECT "id"
          FROM "notification_outbox"
         WHERE "id" = ${candidate.id}
           AND "companyId" = ${actor.companyId}
           AND "recipientId" = ${candidate.recipientId}
           AND "eventType" = ${candidate.eventType}
           AND "channel" = 'EMAIL'
         FOR UPDATE
      `) as Array<{ id: string }>;
      if (lockedOutbox.length !== 1) {
        throw new NotFoundError('Email reconciliation target not found', 'EMAIL_RECONCILIATION_NOT_FOUND');
      }
    }

    const outbox = await tx.notificationOutbox.findFirst({
      where: {
        id: candidate.id,
        companyId: actor.companyId,
        recipientId: candidate.recipientId,
        eventType: candidate.eventType,
        channel: NotificationOutboxChannel.EMAIL,
      },
      select: {
        id: true,
        recipientId: true,
        eventType: true,
        status: true,
        deliveryStatus: true,
        updatedAt: true,
      },
    });
    if (!outbox || !isProcurementNotificationEvent(outbox.eventType)) {
      throw new NotFoundError('Email reconciliation target not found', 'EMAIL_RECONCILIATION_NOT_FOUND');
    }
    if (outbox.updatedAt.toISOString() !== normalized.expectedOutboxVersion.toISOString()) {
      throw new ConflictError('Email delivery state changed; reload and retry', 'EMAIL_RECONCILIATION_STALE');
    }
    if (
      outbox.status !== NotificationOutboxStatus.QUARANTINED
      || outbox.deliveryStatus !== NotificationDeliveryStatus.SUBMISSION_UNKNOWN
    ) {
      throw new ConflictError('Email delivery is not eligible for reconciliation', 'EMAIL_RECONCILIATION_INELIGIBLE');
    }

    const recipient = await tx.user.findFirst({
      where: { id: candidate.recipientId, companyId: actor.companyId },
      select: { id: true, isActive: true, deletedAt: true, emailDeliveryComplaintAt: true },
    });
    const retryApproved = normalized.decision === NotificationReconciliationDecision.RETRY_APPROVED;
    if (!recipient || (retryApproved && (!recipient.isActive || recipient.deletedAt || recipient.emailDeliveryComplaintAt))) {
      throw new ConflictError('Email recipient is not eligible for retry', 'EMAIL_RECONCILIATION_INELIGIBLE');
    }

    const result = await tx.notificationOutbox.updateMany({
      where: {
        id: outbox.id,
        companyId: actor.companyId,
        recipientId: candidate.recipientId,
        eventType: candidate.eventType,
        status: NotificationOutboxStatus.QUARANTINED,
        deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        updatedAt: outbox.updatedAt,
      },
      data: {
        status: retryApproved ? NotificationOutboxStatus.PENDING : NotificationOutboxStatus.DEAD_LETTER,
        deliveryStatus: retryApproved
          ? NotificationDeliveryStatus.QUEUED
          : NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
        deliveryStatusAt: now,
        availableAt: now,
        processedAt: retryApproved ? null : now,
        lockExpiresAt: null,
        lockToken: null,
        lastError: retryApproved ? null : 'EMAIL_SUBMISSION_CANCELLED',
        submissionAttemptId: null,
        submissionStartedAt: null,
        submissionDeadlineAt: null,
        transportMessageId: null,
        quarantinedAt: null,
        quarantineReason: null,
        submittedAt: null,
        acceptedRecipientCount: null,
        rejectedRecipientCount: null,
        providerMessageId: null,
        providerNextRetryAt: null,
        reconciledAt: now,
        reconciledById: actor.id,
        reconciliationDecision: normalized.decision,
        reconciliationReasonCode: normalized.reasonCode,
      },
    });
    if (result.count !== 1) {
      throw new ConflictError('Email delivery state changed; reload and retry', 'EMAIL_RECONCILIATION_STALE');
    }
    await tx.activityLog.create({
      data: {
        companyId: actor.companyId,
        userId: actor.id,
        userNameSnapshot: actor.name ?? null,
        action: LogAction.UPDATE,
        entityType: 'NOTIFICATION_OUTBOX',
        entityId: outbox.id,
        description: 'Generic email submission ambiguity reconciled',
        metadata: {
          outboxId: outbox.id,
          decision: normalized.decision,
          reasonCode: normalized.reasonCode,
        },
      },
    });
    return {
      id: outbox.id,
      status: retryApproved ? NotificationOutboxStatus.PENDING : NotificationOutboxStatus.DEAD_LETTER,
      deliveryStatus: retryApproved
        ? NotificationDeliveryStatus.QUEUED
        : NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
    };
  });
}
