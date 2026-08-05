import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
    processSendGridBatch,
    verifyAndNormalizeSendGridBatch,
    verifySendGridSignature,
} from './sendgridEventWebhookService';
import { HttpError } from '../utils/errors';

const webhookMocks = vi.hoisted(() => ({
    ingestProviderEmailDeliveryEvent: vi.fn(),
}));

vi.mock('./emailDeliveryWebhookService', () => ({
    ingestProviderEmailDeliveryEvent: webhookMocks.ingestProviderEmailDeliveryEvent,
}));

// Official @sendgrid/eventwebhook fixture, pinned from sendgrid-nodejs
// commit 498e2329e87d804d83f4a7b519d33fa09198d0ca.
const OFFICIAL_PUBLIC_KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE83T4O/n84iotIvIW4mdBgQ/7dAfSmpqIM8kF9mN1flpVKS3GRqe62gw+2fNNRaINXvVpiglSI8eNEc6wEA3F+g==';
const OFFICIAL_SIGNATURE = 'MEUCIGHQVtGj+Y3LkG9fLcxf3qfI10QysgDWmMOVmxG0u6ZUAiEAyBiXDWzM+uOe5W0JuG+luQAbPIqHh89M15TluLtEZtM=';
const OFFICIAL_TIMESTAMP = '1600112502';
const OFFICIAL_PAYLOAD = JSON.stringify([{
    email: 'hello@world.com', event: 'dropped', reason: 'Bounced Address',
    sg_event_id: 'ZHJvcC0xMDk5NDkxOS1MUnpYbF9OSFN0T0doUTRrb2ZTbV9BLTA',
    sg_message_id: 'LRzXl_NHStOGhQ4kofSm_A.filterdrecv-p3mdw1-756b745b58-kmzbl-18-5F5FC76C-9.0',
    'smtp-id': '<LRzXl_NHStOGhQ4kofSm_A@ismtpd0039p1iad1.sendgrid.net>', timestamp: 1600112492,
}]) + '\r\n';

function keyFixture() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    return { privateKey, publicKey };
}

function signedBatch(events: unknown[], timestamp = '1700000000') {
    const keys = keyFixture();
    const raw = Buffer.from(JSON.stringify(events));
    const signature = sign('sha256', Buffer.concat([Buffer.from(timestamp, 'ascii'), raw]), keys.privateKey).toString('base64');
    return { raw, signature, timestamp, keys, now: new Date(Number(timestamp) * 1000) };
}

const token = `${'a'.repeat(43)}.${'b'.repeat(43)}`;

