import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { loadSendGridWebhookConfig, type SendGridWebhookConfig } from '../config/sendgrid';
import logger from '../config/logger';
import { processSendGridBatch, verifyAndNormalizeSendGridBatch } from '../services/sendgridEventWebhookService';
import { HttpError } from '../utils/errors';

export const SENDGRID_EVENT_WEBHOOK_PATH = '/api/v1/email-delivery/providers/sendgrid';
export const SENDGRID_EVENT_WEBHOOK_ROUTE = /^\/api\/v1\/email-delivery\/providers\/sendgrid$/;

export const sendGridEventWebhookRawBody = express.raw({
    type: 'application/json',
    limit: '256kb',
    inflate: false,
});

export const sendGridEventWebhookLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 240,
    store: createRateLimitStore('sendgrid-webhook'),
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many SendGrid webhook requests' } },
});

function reject(res: Response, status: number, code: string, message: string): void {
    res.status(status).json({ error: { code, message } });
}

function exactlyOneHeader(req: Request, lowerName: string): string | null {
    let count = 0;
    for (let index = 0; index < req.rawHeaders.length; index += 2) {
        if (req.rawHeaders[index]?.toLowerCase() === lowerName) count += 1;
    }
    const value = req.headers[lowerName];
    return count === 1 && typeof value === 'string' ? value : null;
}

function simpleHeader(req: Request, name: string): string | null {
    const value = req.headers[name];
    return typeof value === 'string' ? value : null;
}

export function assignSendGridWebhookRequestId(req: Request, _res: Response, next: NextFunction): void {
    (req as Request & { requestId?: string }).requestId = crypto.randomUUID();
    next();
}

export function prepareSendGridWebhookRequest(req: Request, res: Response, next: NextFunction): void {
    const contentType = simpleHeader(req, 'content-type');
    const contentEncoding = simpleHeader(req, 'content-encoding');
    if (!contentType || !/^application\/json(?:\s*;.*)?$/i.test(contentType)) {
        reject(res, 415, 'SENDGRID_WEBHOOK_CONTENT_TYPE_INVALID', 'Content-Type must be application/json');
        return;
    }
    if (contentEncoding && contentEncoding.toLowerCase() !== 'identity') {
        reject(res, 415, 'SENDGRID_WEBHOOK_CONTENT_ENCODING_INVALID', 'Content-Encoding is not supported');
        return;
    }
    next();
}

function verificationMiddleware(config: SendGridWebhookConfig) {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!config.enabled) {
            reject(res, 404, 'SENDGRID_WEBHOOK_DISABLED', 'SendGrid webhook unavailable');
            return;
        }
        if (!Buffer.isBuffer(req.body) || !config.publicKeyCurrent) {
            reject(res, 503, 'SENDGRID_WEBHOOK_UNAVAILABLE', 'SendGrid webhook unavailable');
            return;
        }
        const signature = exactlyOneHeader(req, 'x-twilio-email-event-webhook-signature');
        const timestamp = exactlyOneHeader(req, 'x-twilio-email-event-webhook-timestamp');
        if (!signature || !timestamp) {
            reject(res, 401, 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', 'Invalid SendGrid webhook signature');
            return;
        }
        try {
            const verified = verifyAndNormalizeSendGridBatch(req.body, signature, timestamp, {
                publicKeyCurrent: config.publicKeyCurrent,
                publicKeyPrevious: config.publicKeyPrevious,
                maxAgeSeconds: config.maxAgeSeconds,
            });
            (req as Request & { sendGridVerifiedBatch?: typeof verified }).sendGridVerifiedBatch = verified;
            next();
        } catch (error) {
            next(error);
        }
    };
}

export async function sendGridEventWebhookHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
    const requestId = (req as Request & { requestId?: string }).requestId;
    const batch = (req as Request & { sendGridVerifiedBatch?: ReturnType<typeof verifyAndNormalizeSendGridBatch> }).sendGridVerifiedBatch;
    if (!batch) {
        reject(res, 401, 'SENDGRID_WEBHOOK_SIGNATURE_INVALID', 'Invalid SendGrid webhook signature');
        return;
    }
    try {
        const outcome = await processSendGridBatch(batch.events, undefined, batch.receivedAt);
        logger.info('SendGrid webhook batch processed', {
            requestId,
            eventCount: batch.events.length,
            keySlot: batch.keySlot,
            ...outcome.counts,
            eventIds: batch.events.map((event) => event.eventIdHash),
        });
        res.status(outcome.statusCode).end();
    } catch (error) {
        next(error);
    }
}

export function sendGridEventWebhookErrorHandler(error: any, _req: Request, res: Response, _next: NextFunction): void {
    if (error instanceof HttpError) {
        reject(res, error.statusCode, error.code, error.message);
        return;
    }
    if (error?.type === 'entity.too.large' || error?.status === 413) {
        reject(res, 413, 'SENDGRID_WEBHOOK_PAYLOAD_TOO_LARGE', 'Webhook payload is too large');
        return;
    }
    if (error && typeof error === 'object' && Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
        reject(res, error.status, 'SENDGRID_WEBHOOK_REQUEST_INVALID', 'Invalid webhook request');
        return;
    }
    reject(res, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function mountSendGridEventWebhook(app: Express, config = loadSendGridWebhookConfig()): void {
    app.post(
        SENDGRID_EVENT_WEBHOOK_ROUTE,
        assignSendGridWebhookRequestId,
        sendGridEventWebhookLimiter,
        prepareSendGridWebhookRequest,
        sendGridEventWebhookRawBody,
        verificationMiddleware(config),
        sendGridEventWebhookHandler,
        sendGridEventWebhookErrorHandler,
    );
}
