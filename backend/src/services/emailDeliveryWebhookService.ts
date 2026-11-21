import crypto from 'node:crypto';
import {
    EmailDeliveryEventDisposition,
    NotificationDeliveryStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
    Prisma,
} from '@prisma/client';
import logger from '../config/logger';
import { getTenantPrisma } from '../config/tenantPrisma';
import { buildEmailTransportMessageId } from '../config/email';
import { verifyEmailDeliveryCorrelation } from './emailDeliveryCorrelation';
import {
    isAllowedInvitationDeliveryTransition,
    TENANT_ACCESS_INVITATION_EVENT,
} from './tenantAccessInvitationDelivery';
import { isProcurementNotificationEvent } from './procurementNotificationPolicy';
import { isSecurityEventType } from './securityEventOutboxService';
import { recordEmailHardBounce } from '../utils/emailDeliverability';
import { BadRequestError, ConflictError, HttpError, NotFoundError } from '../utils/errors';

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CORRELATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
const MAX_DEFERRED_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENT_FUTURE_MS = 5 * 60 * 1000;
const ALLOWED_KEYS = new Set([
    'version',
    'provider',
    'eventId',
    'deliveryId',
    'status',
    'occurredAt',
    'retryAt',
]);

const NORMALIZED_STATUS = Object.freeze({
    processed: NotificationDeliveryStatus.SMTP_ACCEPTED,
    delivered: NotificationDeliveryStatus.PROVIDER_DELIVERED,
    deferred: NotificationDeliveryStatus.DEFERRED,
    bounced: NotificationDeliveryStatus.BOUNCED,
    dropped: NotificationDeliveryStatus.DROPPED,
    complained: NotificationDeliveryStatus.COMPLAINED,
});

type ProviderStatus = keyof typeof NORMALIZED_STATUS;

export interface EmailDeliveryWebhookPayload {
    version: 1;
    provider: string;
    eventId: string;
    deliveryId: string;
    status: ProviderStatus;
    occurredAt: string;
    retryAt?: string;
}

interface NormalizedEvent {
    companyId: string;
    provider: string;
    eventIdHash: string;
    outboxId: string;
    normalizedStatus: NotificationDeliveryStatus;
    occurredAt: Date;
    retryAt: Date | null;
    payloadHash: string;
}

interface ParsedEvent {
    provider: string;
    providerEventId: string;
    deliveryToken: string;
    normalizedStatus: NotificationDeliveryStatus;
    occurredAt: Date;
    retryAt: Date | null;
}

type StoredEvent = NormalizedEvent;

export interface EmailDeliveryWebhookDependencies {
    resolveCorrelation(deliveryToken: string): Promise<{ companyId: string; outboxId: string } | null>
        | { companyId: string; outboxId: string } | null;
    getTenantDb(companyId: string): any;
    recordHardBounce?(address: string, reason: string): Promise<void>;
    now?(): Date;
}

export interface ProviderEmailDeliveryProof {
    /** Exact provider smtp-id, already authenticated with the provider signature. */
    transportMessageId: string;
    callbackHorizonMs?: number;
    /** Request ingress time frozen before batch processing and database waits. */
    receivedAt?: Date;
    /** Server-owned stream policy; never populated from provider payload fields. */
    allowedOutboxEventTypes?: readonly string[];
    /** Aggregate-only safety signal, invoked before a mixed stream is rejected. */
    onMixedStreamViolation?(): Promise<void>;
    /** Reports the server-resolved family without trusting provider payload fields. */
    onResolvedOutboxEventType?(eventType: string): void;
    /** Server-owned platform state whose shared lock linearizes monitored event persistence. */
    providerSafetyStateId?: string;
}

export interface EmailDeliveryIngestionResult {
    duplicate: boolean;
    callbackRejected?: boolean;
}

const defaultDependencies: EmailDeliveryWebhookDependencies = {
    resolveCorrelation: (deliveryToken) => verifyEmailDeliveryCorrelation(deliveryToken),
    getTenantDb: (companyId) => getTenantPrisma(companyId),
    recordHardBounce: recordEmailHardBounce,
};

function invalidPayload(): BadRequestError {
    return new BadRequestError('Invalid webhook payload', 'EMAIL_DELIVERY_PAYLOAD_INVALID');
}

function parseIsoDate(value: unknown): Date | null {
    if (typeof value !== 'string') return null;
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) return null;
    return parsed;
}

