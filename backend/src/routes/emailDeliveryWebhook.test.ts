import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationDeliveryStatus } from '@prisma/client';

const { ingestEmailDeliveryEvent } = vi.hoisted(() => ({
    ingestEmailDeliveryEvent: vi.fn(),
}));

vi.mock('../services/emailDeliveryWebhookService', () => ({ ingestEmailDeliveryEvent }));

import {
    EMAIL_DELIVERY_WEBHOOK_PATH,
    assignEmailDeliveryWebhookRequestId,
    emailDeliveryWebhookErrorHandler,
    emailDeliveryWebhookHandler,
    prepareEmailDeliveryWebhookRequest,
    verifyAndParseEmailDeliveryWebhook,
} from './emailDeliveryWebhook';

function response() {
    return {
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
    } as any;
}

function signedRequest(body: string, overrides: Record<string, string> = {}) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const secret = 'test-email-delivery-webhook-secret-32-bytes';
    const signature = crypto
        .createHmac('sha256', secret)
        .update(`neryth-email-event-v1\n${timestamp}\n${body}`)
        .digest('hex');
    return {
        method: 'POST',
        path: '/api/v1/email-delivery-events',
        headers: {
            'content-type': 'application/json',
            'x-neryth-email-timestamp': timestamp,
            'x-neryth-email-signature': `v1=${signature}`,
            ...overrides,
        },
        body: Buffer.from(body),
        get(name: string) {
            return this.headers[name.toLowerCase() as keyof typeof this.headers];
        },
    } as any;
}

async function runVerification(req: any) {
    const res = response();
    const next = vi.fn();
    await verifyAndParseEmailDeliveryWebhook(req, res, next);
    return { res, next };
}

