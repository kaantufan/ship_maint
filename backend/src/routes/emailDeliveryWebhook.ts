import crypto from 'node:crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { ingestEmailDeliveryEvent } from '../services/emailDeliveryWebhookService';
import { buildErrorResponse, HttpError } from '../utils/errors';

const MAX_SIGNATURE_AGE_SECONDS = 300;
const MAX_SIGNATURE_FUTURE_SECONDS = 60;
const SIGNATURE_PATTERN = /^v1=([a-f0-9]{64})$/;
const TIMESTAMP_PATTERN = /^[0-9]{10}$/;

export const EMAIL_DELIVERY_WEBHOOK_PATH = '/api/v1/email-delivery/events';
export const EMAIL_DELIVERY_WEBHOOK_ROUTE = /^\/api\/v1\/email-delivery\/events$/;

export const emailDeliveryWebhookRawBody = express.raw({
    type: 'application/json',
    limit: '64kb',
    inflate: false,
});

export const emailDeliveryWebhookLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 120,
    store: createRateLimitStore('email-delivery-webhook'),
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: buildErrorResponse('RATE_LIMITED', 'Too many email delivery events'),
});

function reject(res: Response, status: number, code: string, message: string): void {
    res.status(status).json(buildErrorResponse(code, message));
}

function singleHeader(req: Request, name: string): string | null {
    const value = req.headers[name];
    return typeof value === 'string' ? value : null;
}

export function assignEmailDeliveryWebhookRequestId(req: Request, _res: Response, next: NextFunction): void {
    (req as Request & { requestId?: string }).requestId = crypto.randomUUID();
    next();
}

export function prepareEmailDeliveryWebhookRequest(req: Request, res: Response, next: NextFunction): void {
    const contentType = singleHeader(req, 'content-type');
    const contentEncoding = singleHeader(req, 'content-encoding');
    if (!contentType || !/^application\/json(?:\s*;.*)?$/i.test(contentType)) {
        reject(res, 415, 'EMAIL_DELIVERY_CONTENT_TYPE_INVALID', 'Content-Type must be application/json');
        return;
    }
    if (contentEncoding && contentEncoding.toLowerCase() !== 'identity') {
        reject(res, 415, 'EMAIL_DELIVERY_CONTENT_ENCODING_INVALID', 'Content-Encoding is not supported');
        return;
    }
    next();
}

export function verifyAndParseEmailDeliveryWebhook(req: Request, res: Response, next: NextFunction): void {
    if (process.env.EMAIL_DELIVERY_WEBHOOK_ENABLED !== 'true') {
        reject(res, 404, 'EMAIL_DELIVERY_WEBHOOK_DISABLED', 'Email delivery webhook unavailable');
        return;
    }
    const secret = process.env.EMAIL_DELIVERY_WEBHOOK_SECRET;
    const forbiddenSecrets = [
        process.env.JWT_SECRET,
        process.env.ADMIN_JWT_SECRET,
        process.env.ADMIN_SESSION_HMAC_SECRET,
    ].filter((value): value is string => Boolean(value));
    if (
        !secret
        || Buffer.byteLength(secret, 'utf8') < 32
        || forbiddenSecrets.includes(secret)
    ) {
        reject(res, 503, 'EMAIL_DELIVERY_WEBHOOK_UNAVAILABLE', 'Email delivery webhook unavailable');
        return;
    }
    if (!Buffer.isBuffer(req.body)) {
        reject(res, 400, 'EMAIL_DELIVERY_PAYLOAD_INVALID', 'Invalid webhook payload');
        return;
    }

    const timestampHeader = singleHeader(req, 'x-neryth-email-timestamp');
    const signatureHeader = singleHeader(req, 'x-neryth-email-signature');
    const signatureMatch = signatureHeader?.match(SIGNATURE_PATTERN);
    if (!timestampHeader || !TIMESTAMP_PATTERN.test(timestampHeader) || !signatureMatch) {
        reject(res, 401, 'EMAIL_DELIVERY_SIGNATURE_INVALID', 'Invalid webhook signature');
        return;
    }

    const timestamp = Number(timestampHeader);
    const now = Math.floor(Date.now() / 1000);
    if (timestamp < now - MAX_SIGNATURE_AGE_SECONDS || timestamp > now + MAX_SIGNATURE_FUTURE_SECONDS) {
        reject(res, 401, 'EMAIL_DELIVERY_TIMESTAMP_INVALID', 'Invalid webhook timestamp');
        return;
    }

    const supplied = Buffer.from(signatureMatch[1], 'hex');
    const expected = crypto
        .createHmac('sha256', secret)
        .update('neryth-email-event-v1\n', 'utf8')
        .update(timestampHeader, 'utf8')
        .update('\n', 'utf8')
        .update(req.body)
        .digest();
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        reject(res, 401, 'EMAIL_DELIVERY_SIGNATURE_INVALID', 'Invalid webhook signature');
        return;
    }

    try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(req.body);
        req.body = JSON.parse(decoded);
        (req as Request & { emailDeliveryWebhookVerified?: boolean }).emailDeliveryWebhookVerified = true;
        next();
    } catch {
        reject(res, 400, 'EMAIL_DELIVERY_PAYLOAD_INVALID', 'Invalid webhook payload');
    }
}

export function emailDeliveryWebhookErrorHandler(
    error: any,
    _req: Request,
    res: Response,
    _next: NextFunction,
): void {
    if (error instanceof HttpError) {
        reject(res, error.statusCode, error.code, error.message);
        return;
    }
    if (error?.type === 'entity.too.large' || error?.status === 413) {
        reject(res, 413, 'EMAIL_DELIVERY_PAYLOAD_TOO_LARGE', 'Webhook payload is too large');
        return;
    }
    if (
        error
        && typeof error === 'object'
        && Number.isInteger(error.status)
        && error.status >= 400
        && error.status < 500
    ) {
        reject(res, error.status, 'EMAIL_DELIVERY_REQUEST_INVALID', 'Invalid webhook request');
        return;
    }
    reject(res, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export async function emailDeliveryWebhookHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (!(req as Request & { emailDeliveryWebhookVerified?: boolean }).emailDeliveryWebhookVerified) {
        reject(res, 401, 'EMAIL_DELIVERY_SIGNATURE_INVALID', 'Invalid webhook signature');
        return;
    }
    try {
        const result = await ingestEmailDeliveryEvent(req.body);
        res.status(200).json({ success: true, data: result });
    } catch (error) {
        next(error);
    }
}

export function mountEmailDeliveryWebhook(app: Express): void {
    app.post(
        EMAIL_DELIVERY_WEBHOOK_ROUTE,
        assignEmailDeliveryWebhookRequestId,
        emailDeliveryWebhookLimiter,
        prepareEmailDeliveryWebhookRequest,
        emailDeliveryWebhookRawBody,
        verifyAndParseEmailDeliveryWebhook,
        emailDeliveryWebhookHandler,
        emailDeliveryWebhookErrorHandler,
    );
}