describe('SendGrid native verifier', () => {
    it('accepts the official signed fixture over exact raw bytes', async () => {
        const { createPublicKey } = await import('node:crypto');
        const publicKey = createPublicKey({ key: Buffer.from(OFFICIAL_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
        expect(verifySendGridSignature(
            Buffer.from(OFFICIAL_PAYLOAD), OFFICIAL_SIGNATURE, OFFICIAL_TIMESTAMP,
            { publicKeyCurrent: publicKey, maxAgeSeconds: 300 },
            new Date(Number(OFFICIAL_TIMESTAMP) * 1000),
        )).toBe('current');
    });

    it('rejects byte mutation, delimiter insertion, stale/future timestamps, and malformed base64', () => {
        const fixture = signedBatch([{ event: 'processed', sg_event_id: 'evt', 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]);
        const config = { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 };
        expect(() => verifySendGridSignature(Buffer.concat([fixture.raw, Buffer.from(' ')]), fixture.signature, fixture.timestamp, config, fixture.now)).toThrow();
        const delimiterSignature = sign('sha256', Buffer.concat([Buffer.from(`${fixture.timestamp}\n`), fixture.raw]), fixture.keys.privateKey).toString('base64');
        expect(() => verifySendGridSignature(fixture.raw, delimiterSignature, fixture.timestamp, config, fixture.now)).toThrow();
        expect(() => verifySendGridSignature(fixture.raw, fixture.signature, fixture.timestamp, config, new Date(fixture.now.getTime() + 301_000))).toThrow();
        expect(() => verifySendGridSignature(fixture.raw, fixture.signature, fixture.timestamp, config, new Date(fixture.now.getTime() - 61_000))).toThrow();
        expect(() => verifySendGridSignature(fixture.raw, 'not base64', fixture.timestamp, config, fixture.now)).toThrow();
    });

    it('tries current before previous and reports the matched slot', () => {
        const previous = signedBatch([{ event: 'processed', sg_event_id: 'evt', 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]);
        const current = keyFixture();
        expect(verifySendGridSignature(previous.raw, previous.signature, previous.timestamp, {
            publicKeyCurrent: current.publicKey,
            publicKeyPrevious: previous.keys.publicKey,
            maxAgeSeconds: 300,
        }, previous.now)).toBe('previous');
        expect(() => verifySendGridSignature(previous.raw, previous.signature, previous.timestamp, {
            publicKeyCurrent: current.publicKey,
            maxAgeSeconds: 300,
        }, previous.now)).toThrow();
    });
});

describe('SendGrid payload normalization', () => {
    it.each([
        ['processed', 'processed'], ['delivered', 'delivered'], ['deferred', 'deferred'],
        ['bounce', 'bounced'], ['dropped', 'dropped'], ['spamreport', 'complained'],
    ])('maps %s to %s without projecting provider PII', (event, expected) => {
        const fixture = signedBatch([{ event, sg_event_id: 'provider-event', 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000, email: 'secret@example.com', reason: 'private' }]);
        const result = verifyAndNormalizeSendGridBatch(fixture.raw, fixture.signature, fixture.timestamp, { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 }, fixture.now);
        expect(result.events[0].canonical).toMatchObject({ provider: 'sendgrid', status: expected, deliveryId: token, occurredAt: '2023-11-14T22:13:20.000Z' });
        expect(result.events[0].canonical.eventId).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(JSON.stringify(result.events[0])).not.toContain('secret@example.com');
        expect(JSON.stringify(result.events[0])).not.toContain('private');
    });

    it.each([
        ['x'],
        ['ü'.repeat(64) + 'x'],
        ['!'.repeat(256)],
    ])('hashes opaque provider event IDs deterministically without narrowing their character set', (eventId) => {
        const fixture = signedBatch([{ event: 'processed', sg_event_id: eventId, 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]);
        const first = verifyAndNormalizeSendGridBatch(fixture.raw, fixture.signature, fixture.timestamp, { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 }, fixture.now);
        const second = verifyAndNormalizeSendGridBatch(fixture.raw, fixture.signature, fixture.timestamp, { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 }, fixture.now);
        expect(first.events[0].canonical.eventId).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(second.events[0].canonical.eventId).toBe(first.events[0].canonical.eventId);
    });

    it('preserves signed UTF-8, Unicode and whitespace bytes without reserialization', () => {
        const fixture = signedBatch([{ event: 'processed', sg_event_id: 'olay-✓', 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000, ignored: '  boşluk  ' }]);
        const result = verifyAndNormalizeSendGridBatch(fixture.raw, fixture.signature, fixture.timestamp, { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 }, fixture.now);
        expect(result.events).toHaveLength(1);
        const mutated = Buffer.from(fixture.raw.toString('utf8').replace('  boşluk  ', ' boşluk '));
        expect(() => verifyAndNormalizeSendGridBatch(mutated, fixture.signature, fixture.timestamp, { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 }, fixture.now)).toThrow();
    });

    it.each([
        [[{ event: 'open', sg_event_id: 'evt', 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]],
        [[{ event: 'processed', sg_event_id: '', 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]],
        [[{ event: 'processed', sg_event_id: 'x'.repeat(257), 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]],
        [[{ event: 'processed', sg_event_id: 12, 'smtp-id': `<${token}@mail.example>`, timestamp: 1700000000 }]],
        [[{ event: 'processed', sg_event_id: 'evt', 'smtp-id': `<bad@mail.example>`, timestamp: 1700000000 }]],
        [[{ event: 'processed', sg_event_id: 'evt', 'smtp-id': `<${token}@mail.example>\r\nX: y`, timestamp: 1700000000 }]],
        [[]],
    ])('rejects the whole malformed batch before ingestion', (events) => {
        const fixture = signedBatch(events);
        expect(() => verifyAndNormalizeSendGridBatch(fixture.raw, fixture.signature, fixture.timestamp, { publicKeyCurrent: fixture.keys.publicKey, maxAgeSeconds: 300 }, fixture.now)).toThrow();
    });
});

describe('SendGrid batch outcome', () => {
    const event = { canonical: {} as any, transportMessageId: `<${token}@mail.example>`, eventIdHash: 'hash' };

    it('continues permanent failures and returns bodyless-success status', async () => {
        const ingest = vi.fn()
            .mockResolvedValueOnce({ duplicate: false })
            .mockRejectedValueOnce(new HttpError(404, 'EMAIL_DELIVERY_NOT_FOUND', 'not found'))
            .mockResolvedValueOnce({ duplicate: true });
        await expect(processSendGridBatch([event, event, event], ingest)).resolves.toEqual({
            statusCode: 204,
            counts: { applied: 1, duplicate: 1, permanentRejected: 1, transientFailed: 0 },
        });
        expect(ingest).toHaveBeenCalledTimes(3);
    });

    it('continues transient failures then returns 503', async () => {
        const ingest = vi.fn().mockRejectedValueOnce(new Error('db unavailable')).mockResolvedValueOnce({ duplicate: false });
        const result = await processSendGridBatch([event, event], ingest);
        expect(result.statusCode).toBe(503);
        expect(ingest).toHaveBeenCalledTimes(2);
    });

    it('records spam_report as an immediate aggregate-only signal only after invitation ingestion resolves', async () => {
        const receivedAt = new Date('2026-07-20T12:00:00.000Z');
        const spam = {
            canonical: {
                version: 1 as const,
                provider: 'sendgrid',
                eventId: 'provider-event-hash',
                deliveryId: token,
                status: 'complained' as const,
                occurredAt: '2026-07-20T11:59:00.000Z',
            },
            transportMessageId: `<${token}@mail.example>`,
            eventIdHash: 'x'.repeat(43),
        };
        const callOrder: string[] = [];
        const recordImmediateSignal = vi.fn(async () => { callOrder.push('signal'); });
        const ingest = vi.fn(async () => {
            callOrder.push('ingest');
            return { duplicate: false, outboxEventType: 'TENANT_ACCESS_INVITATION' };
        });

        await expect(processSendGridBatch([spam], ingest, receivedAt, { recordImmediateSignal }))
            .resolves.toMatchObject({ statusCode: 204 });
        expect(callOrder).toEqual(['ingest', 'signal']);
        expect(recordImmediateSignal).toHaveBeenCalledWith({
            signalType: 'SPAM_REPORT',
            eventIdentityHash: 'x'.repeat(43),
            occurredAt: new Date('2026-07-20T11:59:00.000Z'),
            receivedAt,
        });
    });

    it('does not emit spam_report for an invitation complaint rejected by the callback horizon', async () => {
        const complained = {
            canonical: {
                version: 1 as const,
                provider: 'sendgrid', eventId: 'hash', deliveryId: token,
                status: 'complained' as const, occurredAt: '2026-07-20T11:59:00.000Z',
            },
            transportMessageId: `<${token}@mail.example>`,
            eventIdHash: 'h'.repeat(43),
        };
        const ingest = vi.fn().mockResolvedValue({
            duplicate: false,
            callbackRejected: true,
            outboxEventType: 'TENANT_ACCESS_INVITATION',
        });
        const recordImmediateSignal = vi.fn().mockResolvedValue(undefined);

        await expect(processSendGridBatch(
            [complained],
            ingest,
            new Date('2026-07-20T12:00:00.000Z'),
            { recordImmediateSignal },
        )).resolves.toEqual({
            statusCode: 204,
            counts: { applied: 0, duplicate: 0, permanentRejected: 1, transientFailed: 0 },
        });
        expect(recordImmediateSignal).not.toHaveBeenCalled();
    });

    it('fails the batch transiently when an immediate safety signal cannot be persisted', async () => {
        const spam = {
            canonical: {
                version: 1 as const,
                provider: 'sendgrid', eventId: 'hash', deliveryId: token,
                status: 'complained' as const, occurredAt: '2026-07-20T11:59:00.000Z',
            },
            transportMessageId: `<${token}@mail.example>`,
            eventIdHash: 'x'.repeat(43),
        };
        const ingest = vi.fn().mockResolvedValue({
            duplicate: false,
            outboxEventType: 'TENANT_ACCESS_INVITATION',
        });
        const recordImmediateSignal = vi.fn().mockRejectedValue(new Error('db unavailable'));
        const result = await processSendGridBatch([spam], ingest, new Date('2026-07-20T12:00:00.000Z'), { recordImmediateSignal });
        expect(result).toMatchObject({ statusCode: 503, counts: { transientFailed: 1 } });
        expect(ingest).toHaveBeenCalledOnce();
    });

    it.each([
        'SECURITY_PASSWORD_RESET',
        'SECURITY_DEVICE_DELETION_CONFIRMATION',
        'PURCHASE_ORDER_APPROVAL_REQUIRED',
    ])('does not let a complained %s event disable the invitation sender', async (outboxEventType) => {
        const complained = {
            canonical: {
                version: 1 as const,
                provider: 'sendgrid', eventId: 'hash', deliveryId: token,
                status: 'complained' as const, occurredAt: '2026-07-20T11:59:00.000Z',
            },
            transportMessageId: `<${token}@mail.example>`,
            eventIdHash: 'c'.repeat(43),
        };
        const ingest = vi.fn().mockResolvedValue({ duplicate: false, outboxEventType });
        const recordImmediateSignal = vi.fn().mockResolvedValue(undefined);

        await expect(processSendGridBatch(
            [complained],
            ingest,
            new Date('2026-07-20T12:00:00.000Z'),
            { recordImmediateSignal },
        )).resolves.toMatchObject({ statusCode: 204, counts: { applied: 1 } });
        expect(recordImmediateSignal).not.toHaveBeenCalled();
    });

    it('uses the native provider ingress and reports a mixed-stream violation through the shared monitor', async () => {
        const receivedAt = new Date('2026-07-20T12:00:00.000Z');
        const processed = {
            canonical: {
                version: 1 as const,
                provider: 'sendgrid',
                eventId: 'provider-event-hash',
                deliveryId: token,
                status: 'processed' as const,
                occurredAt: '2026-07-20T11:59:00.000Z',
            },
            transportMessageId: `<${token}@mail.example>`,
            eventIdHash: 'm'.repeat(43),
        };
        const recordImmediateSignal = vi.fn().mockResolvedValue(undefined);
        webhookMocks.ingestProviderEmailDeliveryEvent.mockImplementationOnce(async (_payload, proof) => {
            await proof.onMixedStreamViolation();
            return { duplicate: false };
        });

        await expect(processSendGridBatch(
            [processed],
            undefined,
            receivedAt,
            { recordImmediateSignal },
        )).resolves.toEqual({
            statusCode: 204,
            counts: { applied: 1, duplicate: 0, permanentRejected: 0, transientFailed: 0 },
        });

        expect(webhookMocks.ingestProviderEmailDeliveryEvent).toHaveBeenCalledWith(processed.canonical, {
            transportMessageId: processed.transportMessageId,
            callbackHorizonMs: 180 * 24 * 60 * 60 * 1000,
            receivedAt,
            allowedOutboxEventTypes: expect.arrayContaining([
                'TENANT_ACCESS_INVITATION',
                'SECURITY_PASSWORD_RESET',
                'SECURITY_NEW_DEVICE_LOGIN',
                'SECURITY_DEVICE_DELETION_CONFIRMATION',
                'MATERIAL_REQUEST_SUBMITTED',
                'PURCHASE_ORDER_APPROVAL_REQUIRED',
                'PURCHASE_ORDER_RECEIVED',
            ]),
            providerSafetyStateId: 'sendgrid:tenant-access-invitation',
            onResolvedOutboxEventType: expect.any(Function),
            onMixedStreamViolation: expect.any(Function),
        });
        expect(recordImmediateSignal).toHaveBeenCalledWith({
            signalType: 'MIXED_STREAM',
            eventIdentityHash: 'm'.repeat(43),
            occurredAt: new Date('2026-07-20T11:59:00.000Z'),
            receivedAt,
        });
    });
});