function canonicalHash(input: {
    companyId: string;
    provider: string;
    providerEventId: string;
    outboxId: string;
    normalizedStatus: NotificationDeliveryStatus;
    occurredAt: Date;
    retryAt: Date | null;
}): string {
    const canonical = JSON.stringify({
        companyId: input.companyId,
        provider: input.provider,
        providerEventId: input.providerEventId,
        outboxId: input.outboxId,
        normalizedStatus: input.normalizedStatus,
        occurredAt: input.occurredAt.toISOString(),
        retryAt: input.retryAt?.toISOString() ?? null,
    });
    return crypto.createHash('sha256').update(canonical).digest('hex');
}

function normalizePayload(value: unknown, now: Date): ParsedEvent {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidPayload();
    const input = value as Record<string, unknown>;
    if (Object.keys(input).some((key) => !ALLOWED_KEYS.has(key))) throw invalidPayload();
    if (
        input.version !== 1
        || typeof input.provider !== 'string'
        || !PROVIDER_PATTERN.test(input.provider)
        || typeof input.eventId !== 'string'
        || !OPAQUE_ID_PATTERN.test(input.eventId)
        || typeof input.deliveryId !== 'string'
        || !CORRELATION_TOKEN_PATTERN.test(input.deliveryId)
        || typeof input.status !== 'string'
        || !(input.status in NORMALIZED_STATUS)
    ) throw invalidPayload();

    const occurredAt = parseIsoDate(input.occurredAt);
    if (!occurredAt || occurredAt.getTime() > now.getTime() + MAX_EVENT_FUTURE_MS) throw invalidPayload();

    const providerStatus = input.status as ProviderStatus;
    let retryAt: Date | null = null;
    if (input.retryAt !== undefined) {
        if (providerStatus !== 'deferred') throw invalidPayload();
        retryAt = parseIsoDate(input.retryAt);
        if (
            !retryAt
            || retryAt <= occurredAt
            || retryAt.getTime() - occurredAt.getTime() > MAX_DEFERRED_RETRY_MS
        ) throw invalidPayload();
    }

    return {
        provider: input.provider,
        providerEventId: input.eventId,
        deliveryToken: input.deliveryId,
        normalizedStatus: NORMALIZED_STATUS[providerStatus],
        occurredAt,
        retryAt,
    };
}

function scopeEvent(parsed: ParsedEvent, correlation: { companyId: string; outboxId: string }): NormalizedEvent {
    const event = {
        companyId: correlation.companyId,
        provider: parsed.provider,
        eventIdHash: crypto.createHash('sha256')
            .update(correlation.companyId, 'utf8')
            .update('\0', 'utf8')
            .update(parsed.provider, 'utf8')
            .update('\0', 'utf8')
            .update(parsed.providerEventId, 'utf8')
            .digest('hex'),
        outboxId: correlation.outboxId,
        normalizedStatus: parsed.normalizedStatus,
        occurredAt: parsed.occurredAt,
        retryAt: parsed.retryAt,
    };
    return { ...event, payloadHash: canonicalHash({ ...event, providerEventId: parsed.providerEventId }) };
}

function sameEvent(stored: StoredEvent | null, incoming: NormalizedEvent): boolean {
    return Boolean(stored && stored.payloadHash === incoming.payloadHash);
}

function eventConflict(): ConflictError {
    return new ConflictError('Webhook event identifier conflict', 'EMAIL_DELIVERY_EVENT_CONFLICT');
}

async function findStoredEvent(db: any, event: NormalizedEvent, companyId: string): Promise<StoredEvent | null> {
    return db.emailDeliveryEvent.findFirst({
        where: {
            companyId,
            provider: event.provider,
            eventIdHash: event.eventIdHash,
        },
        select: {
            companyId: true,
            outboxId: true,
            provider: true,
            eventIdHash: true,
            normalizedStatus: true,
            occurredAt: true,
            retryAt: true,
            payloadHash: true,
        },
    });
}

function isPrismaUniqueViolation(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError
        ? error.code === 'P2002'
        : Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002');
}

export async function ingestEmailDeliveryEvent(
    payload: unknown,
    dependencies: EmailDeliveryWebhookDependencies = defaultDependencies,
): Promise<EmailDeliveryIngestionResult> {
    return ingestEmailDeliveryEventInternal(payload, undefined, dependencies);
}

export async function ingestProviderEmailDeliveryEvent(
    payload: unknown,
    proof: ProviderEmailDeliveryProof,
    dependencies: EmailDeliveryWebhookDependencies = defaultDependencies,
): Promise<EmailDeliveryIngestionResult> {
    return ingestEmailDeliveryEventInternal(payload, proof, dependencies);
}

