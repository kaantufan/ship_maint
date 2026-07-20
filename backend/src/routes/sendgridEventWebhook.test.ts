import express from 'express';
import http from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../utils/errors';
import { processSendGridBatch } from '../services/sendgridEventWebhookService';
import {
    mountSendGridEventWebhook,
    sendGridEventWebhookErrorHandler,
    sendGridEventWebhookHandler,
    SENDGRID_EVENT_WEBHOOK_PATH,
} from './sendgridEventWebhook';

vi.mock('../services/sendgridEventWebhookService', async (importOriginal) => {
    const original = await importOriginal<typeof import('../services/sendgridEventWebhookService')>();
    return { ...original, processSendGridBatch: vi.fn().mockResolvedValue({ statusCode: 204, counts: { applied: 1, duplicate: 0, permanentRejected: 0, transientFailed: 0 } }) };
});

async function listen(app: express.Express): Promise<{ origin: string; close(): Promise<void> }> {
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('listen failed');
    return { origin: `http://127.0.0.1:${address.port}`, close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

async function rawPost(origin: string, path: string, headers: string[], body: string): Promise<{ status: number; body: string }> {
    const target = new URL(path, origin);
    return new Promise((resolve, reject) => {
        const request = http.request({
            hostname: target.hostname,
            port: target.port,
            path: target.pathname,
            method: 'POST',
            headers,
        }, (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
            response.on('end', () => resolve({
                status: response.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
            }));
        });
        request.once('error', reject);
        request.end(body);
    });
}

function mockResponse(): {
    response: Response;
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
} {
    const status = vi.fn();
    const json = vi.fn();
    const end = vi.fn();
    const response = { status, json, end } as unknown as Response;
    status.mockReturnValue(response);
    json.mockReturnValue(response);
    end.mockReturnValue(response);
    return { response, status, json, end };
}

describe('SendGrid raw webhook route', () => {
    const servers: Array<{ close(): Promise<void> }> = [];
    afterEach(async () => {
        await Promise.all(servers.splice(0).map((server) => server.close()));
        vi.clearAllMocks();
    });

    it('accepts exact signed bytes and returns a bodyless 204 before ordinary JSON middleware', async () => {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const token = `${'a'.repeat(43)}.${'b'.repeat(43)}`;
        const raw = Buffer.from(JSON.stringify([{ event: 'processed', sg_event_id: 'event-id', 'smtp-id': `<${token}@mail.example>`, timestamp: Number(timestamp) }]));
        const signature = sign('sha256', Buffer.concat([Buffer.from(timestamp, 'ascii'), raw]), keys.privateKey).toString('base64');
        const app = express();
        mountSendGridEventWebhook(app, { enabled: true, publicKeyCurrent: keys.publicKey, maxAgeSeconds: 300 });
        app.use(express.json());
        app.use((_req, res) => res.status(418).end());
        const server = await listen(app); servers.push(server);
        const response = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST', headers: {
                'content-type': 'application/json',
                'x-twilio-email-event-webhook-signature': signature,
                'x-twilio-email-event-webhook-timestamp': timestamp,
            }, body: raw,
        });
        expect(response.status).toBe(204);
        expect(await response.text()).toBe('');
    });

    it('is disabled by default and has no path aliases', async () => {
        const app = express();
        mountSendGridEventWebhook(app, { enabled: false, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);
        const disabled = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]' });
        expect(disabled.status).toBe(404);
        expect(await disabled.json()).toEqual({ error: { code: 'SENDGRID_WEBHOOK_DISABLED', message: 'SendGrid webhook unavailable' } });
        const alias = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]' });
        expect(alias.status).toBe(404);
        for (const invalidPath of [
            '/api/email-delivery/providers/sendgrid',
            '/api/v1/email-delivery/providers/sendgrid/events',
            '/api/v1/email-delivery/providers//sendgrid',
        ]) {
            const invalid = await fetch(`${server.origin}${invalidPath}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '[]',
            });
            expect(invalid.status).toBe(404);
        }
    });

    it('rejects wrong content type and non-identity content encoding before ingestion', async () => {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const app = express();
        mountSendGridEventWebhook(app, { enabled: true, publicKeyCurrent: keys.publicKey, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);
        const response = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: '[]' });
        expect(response.status).toBe(415);
        const wrongType = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: '[]',
        });
        expect(wrongType.status).toBe(415);
    });

    it('rejects repeated signature or timestamp headers before verification', async () => {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const app = express();
        mountSendGridEventWebhook(app, { enabled: true, publicKeyCurrent: keys.publicKey, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);
        const timestamp = String(Math.floor(Date.now() / 1000));

        const repeatedSignature = await rawPost(server.origin, SENDGRID_EVENT_WEBHOOK_PATH, [
            'content-type', 'application/json',
            'x-twilio-email-event-webhook-signature', 'first',
            'x-twilio-email-event-webhook-signature', 'second',
            'x-twilio-email-event-webhook-timestamp', timestamp,
        ], '[]');
        // Node may reject duplicate unique headers at the HTTP parser (400)
        // before Express can return the route's canonical 401. Both paths are
        // fail-closed and occur before signature verification or ingestion.
        expect([400, 401]).toContain(repeatedSignature.status);
        if (repeatedSignature.status === 401) {
            expect(JSON.parse(repeatedSignature.body)).toEqual({
                error: { code: 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', message: 'Invalid SendGrid webhook signature' },
            });
        }

        const repeatedTimestamp = await rawPost(server.origin, SENDGRID_EVENT_WEBHOOK_PATH, [
            'content-type', 'application/json',
            'x-twilio-email-event-webhook-signature', 'signature',
            'x-twilio-email-event-webhook-timestamp', timestamp,
            'x-twilio-email-event-webhook-timestamp', timestamp,
        ], '[]');
        expect([400, 401]).toContain(repeatedTimestamp.status);
    });

    it('rejects missing authentication headers and raw bodies over 256 KiB', async () => {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const app = express();
        mountSendGridEventWebhook(app, { enabled: true, publicKeyCurrent: keys.publicKey, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);
        const missing = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]',
        });
        expect(missing.status).toBe(401);
        expect(await missing.json()).toEqual({ error: { code: 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', message: 'Invalid SendGrid webhook signature' } });

        const oversized = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: `"${'x'.repeat(257 * 1024)}"`,
        });
        expect(oversized.status).toBe(413);
    });

    it('fails closed when webhook verification cannot be configured after accepting the raw body', async () => {
        const app = express();
        mountSendGridEventWebhook(app, { enabled: true, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);

        const response = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '[]',
        });

        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({
            error: { code: 'SENDGRID_WEBHOOK_UNAVAILABLE', message: 'SendGrid webhook unavailable' },
        });
        expect(processSendGridBatch).not.toHaveBeenCalled();
    });

    it('returns the canonical validation error when a valid signature signs an invalid batch', async () => {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const raw = Buffer.from('[]');
        const signature = sign('sha256', Buffer.concat([Buffer.from(timestamp, 'ascii'), raw]), keys.privateKey).toString('base64');
        const app = express();
        mountSendGridEventWebhook(app, { enabled: true, publicKeyCurrent: keys.publicKey, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);

        const response = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-twilio-email-event-webhook-signature': signature,
                'x-twilio-email-event-webhook-timestamp': timestamp,
            },
            body: raw,
        });

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({
            error: { code: 'SENDGRID_WEBHOOK_INVALID', message: 'Invalid SendGrid webhook request' },
        });
        expect(processSendGridBatch).not.toHaveBeenCalled();
    });

    it('does not ingest when the verified batch is absent and forwards an ingestion failure unchanged', async () => {
        const missingBatch = mockResponse();
        const missingBatchNext = vi.fn();
        await sendGridEventWebhookHandler({ requestId: 'request-missing-batch' } as unknown as Request, missingBatch.response, missingBatchNext);
        expect(missingBatch.status).toHaveBeenCalledWith(401);
        expect(missingBatch.json).toHaveBeenCalledWith({
            error: { code: 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', message: 'Invalid SendGrid webhook signature' },
        });
        expect(processSendGridBatch).not.toHaveBeenCalled();
        expect(missingBatchNext).not.toHaveBeenCalled();

        const receivedAt = new Date('2026-07-19T00:00:00.000Z');
        const events = [{ eventIdHash: 'event-hash' }];
        const processingError = new Error('ingestion temporarily unavailable');
        vi.mocked(processSendGridBatch).mockRejectedValueOnce(processingError);
        const failedBatch = mockResponse();
        const failedBatchNext = vi.fn();
        await sendGridEventWebhookHandler({
            requestId: 'request-failed-batch',
            sendGridVerifiedBatch: { events, keySlot: 'current', receivedAt },
        } as unknown as Request, failedBatch.response, failedBatchNext);
        expect(processSendGridBatch).toHaveBeenLastCalledWith(events, undefined, receivedAt);
        expect(failedBatch.status).not.toHaveBeenCalled();
        expect(failedBatchNext).toHaveBeenCalledWith(processingError);
    });

    it('maps route errors to canonical client responses without exposing unknown failures', () => {
        const httpErrorResponse = mockResponse();
        sendGridEventWebhookErrorHandler(
            new HttpError(422, 'SENDGRID_WEBHOOK_DOMAIN_REJECTED', 'Webhook sender domain rejected'),
            {} as Request,
            httpErrorResponse.response,
            vi.fn() as NextFunction,
        );
        expect(httpErrorResponse.status).toHaveBeenCalledWith(422);
        expect(httpErrorResponse.json).toHaveBeenCalledWith({
            error: { code: 'SENDGRID_WEBHOOK_DOMAIN_REJECTED', message: 'Webhook sender domain rejected' },
        });

        const malformedRequestResponse = mockResponse();
        sendGridEventWebhookErrorHandler({ status: 400 }, {} as Request, malformedRequestResponse.response, vi.fn() as NextFunction);
        expect(malformedRequestResponse.status).toHaveBeenCalledWith(400);
        expect(malformedRequestResponse.json).toHaveBeenCalledWith({
            error: { code: 'SENDGRID_WEBHOOK_REQUEST_INVALID', message: 'Invalid webhook request' },
        });

        const unknownErrorResponse = mockResponse();
        sendGridEventWebhookErrorHandler(new Error('database connection details'), {} as Request, unknownErrorResponse.response, vi.fn() as NextFunction);
        expect(unknownErrorResponse.status).toHaveBeenCalledWith(500);
        expect(unknownErrorResponse.json).toHaveBeenCalledWith({
            error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
        });
    });

    it('rate-limits one source after 240 webhook requests in 15 minutes', async () => {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const app = express();
        app.set('trust proxy', 1);
        mountSendGridEventWebhook(app, { enabled: true, publicKeyCurrent: keys.publicKey, maxAgeSeconds: 300 });
        const server = await listen(app); servers.push(server);
        const headers = {
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.42',
        };

        for (let requestNumber = 1; requestNumber <= 240; requestNumber += 1) {
            const response = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
                method: 'POST', headers, body: '[]',
            });
            expect(response.status).toBe(401);
        }
        const limited = await fetch(`${server.origin}${SENDGRID_EVENT_WEBHOOK_PATH}`, {
            method: 'POST', headers, body: '[]',
        });
        expect(limited.status).toBe(429);
        expect(await limited.json()).toEqual({
            error: { code: 'RATE_LIMITED', message: 'Too many SendGrid webhook requests' },
        });
    });
});
