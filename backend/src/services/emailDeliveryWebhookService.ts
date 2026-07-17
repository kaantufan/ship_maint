import crypto from 'node:crypto';
import {
    EmailDeliveryEventDisposition,
    NotificationDeliveryStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
    Prisma,
} from '@prisma/client';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    getStoredInvitationDeliveryCorrelation,
    isAllowedInvitationDeliveryTransition,
    TENANT_ACCESS_INVITATION_EVENT,
} from './tenantAccessInvitationDelivery';
import { BadRequestError, ConflictError, HttpError, NotFoundError } from '../utils/errors';

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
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
    provider: string;
    eventIdHash: string;
    outboxId: string;
    normalizedStatus: NotificationDeliveryStatus;
    occurredAt: Date;
    retryAt: Date | null;
    payloadHash: string;
}

interface StoredEvent extends NormalizedEvent {
    companyId?: string;
}

export interface EmailDeliveryWebhookDependencies {
    resolveCorrelation(deliveryId: string): Promise<{ outboxId: string; companyId: string } | null>;
    getTenantDb(companyId: string): any;
    now?(): Date;
}

const defaultDependencies: EmailDeliveryWebhookDependencies = {
    resolveCorrelation: (deliveryId) => getStoredInvitationDeliveryCorrelation(prisma, deliveryId),
    getTenantDb: (companyId) => getTenantPrisma(companyId),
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
    provider: string;
    providerEventId: string;
    outboxId: string;
    normalizedStatus: NotificationDeliveryStatus;
    occurredAt: Date;
    retryAt: Date | null;
}): string {
    const canonical = JSON.stringify({
        provider: input.provider,
        providerEventId: input.providerEventId,
        outboxId: input.outboxId,
        normalizedStatus: input.normalizedStatus,
        occurredAt: input.occurredAt.toISOString(),
        retryAt: input.retryAt?.toISOString() ?? null,
    });
    return crypto.createHash('sha256').update(canonical).digest('hex');
}

function normalizePayload(value: unknown, now: Date): NormalizedEvent {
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
        || !OPAQUE_ID_PATTERN.test(input.deliveryId)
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

    const providerEventId = input.eventId;
    const normalizedForHash = {
        provider: input.provider,
        providerEventId,
        outboxId: input.deliveryId,
        normalizedStatus: NORMALIZED_STATUS[providerStatus],
        occurredAt,
        retryAt,
    };
    return {
        provider: input.provider,
        eventIdHash: crypto.createHash('sha256')
            .update(input.provider, 'utf8')
            .update('\0', 'utf8')
            .update(providerEventId, 'utf8')
            .digest('hex'),
        outboxId: input.deliveryId,
        normalizedStatus: NORMALIZED_STATUS[providerStatus],
        occurredAt,
        retryAt,
        payloadHash: canonicalHash(normalizedForHash),
    };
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
): Promise<{ duplicate: boolean }> {
    const event = normalizePayload(payload, dependencies.now?.() ?? new Date());
    const correlation = await dependencies.resolveCorrelation(event.outboxId);
    if (!correlation || correlation.outboxId !== event.outboxId) {
        throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
    }

    const db = dependencies.getTenantDb(correlation.companyId);
    try {
        const transactionResult = await db.$transaction(async (tx: any) => {
            // Serialize every provider event for this exact tenant/outbox before
            // reading delivery state. This makes a concurrent second event
            // re-evaluate the transition matrix against the committed winner,
            // instead of misclassifying a valid follow-up as a CAS conflict.
            if (typeof tx.$queryRaw === 'function') {
                const locked = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                      FROM "notification_outbox"
                     WHERE "id" = ${correlation.outboxId}
                       AND "companyId" = ${correlation.companyId}
                       AND "eventType" = ${TENANT_ACCESS_INVITATION_EVENT}
                       AND "channel" = 'EMAIL'
                     FOR UPDATE
                `) as Array<{ id: string }>;
                if (locked.length !== 1) {
                    throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
                }
            }
            const existing = await findStoredEvent(tx, event, correlation.companyId);
            if (existing) {
                if (!sameEvent(existing, event)) throw eventConflict();
                return { duplicate: true };
            }

            const current = await tx.notificationOutbox.findFirst({
                where: {
                    id: correlation.outboxId,
                    companyId: correlation.companyId,
                    eventType: TENANT_ACCESS_INVITATION_EVENT,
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
                },
            });
            if (!current?.deliveryStatus) {
                throw new NotFoundError('Email delivery not found', 'EMAIL_DELIVERY_NOT_FOUND');
            }
            if (
                current.channel !== NotificationOutboxChannel.EMAIL
                || current.status !== NotificationOutboxStatus.SENT
                || !(current.submittedAt instanceof Date)
                || current.deliveryStatus === NotificationDeliveryStatus.QUEUED
            ) {
                throw new HttpError(
                    503,
                    'EMAIL_DELIVERY_NOT_READY',
                    'Email delivery is not ready for provider events',
                );
            }
            if (!isAllowedInvitationDeliveryTransition(
                current.deliveryStatus,
                event.normalizedStatus,
                current.deliveryStatusAt,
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
                        receivedAt: dependencies.now?.() ?? new Date(),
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
                    receivedAt: dependencies.now?.() ?? new Date(),
                    retryAt: event.retryAt,
                    payloadHash: event.payloadHash,
                    disposition: EmailDeliveryEventDisposition.APPLIED,
                },
            });

            const updated = await tx.notificationOutbox.updateMany({
                where: {
                    id: correlation.outboxId,
                    companyId: correlation.companyId,
                    eventType: TENANT_ACCESS_INVITATION_EVENT,
                    channel: NotificationOutboxChannel.EMAIL,
                    status: NotificationOutboxStatus.SENT,
                    submittedAt: { not: null },
                    deliveryStatus: current.deliveryStatus,
                    deliveryStatusAt: current.deliveryStatusAt,
                },
                data: {
                    deliveryStatus: event.normalizedStatus,
                    deliveryStatusAt: event.occurredAt,
                    providerNextRetryAt: event.normalizedStatus === NotificationDeliveryStatus.DEFERRED
                        ? event.retryAt
                        : null,
                },
            });
            if (updated.count !== 1) {
                throw new ConflictError('Invalid email delivery transition', 'EMAIL_DELIVERY_TRANSITION_INVALID');
            }
            return { duplicate: false };
        });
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
