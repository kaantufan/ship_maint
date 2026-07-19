import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ingestEmailDeliveryEvent } = vi.hoisted(() => ({ ingestEmailDeliveryEvent: vi.fn() }));
vi.mock('../services/emailDeliveryWebhookService', () => ({ ingestEmailDeliveryEvent }));

import { mountEmailDeliveryWebhook } from './emailDeliveryWebhook';
import { csrfProtection } from '../middleware/csrf';

const secret = 'runtime-email-delivery-webhook-secret-32-bytes';

function signedHeaders(body: string | Buffer): Record<string, string> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret)
        .update('neryth-email-event-v1\n')
        .update(timestamp)
        .update('\n')
        .update(body)
        .digest('hex');
    return {
        'content-type': 'application/json',
        'x-neryth-email-timestamp': timestamp,
        'x-neryth-email-signature': `v1=${signature}`,
    };
}

describe('email delivery webhook real Express runtime', () => {
    let server: http.Server;
    let baseUrl: string;
    const ordinaryPrismaLookup = vi.fn();
    const tenantResolver = vi.fn();

    beforeEach(async () => {
        vi.clearAllMocks();
        process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED = 'true';
        process.env.EMAIL_DELIVERY_WEBHOOK_SECRET = secret;
        ingestEmailDeliveryEvent.mockResolvedValue({ duplicate: false });
        const app = express();
        mountEmailDeliveryWebhook(app);
        // Represents the ordinary CORS/tenant/parser chain. Canonical webhook
        // requests must terminate before any of these application DB hooks.
        app.use(express.json({ limit: '10mb' }));
        app.use((req, _res, next) => {
            ordinaryPrismaLookup(req.path);
            tenantResolver(req.path);
            next();
        });
        app.use(csrfProtection);
        app.use((_req, res) => res.status(418).json({ ordinary: true }));
        server = app.listen(0, '127.0.0.1');
        await new Promise<void>((resolve) => server.once('listening', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('HTTP test server failed');
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterEach(async () => {
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    });

    it('preserves noncanonical raw bytes through signature verification before JSON parsing', async () => {
        const body = `{  "status" : "delivered", "eventId":"evt_runtime", "provider":"provider_a", "version":1, "deliveryId":"${'A'.repeat(43)}.${'B'.repeat(43)}", "occurredAt":"2026-07-17T12:00:00.000Z" }`;
        const response = await fetch(`${baseUrl}/api/v1/email-delivery/events`, {
            method: 'POST', headers: signedHeaders(body), body,
        });
        expect(response.status).toBe(200);
        expect(ingestEmailDeliveryEvent).toHaveBeenCalledWith(JSON.parse(body));
        expect(ordinaryPrismaLookup).not.toHaveBeenCalled();
        expect(tenantResolver).not.toHaveBeenCalled();
    });

    it.each([
        '/api/v1/email-delivery/events/',
        '/API/v1/email-delivery/events',
        '/api/email-delivery/events',
        '/api/v1/email-delivery/events-extra',
    ])('lets noncanonical path %s fall through the ordinary protected chain', async (path) => {
        const body = '{}';
        const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: signedHeaders(body), body });
        expect(response.status).toBe(403);
        expect(ordinaryPrismaLookup).toHaveBeenCalledWith(path);
        expect(ingestEmailDeliveryEvent).not.toHaveBeenCalled();
    });

    it('rejects missing/bad signatures before any ordinary/global or tenant DB boundary', async () => {
        const headerCases: Record<string, string>[] = [
            { 'content-type': 'application/json' },
            { ...signedHeaders('{}'), 'x-neryth-email-signature': `v1=${'0'.repeat(64)}` },
        ];
        for (const headers of headerCases) {
            const response = await fetch(`${baseUrl}/api/v1/email-delivery/events`, {
                method: 'POST', headers, body: '{}',
            });
            expect(response.status).toBe(401);
        }
        expect(ordinaryPrismaLookup).not.toHaveBeenCalled();
        expect(tenantResolver).not.toHaveBeenCalled();
        expect(ingestEmailDeliveryEvent).not.toHaveBeenCalled();
    });

    it('returns canonical runtime errors for size, content type, encoding and signed malformed JSON', async () => {
        const tooLarge = ' '.repeat(65 * 1024);
        let response = await fetch(`${baseUrl}/api/v1/email-delivery/events`, {
            method: 'POST', headers: signedHeaders(tooLarge), body: tooLarge,
        });
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({
            success: false,
            error: { code: 'EMAIL_DELIVERY_PAYLOAD_TOO_LARGE', message: 'Webhook payload is too large' },
        });

        response = await fetch(`${baseUrl}/api/v1/email-delivery/events`, {
            method: 'POST', headers: { ...signedHeaders('{}'), 'content-type': 'text/plain' }, body: '{}',
        });
        expect(response.status).toBe(415);

        response = await fetch(`${baseUrl}/api/v1/email-delivery/events`, {
            method: 'POST', headers: { ...signedHeaders('{}'), 'content-encoding': 'gzip' }, body: '{}',
        });
        expect(response.status).toBe(415);

        const malformed = '{not-json';
        response = await fetch(`${baseUrl}/api/v1/email-delivery/events`, {
            method: 'POST', headers: signedHeaders(malformed), body: malformed,
        });
        expect(response.status).toBe(400);
        expect(ordinaryPrismaLookup).not.toHaveBeenCalled();
    });
});