describe('email delivery webhook route', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED = 'true';
        process.env.EMAIL_DELIVERY_WEBHOOK_SECRET = 'test-email-delivery-webhook-secret-32-bytes';
    });

    it('verifies the exact raw body before parsing it', async () => {
        const body = JSON.stringify({
            version: 1,
            provider: 'provider_a',
            eventId: 'event_1',
            deliveryId: `${'A'.repeat(43)}.${'B'.repeat(43)}`,
            status: 'delivered',
            occurredAt: '2026-07-17T12:00:00.000Z',
        });
        const req = signedRequest(body);
        const { res, next } = await runVerification(req);

        expect(next).toHaveBeenCalledOnce();
        expect(req.body).toEqual(JSON.parse(body));
        expect(req.emailDeliveryWebhookVerified).toBe(true);
        expect(res.status).not.toHaveBeenCalled();
    });

    it('is disabled by default and fails closed when enabled with a weak secret', async () => {
        delete process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED;
        let result = await runVerification(signedRequest('{}'));
        expect(result.res.status).toHaveBeenCalledWith(404);
        expect(result.res.json).toHaveBeenCalledWith(expect.objectContaining({
            error: expect.objectContaining({ code: 'EMAIL_DELIVERY_WEBHOOK_DISABLED' }),
        }));

        process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED = 'true';
        process.env.EMAIL_DELIVERY_WEBHOOK_SECRET = 'weak';
        result = await runVerification(signedRequest('{}'));
        expect(result.res.status).toHaveBeenCalledWith(503);
        expect(result.next).not.toHaveBeenCalled();

        process.env.JWT_SECRET = 'reused-secret-that-is-definitely-at-least-32-bytes';
        process.env.EMAIL_DELIVERY_WEBHOOK_SECRET = process.env.JWT_SECRET;
        result = await runVerification(signedRequest('{}'));
        expect(result.res.status).toHaveBeenCalledWith(503);
        delete process.env.JWT_SECRET;
    });

    it('rejects signed invalid UTF-8 without passing replacement text to JSON parsing', async () => {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const bytes = Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d]);
        const signature = crypto.createHmac('sha256', process.env.EMAIL_DELIVERY_WEBHOOK_SECRET!)
            .update('neryth-email-event-v1\n')
            .update(timestamp)
            .update('\n')
            .update(bytes)
            .digest('hex');
        const req = signedRequest('{}', {
            'x-neryth-email-timestamp': timestamp,
            'x-neryth-email-signature': `v1=${signature}`,
        });
        req.body = bytes;
        const { res, next } = await runVerification(req);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
    });

    it('rejects wrong content type and compressed bodies before raw parsing', () => {
        for (const headers of [
            { 'content-type': 'text/plain' },
            { 'content-type': 'application/json', 'content-encoding': 'gzip' },
        ]) {
            const res = response();
            const next = vi.fn();
            prepareEmailDeliveryWebhookRequest({ headers } as any, res, next);
            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(415);
        }
    });

    it('maps raw-parser size failures locally without leaking parser details', () => {
        const res = response();
        emailDeliveryWebhookErrorHandler(
            { type: 'entity.too.large', status: 413, body: 'secret raw body' },
            {} as any,
            res,
            vi.fn(),
        );
        expect(res.status).toHaveBeenCalledWith(413);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: { code: 'EMAIL_DELIVERY_PAYLOAD_TOO_LARGE', message: 'Webhook payload is too large' },
        });
        expect(JSON.stringify(res.json.mock.calls)).not.toContain('secret raw body');
    });

    it('assigns a request id before the limiter and maps known parser 4xx errors canonically', () => {
        const req = {} as any;
        const next = vi.fn();
        assignEmailDeliveryWebhookRequestId(req, {} as any, next);
        expect(req.requestId).toMatch(/^[0-9a-f-]{36}$/);
        expect(next).toHaveBeenCalledOnce();

        const res = response();
        emailDeliveryWebhookErrorHandler(
            { type: 'request.size.invalid', status: 400, body: 'sensitive bytes', message: 'raw parser detail' },
            req,
            res,
            vi.fn(),
        );
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: { code: 'EMAIL_DELIVERY_REQUEST_INVALID', message: 'Invalid webhook request' },
        });
        expect(JSON.stringify(res.json.mock.calls)).not.toContain('sensitive');
        expect(JSON.stringify(res.json.mock.calls)).not.toContain('parser detail');
    });

    it.each([
        ['missing timestamp', { 'x-neryth-email-timestamp': '' }],
        ['malformed timestamp', { 'x-neryth-email-timestamp': 'yesterday' }],
        ['missing signature', { 'x-neryth-email-signature': '' }],
        ['bad version', { 'x-neryth-email-signature': 'v2=00' }],
        ['bad signature', { 'x-neryth-email-signature': `v1=${'0'.repeat(64)}` }],
    ])('fails closed for %s', async (_label, headers) => {
        const { res, next } = await runVerification(signedRequest('{}', headers));
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: { code: 'EMAIL_DELIVERY_SIGNATURE_INVALID', message: 'Invalid webhook signature' },
        });
    });

    it.each([-301, 61])('rejects stale or future timestamps (%s seconds)', async (offset) => {
        const body = '{}';
        const timestamp = String(Math.floor(Date.now() / 1000) + offset);
        const secret = process.env.EMAIL_DELIVERY_WEBHOOK_SECRET!;
        const signature = crypto.createHmac('sha256', secret)
            .update(`neryth-email-event-v1\n${timestamp}\n${body}`).digest('hex');
        const { res, next } = await runVerification(signedRequest(body, {
            'x-neryth-email-timestamp': timestamp,
            'x-neryth-email-signature': `v1=${signature}`,
        }));
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            error: expect.objectContaining({ code: 'EMAIL_DELIVERY_TIMESTAMP_INVALID' }),
        }));
    });

    it('rejects body tampering and malformed JSON without exposing raw input', async () => {
        const original = signedRequest('{"status":"delivered"}');
        original.body = Buffer.from('{"status":"bounced"}');
        const tampered = await runVerification(original);
        expect(tampered.res.status).toHaveBeenCalledWith(401);

        const malformed = await runVerification(signedRequest('{not-json'));
        expect(malformed.res.status).toHaveBeenCalledWith(400);
        expect(malformed.res.json).toHaveBeenCalledWith({
            success: false,
            error: { code: 'EMAIL_DELIVERY_PAYLOAD_INVALID', message: 'Invalid webhook payload' },
        });
    });

    it('refuses to run the handler unless raw-body verification succeeded', async () => {
        const res = response();
        await emailDeliveryWebhookHandler({ body: {}, emailDeliveryWebhookVerified: false } as any, res, vi.fn());
        expect(res.status).toHaveBeenCalledWith(401);
        expect(ingestEmailDeliveryEvent).not.toHaveBeenCalled();
    });

    it('returns an idempotent 2xx receipt without leaking tenant or recipient data', async () => {
        ingestEmailDeliveryEvent.mockResolvedValue({ duplicate: true });
        const req = {
            emailDeliveryWebhookVerified: true,
            body: {
                version: 1,
                provider: 'provider_a',
                eventId: 'event_1',
                deliveryId: `${'A'.repeat(43)}.${'B'.repeat(43)}`,
                status: 'delivered',
                occurredAt: '2026-07-17T12:00:00.000Z',
            },
        } as any;
        const res = response();
        await emailDeliveryWebhookHandler(req, res, vi.fn());
        expect(ingestEmailDeliveryEvent).toHaveBeenCalledWith(req.body);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith({ success: true, data: { duplicate: true } });
    });

    it('is mounted at the actual callsite after Helmet and before CORS/parser without CSRF exemptions', () => {
        expect(EMAIL_DELIVERY_WEBHOOK_PATH).toBe('/api/v1/email-delivery/events');
        const indexSource = fs.readFileSync(path.join(__dirname, '../index.ts'), 'utf8');
        const csrfSource = fs.readFileSync(path.join(__dirname, '../middleware/csrf.ts'), 'utf8');
        const exactMount = indexSource.indexOf('mountEmailDeliveryWebhook(app);');
        const helmet = indexSource.indexOf('app.use(helmet({');
        const cors = indexSource.indexOf('app.use(cors(corsOptions))');
        const globalParser = indexSource.indexOf('app.use(express.json({ limit: JSON_BODY_LIMIT }))');
        expect(exactMount).toBeGreaterThan(0);
        expect(indexSource.match(/mountEmailDeliveryWebhook\(app\);/g)).toHaveLength(1);
        expect(exactMount).toBeGreaterThan(helmet);
        expect(exactMount).toBeLessThan(cors);
        expect(exactMount).toBeLessThan(globalParser);
        expect(csrfSource).not.toContain('/email-delivery/events');
    });
});

describe('normalized status contract', () => {
    it('uses the persisted delivery enum rather than provider strings', () => {
        expect(NotificationDeliveryStatus.PROVIDER_DELIVERED).toBe('PROVIDER_DELIVERED');
    });
});
