import { createHash, verify, type KeyObject } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { HttpError } from '../utils/errors';
import {
    ingestProviderEmailDeliveryEvent,
    type EmailDeliveryIngestionResult,
    type EmailDeliveryWebhookPayload,
} from './emailDeliveryWebhookService';
import {
    SENDGRID_INVITATION_OUTBOX_EVENT_TYPE,
    SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES,
} from './sendgridTransactionalStreams';
import {
    recordSendGridImmediateSignal,
    SENDGRID_PROVIDER_STATE_ID,
    type SendGridImmediateSignalType,
} from './sendgridDeliverabilityMonitor';

export const SENDGRID_CALLBACK_HORIZON_MS = 180 * 24 * 60 * 60 * 1000;
const FUTURE_SKEW_SECONDS = 60;
const CORRELATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
const MESSAGE_ID_PATTERN = /^<([A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43})@([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>$/;
const EVENT_MAP = Object.freeze({
    processed: 'processed',
    delivered: 'delivered',
    deferred: 'deferred',
    bounce: 'bounced',
    dropped: 'dropped',
    spamreport: 'complained',
} satisfies Record<string, EmailDeliveryWebhookPayload['status']>);

export interface SendGridVerifiedBatch {
    events: SendGridNormalizedEvent[];
    keySlot: 'current' | 'previous';
    receivedAt: Date;
}

export interface SendGridNormalizedEvent {
    canonical: EmailDeliveryWebhookPayload;
    transportMessageId: string;
    eventIdHash: string;
}

export interface SendGridVerificationConfig {
    publicKeyCurrent: KeyObject;
    publicKeyPrevious?: KeyObject;
    maxAgeSeconds: number;
}

export interface SendGridBatchOutcome {
    statusCode: 204 | 503;
    counts: { applied: number; duplicate: number; permanentRejected: number; transientFailed: number };
}

export interface SendGridBatchMonitoringDependencies {
    recordImmediateSignal(input: {
        signalType: SendGridImmediateSignalType;
        eventIdentityHash: string;
        occurredAt: Date;
        receivedAt: Date;
    }): Promise<unknown>;
}

interface SendGridIngestionResult extends EmailDeliveryIngestionResult {
    outboxEventType?: string;
}

export function verifySendGridSignature(
    rawBody: Buffer,
    signatureHeader: string,
    timestampHeader: string,
    config: SendGridVerificationConfig,
    now = new Date(),
): 'current' | 'previous' {
    canonicalTimestamp(timestampHeader, now, config.maxAgeSeconds);
    const signature = strictBase64(signatureHeader);
    if (verifyWithKey(config.publicKeyCurrent, timestampHeader, rawBody, signature)) return 'current';
    if (config.publicKeyPrevious && verifyWithKey(config.publicKeyPrevious, timestampHeader, rawBody, signature)) return 'previous';
    throw new HttpError(401, 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', 'Invalid SendGrid webhook signature');
}

function malformed(): HttpError {
    return new HttpError(400, 'SENDGRID_WEBHOOK_INVALID', 'Invalid SendGrid webhook request');
}

function strictBase64(value: string): Buffer {
    if (!value || /\s/.test(value) || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw malformed();
    const padding = '='.repeat((4 - (value.length % 4)) % 4);
    const bytes = Buffer.from(value + padding, 'base64');
    if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) throw malformed();
    return bytes;
}

function canonicalTimestamp(value: string, now: Date, maxAgeSeconds: number): number {
    if (!/^(?:0|[1-9]\d*)$/.test(value)) throw malformed();
    const timestamp = Number(value);
    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (!Number.isSafeInteger(timestamp) || timestamp < nowSeconds - maxAgeSeconds || timestamp > nowSeconds + FUTURE_SKEW_SECONDS) {
        throw new HttpError(401, 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', 'Invalid SendGrid webhook signature');
    }
    return timestamp;
}

function verifyWithKey(key: KeyObject, timestamp: string, rawBody: Buffer, signature: Buffer): boolean {
    try {
        return verify('sha256', Buffer.concat([Buffer.from(timestamp, 'ascii'), rawBody]), key, signature);
    } catch {
        return false;
    }
}

function unixTimestamp(value: unknown): string {
    let seconds: number;
    if (typeof value === 'number') seconds = value;
    else if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/.test(value)) seconds = Number(value);
    else throw malformed();
    if (!Number.isSafeInteger(seconds) || seconds < 0) throw malformed();
    const date = new Date(seconds * 1000);
    if (!Number.isFinite(date.getTime())) throw malformed();
    return date.toISOString();
}

function boundedUtf8String(value: unknown, maxBytes: number): string {
    if (typeof value !== 'string' || !value || Buffer.byteLength(value, 'utf8') > maxBytes) throw malformed();
    return value;
}

function normalizeEvent(value: unknown): SendGridNormalizedEvent {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed();
    const input = value as Record<string, unknown>;
    const providerEvent = boundedUtf8String(input.event, 32);
    if (!(providerEvent in EVENT_MAP)) throw malformed();
    const providerEventId = boundedUtf8String(input.sg_event_id, 256);
    const transportMessageId = boundedUtf8String(input['smtp-id'], 998);
    if (/[\r\n]/.test(transportMessageId)) throw malformed();
    const match = MESSAGE_ID_PATTERN.exec(transportMessageId);
    if (!match || !CORRELATION_TOKEN_PATTERN.test(match[1])) throw malformed();
    const canonicalEventId = createHash('sha256').update(providerEventId, 'utf8').digest('base64url');
    return {
        canonical: {
            version: 1,
            provider: 'sendgrid',
            eventId: canonicalEventId,
            deliveryId: match[1],
            status: EVENT_MAP[providerEvent as keyof typeof EVENT_MAP],
            occurredAt: unixTimestamp(input.timestamp),
        },
        transportMessageId,
        eventIdHash: canonicalEventId,
    };
}

export function verifyAndNormalizeSendGridBatch(
    rawBody: Buffer,
    signatureHeader: string,
    timestampHeader: string,
    config: SendGridVerificationConfig,
    now = new Date(),
): SendGridVerifiedBatch {
    const keySlot = verifySendGridSignature(rawBody, signatureHeader, timestampHeader, config, now);

    let decoded: string;
    try {
        decoded = new TextDecoder('utf-8', { fatal: true }).decode(rawBody);
    } catch {
        throw malformed();
    }
    let payload: unknown;
    try {
        payload = JSON.parse(decoded);
    } catch {
        throw malformed();
    }
    if (!Array.isArray(payload) || payload.length < 1 || payload.length > 100) throw malformed();
    return { events: payload.map(normalizeEvent), keySlot, receivedAt: new Date(now.getTime()) };
}

export async function processSendGridBatch(
    events: readonly SendGridNormalizedEvent[],
    ingest?: (event: SendGridNormalizedEvent) => Promise<SendGridIngestionResult>,
    receivedAt = new Date(),
    monitoring: SendGridBatchMonitoringDependencies = {
        recordImmediateSignal: (input) => recordSendGridImmediateSignal(input),
    },
): Promise<SendGridBatchOutcome> {
    const ingestEvent = ingest ?? (async (event: SendGridNormalizedEvent): Promise<SendGridIngestionResult> => {
        const occurredAt = new Date(event.canonical.occurredAt);
        let outboxEventType: string | undefined;
        const result = await ingestProviderEmailDeliveryEvent(event.canonical, {
            transportMessageId: event.transportMessageId,
            callbackHorizonMs: SENDGRID_CALLBACK_HORIZON_MS,
            receivedAt,
            allowedOutboxEventTypes: SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES,
            providerSafetyStateId: SENDGRID_PROVIDER_STATE_ID,
            onResolvedOutboxEventType: (resolved) => { outboxEventType = resolved; },
            onMixedStreamViolation: () => monitoring.recordImmediateSignal({
                signalType: 'MIXED_STREAM',
                eventIdentityHash: event.eventIdHash,
                occurredAt,
                receivedAt,
            }).then(() => undefined),
        });
        return { ...result, outboxEventType };
    });
    const counts = { applied: 0, duplicate: 0, permanentRejected: 0, transientFailed: 0 };
    for (const event of events) {
        try {
            const result = await ingestEvent(event);
            if (
                event.canonical.status === 'complained'
                && result.outboxEventType === SENDGRID_INVITATION_OUTBOX_EVENT_TYPE
                && !result.callbackRejected
            ) {
                await monitoring.recordImmediateSignal({
                    signalType: 'SPAM_REPORT',
                    eventIdentityHash: event.eventIdHash,
                    occurredAt: new Date(event.canonical.occurredAt),
                    receivedAt,
                });
            }
            if (result.callbackRejected) counts.permanentRejected += 1;
            else if (result.duplicate) counts.duplicate += 1;
            else counts.applied += 1;
        } catch (error) {
            if (error instanceof HttpError && error.statusCode < 500) counts.permanentRejected += 1;
            else counts.transientFailed += 1;
        }
    }
    return { statusCode: counts.transientFailed ? 503 : 204, counts };
}
