import rateLimit from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';

export const DOCUMENT_DOWNLOAD_MAX_CONCURRENT = 4;
export const DOCUMENT_DOWNLOAD_MAX_PER_WINDOW = 60;
export const DOCUMENT_DOWNLOAD_WINDOW_MS = 15 * 60 * 1000;

export function documentDownloadRateLimitKey(req: Request): string {
    const user = req.user;
    return user ? `${user.companyId}:${user.id}` : 'unauthenticated';
}

export function createDocumentDownloadRateLimiter(
    max = DOCUMENT_DOWNLOAD_MAX_PER_WINDOW,
): RequestHandler {
    return rateLimit({
        windowMs: DOCUMENT_DOWNLOAD_WINDOW_MS,
        max,
        keyGenerator: documentDownloadRateLimitKey,
        standardHeaders: true,
        legacyHeaders: false,
        validate: false,
        handler: (_req, res) => {
            res.status(429).json({
                error: {
                    code: 'DOCUMENT_DOWNLOAD_RATE_LIMITED',
                    message: 'Too many document download requests. Please try again later.',
                },
            });
        },
    });
}

export function createDocumentDownloadConcurrencyGuard(
    maxConcurrent = DOCUMENT_DOWNLOAD_MAX_CONCURRENT,
): RequestHandler {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
        throw new Error('DOCUMENT_DOWNLOAD_CONCURRENCY_INVALID');
    }
    let active = 0;

    return (_req, res, next) => {
        if (active >= maxConcurrent) {
            res.setHeader('Retry-After', '1');
            res.status(503).json({
                error: {
                    code: 'DOCUMENT_DOWNLOAD_CAPACITY_EXCEEDED',
                    message: 'Document download capacity is temporarily unavailable.',
                },
            });
            return;
        }

        active += 1;
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            active -= 1;
        };
        res.once('finish', release);
        res.once('close', release);
        try {
            next();
        } catch (error) {
            release();
            throw error;
        }
    };
}

export const documentDownloadRateLimiter = createDocumentDownloadRateLimiter();
export const documentDownloadConcurrencyGuard = createDocumentDownloadConcurrencyGuard();

export function isMalwareScannedStorageKey(key: string): boolean {
    const segments = key.split('/');
    return segments.length === 3 && (segments[1] === 'documents' || segments[1] === 'manuals');
}

export const retireMalwareScannedSignedLinks: RequestHandler = (req, res, next) => {
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!isMalwareScannedStorageKey(key)) {
        next();
        return;
    }
    res.status(410).json({
        error: {
            code: 'DOCUMENT_SIGNED_LINK_RETIRED',
            message: 'This document link has been retired. Request a new authorized download.',
        },
    });
};
