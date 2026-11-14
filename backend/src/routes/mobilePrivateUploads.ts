import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { createMobileAttachmentRuntime, type MobileAttachmentRuntime } from '../services/mobileAttachmentRuntime';

const MAX_PART_BYTES = 5 * 1024 * 1024;
const PRIVATE_PATH = /^\/mobile-private\/[a-f0-9]{64}$/;
function reject(res: Response, status: number, code: string): void {
    res.status(status).json({ error: { code, message: 'Private attachment upload could not be accepted' } });
}

/** Signed capability PUTs authenticate independently of cookie-based JSON routes. */
export function mountMobilePrivateUploads(
    app: Express, runtime: MobileAttachmentRuntime | null = createMobileAttachmentRuntime(),
): void {
    const raw = express.raw({ type: () => true, limit: MAX_PART_BYTES, inflate: false });
    const limiter = rateLimit({
        windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
        store: createRateLimitStore('mobile-private-upload'),
        handler: (_req, res) => reject(res, 429, 'MOBILE_UPLOAD_RATE_LIMITED'),
    });
    app.use('/mobile-private', (req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Cache-Control', 'no-store');
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();
            if (!res.headersSent) reject(res, 408, 'MOBILE_UPLOAD_TIMEOUT');
            if (Buffer.isBuffer(req.body)) req.body.fill(0);
            req.destroy();
        }, 30_000);
        res.once('finish', () => clearTimeout(timer));
        res.once('close', () => clearTimeout(timer));
        req.once('aborted', () => controller.abort());
        res.once('close', () => { if (!res.writableFinished) controller.abort(); });
        if (req.originalUrl.length > 8192) { reject(res, 400, 'MOBILE_UPLOAD_REJECTED'); return; }
        const rawPath = req.originalUrl.split('?')[0];
        if (req.originalUrl.includes('#') || !PRIVATE_PATH.test(rawPath)) {
            reject(res, 404, 'MOBILE_UPLOAD_NOT_FOUND'); return;
        }
        const parsed = new URL(req.originalUrl, 'https://private-upload.invalid');
        if (parsed.pathname !== rawPath) { reject(res, 404, 'MOBILE_UPLOAD_NOT_FOUND'); return; }
        if (req.method !== 'PUT') { res.setHeader('Allow', 'PUT'); reject(res, 405, 'MOBILE_UPLOAD_METHOD_INVALID'); return; }
        if (!runtime?.receivePart || !runtime.authorizePart) { reject(res, 503, 'MOBILE_UPLOAD_UNAVAILABLE'); return; }
        const length = req.headers['content-length'];
        if (req.headers['content-encoding'] || typeof length !== 'string' || !/^[1-9][0-9]*$/.test(length)
            || Number(length) > MAX_PART_BYTES) { reject(res, 413, 'MOBILE_UPLOAD_BODY_INVALID'); return; }
        limiter(req, res, (limitError?: unknown) => {
            if (limitError) { next(limitError); return; }
            const headers: Record<string, string | undefined> = {};
            for (const name of ['content-type', 'content-range', 'content-length', 'content-encoding', 'transfer-encoding']) {
                const value = req.headers[name]; headers[name] = typeof value === 'string' ? value : undefined;
            }
            try { runtime.authorizePart!({ pathname: parsed.pathname, query: parsed.searchParams, headers }); }
            catch { reject(res, 403, 'MOBILE_UPLOAD_REJECTED'); return; }
            raw(req, res, (bodyError?: unknown) => {
                if (controller.signal.aborted || res.headersSent) {
                    if (Buffer.isBuffer(req.body)) req.body.fill(0);
                    return;
                }
                if (bodyError) { reject(res, 413, 'MOBILE_UPLOAD_BODY_INVALID'); return; }
                void runtime.receivePart!({ pathname: parsed.pathname, query: parsed.searchParams,
                    headers, body: req.body as Buffer, signal: controller.signal })
                    .then(({ etag }) => { if (!controller.signal.aborted) res.setHeader('ETag', etag).status(200).end(); })
                    .catch(() => { if (!res.headersSent && !controller.signal.aborted) reject(res, 403, 'MOBILE_UPLOAD_REJECTED'); })
                    .finally(() => { if (Buffer.isBuffer(req.body)) req.body.fill(0); });
            });
        });
    });
}