async function ingestEmailDeliveryEventInternal(
    payload: unknown,
    proof: ProviderEmailDeliveryProof | undefined,
    dependencies: EmailDeliveryWebhookDependencies,
): Promise<EmailDeliveryIngestionResult> {
    const receivedAt = proof?.receivedAt ?? dependencies.now?.() ?? new Date();
    const parsed = normalizePayload(payload, receivedAt);
    if (parsed.provider === 'sendgrid' && !proof?.providerSafetyStateId) {
        throw new BadRequestError(
            'SendGrid events require the native verified provider ingress',
            'EMAIL_DELIVERY_PROVIDER_RESERVED',
        );
    }
    const correlation = await dependencies.resolveCorrelation(parsed.deliveryToken);
    if (!correlation) throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
    const event = scopeEvent(parsed, correlation);
    const db = dependencies.getTenantDb(correlation.companyId);
    // Set only once the event is durably applied; read after the transaction commits.
    let hardBounceAddress = undefined as string | undefined;
    try {
        const transactionResult = await db.$transaction(async (tx: any) => {
            // Every invitation lifecycle path locks recipient -> outbox in this
            // order. Resolve the recipient without a row lock, then revalidate
            // the exact outbox after both locks are held. Reversing this order
            // would deadlock against verification/deactivation transactions.
            const candidate = await tx.notificationOutbox.findFirst({
                where: {
                    id: correlation.outboxId,
                    companyId: correlation.companyId,
                    channel: NotificationOutboxChannel.EMAIL,
                },
                select: { recipientId: true, eventType: true },
            });
            const invitationDelivery = candidate?.eventType === TENANT_ACCESS_INVITATION_EVENT;
            if (
                candidate
                && proof?.allowedOutboxEventTypes
                && !proof.allowedOutboxEventTypes.includes(candidate.eventType)
            ) {
                await proof.onMixedStreamViolation?.();
                throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
            }
            if (
                !candidate?.recipientId
                || (
                    !invitationDelivery
                    && !isProcurementNotificationEvent(candidate.eventType)
                    && !isSecurityEventType(candidate.eventType)
                )
            ) {
                throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
            }
            proof?.onResolvedOutboxEventType?.(candidate.eventType);
            if (proof?.providerSafetyStateId) {
                if (typeof tx.$queryRaw !== 'function') {
                    throw new HttpError(
                        503,
                        'EMAIL_PROVIDER_SAFETY_STATE_UNAVAILABLE',
                        'Email provider safety state is unavailable',
                    );
                }
                const providerState = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                      FROM "platform_provider_states"
                     WHERE "id" = ${proof.providerSafetyStateId}
                     FOR SHARE
                `) as Array<{ id: string }>;
                if (providerState.length !== 1) {
                    throw new HttpError(
                        503,
                        'EMAIL_PROVIDER_SAFETY_STATE_UNAVAILABLE',
                        'Email provider safety state is unavailable',
                    );
                }
            }
            if (typeof tx.$queryRaw === 'function') {
                const lockedRecipient = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                      FROM "users"
                     WHERE "id" = ${candidate.recipientId}
                       AND "companyId" = ${correlation.companyId}
                     FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedRecipient.length !== 1) {
                    throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
                }
                const lockedOutbox = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                      FROM "notification_outbox"
                     WHERE "id" = ${correlation.outboxId}
                       AND "companyId" = ${correlation.companyId}
                       AND "eventType" = ${candidate.eventType}
                       AND "recipientId" = ${candidate.recipientId}
                       AND "channel" = 'EMAIL'
                     FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedOutbox.length !== 1) {
                    throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
                }
            }
            const existing = await findStoredEvent(tx, event, correlation.companyId);

            const current = await tx.notificationOutbox.findFirst({
                where: {
                    id: correlation.outboxId,
                    companyId: correlation.companyId,
                    eventType: candidate.eventType,
                    channel: NotificationOutboxChannel.EMAIL,
                },
                select: {
                    id: true,
                    companyId: true,
                    eventType: true,
                    deliveryStatus: true,
                    deliveryStatusAt: true,
                    channel: true,
                    status: true,
                    submittedAt: true,
                    submissionStartedAt: true,
                    createdAt: true,
                    submissionAttemptId: true,
                    transportMessageId: true,
                    recipientId: true,
                    recipientEmailSnapshot: true,
                },
            });
            if (
                !current?.deliveryStatus
                || current.recipientId !== candidate.recipientId
                || current.eventType !== candidate.eventType
                || !current.submissionAttemptId
                || current.transportMessageId !== (proof?.transportMessageId ?? buildEmailTransportMessageId(parsed.deliveryToken))
            ) {
                throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
            }
            const durablySubmitted = current.status === NotificationOutboxStatus.SENT
                && current.submittedAt instanceof Date
                && current.deliveryStatus !== NotificationDeliveryStatus.QUEUED;
            const ambiguous = (
                current.status === NotificationOutboxStatus.PROCESSING
                && current.deliveryStatus === NotificationDeliveryStatus.SUBMITTING
            ) || (
                [NotificationOutboxStatus.QUARANTINED, NotificationOutboxStatus.DEAD_LETTER]
                    .includes(current.status)
                && current.deliveryStatus === NotificationDeliveryStatus.SUBMISSION_UNKNOWN
            );
            if (
                current.channel !== NotificationOutboxChannel.EMAIL
                || !current.recipientId
                || (!durablySubmitted && !ambiguous)
            ) {
                throw new HttpError(
                    503,
                    'EMAIL_DELIVERY_NOT_READY',
                    'Email delivery is not ready for provider events',
                );
            }
            if (proof?.callbackHorizonMs !== undefined) {
                const basis = current.submittedAt ?? current.submissionStartedAt ?? current.createdAt;
                if (!(basis instanceof Date) || receivedAt.getTime() > basis.getTime() + proof.callbackHorizonMs) {
                    return { duplicate: false, callbackRejected: true };
                }
            }
            if (existing) {
                if (!sameEvent(existing, event)) throw eventConflict();
                return { duplicate: true };
            }
            if (!isAllowedInvitationDeliveryTransition(
                current.deliveryStatus,
                event.normalizedStatus,
                current.deliveryStatus === NotificationDeliveryStatus.SUBMISSION_UNKNOWN
                    ? null
                    : current.deliveryStatusAt,
                event.occurredAt,
            )) {
                await tx.emailDeliveryEvent.create({
                    data: {
                        companyId: correlation.companyId,
                        outboxId: correlation.outboxId,
                        provider: event.provider,
                        eventIdHash: event.eventIdHash,
                        normalizedStatus: event.normalizedStatus,
                        occurredAt: event.occurredAt,
                        receivedAt,
                        retryAt: event.retryAt,
                        payloadHash: event.payloadHash,
                        disposition: EmailDeliveryEventDisposition.REJECTED_TRANSITION,
                    },
                });
                return { duplicate: false, transitionRejected: true };
            }

            await tx.emailDeliveryEvent.create({
                data: {
                    companyId: correlation.companyId,
                    outboxId: correlation.outboxId,
                    provider: event.provider,
                    eventIdHash: event.eventIdHash,
                    normalizedStatus: event.normalizedStatus,
                    occurredAt: event.occurredAt,
                    receivedAt,
                    retryAt: event.retryAt,
                    payloadHash: event.payloadHash,
                    disposition: EmailDeliveryEventDisposition.APPLIED,
                },
            });

            if (
                current.deliveryStatus === NotificationDeliveryStatus.SMTP_ACCEPTED
                && event.normalizedStatus === NotificationDeliveryStatus.SMTP_ACCEPTED
            ) {
                return { duplicate: false };
            }

            if (event.normalizedStatus === NotificationDeliveryStatus.COMPLAINED) {
                const suppressed = typeof tx.$executeRaw === 'function'
                    ? Number(await tx.$executeRaw(Prisma.sql`
                        UPDATE "users"
                           SET "emailDeliveryComplaintAt" = GREATEST(
                                 COALESCE("emailDeliveryComplaintAt", ${event.occurredAt}),
                                 ${event.occurredAt}
                               ),
                               "updatedAt" = CURRENT_TIMESTAMP
                         WHERE "id" = ${current.recipientId}
                           AND "companyId" = ${correlation.companyId}
                    `))
                    : (await tx.user.updateMany({
                        where: {
                            id: current.recipientId,
                            companyId: correlation.companyId,
                            OR: [
                                { emailDeliveryComplaintAt: null },
                                { emailDeliveryComplaintAt: { lt: event.occurredAt } },
                            ],
                        },
                        data: { emailDeliveryComplaintAt: event.occurredAt },
                    })).count;
                if (suppressed !== 1) {
                    if (typeof tx.user.findFirst !== 'function') {
                        throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
                    }
                    const recipientStillExists = await tx.user.findFirst({
                        where: { id: current.recipientId, companyId: correlation.companyId },
                        select: { id: true },
                    });
                    if (recipientStillExists) {
                        // An equal/newer marker is already stronger evidence.
                    } else {
                        throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
                    }
                }
                if (typeof tx.$executeRaw === 'function') {
                    await tx.$executeRaw(Prisma.sql`
                        UPDATE "notification_outbox"
                           SET "deliveryStatus" = 'DROPPED',
                               "deliveryStatusAt" = ${receivedAt},
                               "status" = 'DEAD_LETTER',
                               "processedAt" = ${receivedAt},
                               "lockExpiresAt" = NULL,
                               "lockToken" = NULL,
                               "lastError" = 'EMAIL_COMPLAINT_SUPPRESSED',
                               "updatedAt" = CURRENT_TIMESTAMP
                         WHERE "companyId" = ${correlation.companyId}
                           AND "recipientId" = ${current.recipientId}
                           AND "channel" = 'EMAIL'
                           AND "id" <> ${correlation.outboxId}
                           AND "status" IN ('PENDING', 'PROCESSING', 'QUARANTINED')
                           AND "deliveryStatus" NOT IN ('CONFIRMED', 'EXPIRED', 'COMPLAINED')
                    `);
                } else if (typeof tx.notificationOutbox.updateMany === 'function') {
                    await tx.notificationOutbox.updateMany({
                        where: {
                            companyId: correlation.companyId,
                            recipientId: current.recipientId,
                            channel: NotificationOutboxChannel.EMAIL,
                            id: { not: correlation.outboxId },
                            status: { in: [
                                NotificationOutboxStatus.PENDING,
                                NotificationOutboxStatus.PROCESSING,
                                NotificationOutboxStatus.QUARANTINED,
                            ] },
                            deliveryStatus: { notIn: [
                                NotificationDeliveryStatus.CONFIRMED,
                                NotificationDeliveryStatus.EXPIRED,
                                NotificationDeliveryStatus.COMPLAINED,
                            ] },
                        },
                        data: {
                            status: NotificationOutboxStatus.DEAD_LETTER,
                            deliveryStatus: NotificationDeliveryStatus.DROPPED,
                            deliveryStatusAt: receivedAt,
                            processedAt: receivedAt,
                            lockExpiresAt: null,
                            lockToken: null,
                            lastError: 'EMAIL_COMPLAINT_SUPPRESSED',
                        },
                    });
                }
            }

            const updated = await tx.notificationOutbox.updateMany({
                where: {
                    id: correlation.outboxId,
                    companyId: correlation.companyId,
                    eventType: current.eventType,
                    channel: NotificationOutboxChannel.EMAIL,
                    status: current.status,
                    deliveryStatus: current.deliveryStatus,
                    deliveryStatusAt: current.deliveryStatusAt,
                },
                data: {
                    status: NotificationOutboxStatus.SENT,
                    deliveryStatus: event.normalizedStatus,
                    deliveryStatusAt: event.occurredAt,
                    submittedAt: current.submittedAt ?? event.occurredAt,
                    processedAt: receivedAt,
                    lockExpiresAt: null,
                    lockToken: null,
                    submissionDeadlineAt: null,
                    lastError: null,
                    providerNextRetryAt: event.normalizedStatus === NotificationDeliveryStatus.DEFERRED
                        ? event.retryAt
                        : null,
                },
            });
            if (updated.count !== 1) {
                throw new ConflictError('Invalid email delivery transition', 'EMAIL_DELIVERY_TRANSITION_INVALID');
            }
            if (
                event.normalizedStatus === NotificationDeliveryStatus.BOUNCED
                || event.normalizedStatus === NotificationDeliveryStatus.DROPPED
            ) {
                const recipient = await tx.user?.findFirst?.({
                    where: { id: current.recipientId, companyId: correlation.companyId },
                    select: { email: true },
                });
                hardBounceAddress = current.recipientEmailSnapshot ?? recipient?.email;
            }
            return { duplicate: false };
        });
        if (hardBounceAddress && dependencies.recordHardBounce) {
            // Best effort: the delivery event is already durable, so a failure here only delays suppression.
            await dependencies.recordHardBounce(hardBounceAddress, event.normalizedStatus).catch((error: unknown) => {
                logger.warn('Hard bounce suppression write failed', { errorType: error instanceof Error ? error.name : typeof error });
            });
        }
        if ('transitionRejected' in transactionResult) {
            throw new ConflictError('Invalid email delivery transition', 'EMAIL_DELIVERY_TRANSITION_INVALID');
        }
        return transactionResult;
    } catch (error) {
        if (!isPrismaUniqueViolation(error)) throw error;
        const existing = await findStoredEvent(db, event, correlation.companyId);
        if (sameEvent(existing, event)) return { duplicate: true };
        throw eventConflict();
    }
}
