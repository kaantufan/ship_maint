import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from './redisRateLimitStore';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import logger from '../config/logger';

// Protected downloads are capped at 10 MiB by their routes. Four global slots
// bound live payload plus read/response copies below roughly 80 MiB per process.
export const DOCUMENT_DOWNLOAD_MAX_CONCURRENT = 4;
export const DOCUMENT_DOWNLOAD_MAX_CONCURRENT_PER_TENANT = 2;
export const DOCUMENT_DOWNLOAD_MAX_PER_WINDOW = 60;
export const DOCUMENT_DOWNLOAD_WINDOW_MS = 15 * 60 * 1000;
export const DOCUMENT_DOWNLOAD_DEADLINE_MS = 30_000;

const downloadAbortSignals = new WeakMap<Request, AbortSignal>();
const downloadWorkRegistrars = new WeakMap<Request, (work: Promise<unknown>) => void>();

type DocumentDownloadHandler = (
    req: Request,
    res: Response,
    next: NextFunction,
) => void | Promise<void>;

export class DocumentDownloadDeadlineError extends Error {
    constructor() {
        super('Document download exceeded the bounded execution deadline');
        this.name = 'DocumentDownloadDeadlineError';
    }
}

export function getDocumentDownloadAbortSignal(req: Request): AbortSignal | undefined {
    return downloadAbortSignals.get(req);
}

export function didDocumentDownloadExceedDeadline(req: Request): boolean {
    const signal = downloadAbortSignals.get(req);
    return signal?.aborted === true && signal.reason instanceof DocumentDownloadDeadlineError;
}

export function handleDocumentDownloadAbort(req: Request, res: Response): boolean {
    const signal = downloadAbortSignals.get(req);
    if (!signal?.aborted) return false;
    if (signal.reason instanceof DocumentDownloadDeadlineError && !res.headersSent) {
        res.setHeader('Retry-After', '1');
        res.status(503).json({
            error: {
                code: 'DOCUMENT_DOWNLOAD_DEADLINE_EXCEEDED',
                message: 'Document download did not complete within the bounded deadline.',
            },
        });
    }
    return true;
}

function sendDocumentDownloadDeadline(res: Response): void {
    if (res.headersSent) {
        if (!res.writableEnded) res.destroy();
        return;
    }
    res.setHeader('Retry-After', '1');
    res.status(503).json({
        error: {
            code: 'DOCUMENT_DOWNLOAD_DEADLINE_EXCEEDED',
            message: 'Document download did not complete within the bounded deadline.',
        },
    });
}

/**
 * Bind the complete async route lifecycle to the concurrency permit. Express 4
 * does not propagate an async handler's promise through `next()`, so the guard
 * and handler need this explicit bridge to cap work that outlives its response.
 */
export function createDocumentDownloadHandler(handler: DocumentDownloadHandler): DocumentDownloadHandler {
    return (req, res, next) => {
        const work = Promise.resolve().then(() => handler(req, res, next));
        downloadWorkRegistrars.get(req)?.(work);
        return work.catch(next);
    };
}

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
        store: createRateLimitStore('document-download'),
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
    options: {
        maxConcurrent?: number;
        maxPerTenant?: number;
        deadlineMs?: number;
    } = {},
): RequestHandler {
    const maxConcurrent = options.maxConcurrent ?? DOCUMENT_DOWNLOAD_MAX_CONCURRENT;
    const maxPerTenant = options.maxPerTenant ?? DOCUMENT_DOWNLOAD_MAX_CONCURRENT_PER_TENANT;
    const deadlineMs = options.deadlineMs ?? DOCUMENT_DOWNLOAD_DEADLINE_MS;
    if (
        !Number.isSafeInteger(maxConcurrent)
        || maxConcurrent < 1
        || !Number.isSafeInteger(maxPerTenant)
        || maxPerTenant < 1
        || maxPerTenant > maxConcurrent
        || !Number.isSafeInteger(deadlineMs)
        || deadlineMs < 1
    ) {
        throw new Error('DOCUMENT_DOWNLOAD_CONCURRENCY_INVALID');
    }
    let active = 0;
    const activeByTenant = new Map<string, number>();

    return (req, res, next) => {
        const tenantId = req.user?.companyId ?? 'unauthenticated';
        const tenantActive = activeByTenant.get(tenantId) ?? 0;
        if (active >= maxConcurrent || tenantActive >= maxPerTenant) {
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
        activeByTenant.set(tenantId, tenantActive + 1);
        const controller = new AbortController();
        downloadAbortSignals.set(req, controller.signal);
        let released = false;
        let workRegistered = false;
        let workSettled = false;
        let responseSettled = false;
        const release = () => {
            if (released) return;
            released = true;
            clearTimeout(deadline);
            active -= 1;
            const remaining = (activeByTenant.get(tenantId) ?? 1) - 1;
            if (remaining === 0) activeByTenant.delete(tenantId);
            else activeByTenant.set(tenantId, remaining);
        };
        const releaseWhenSettled = () => {
            if (workRegistered) {
                if (workSettled && responseSettled) release();
                return;
            }
            if (responseSettled) release();
        };
        downloadWorkRegistrars.set(req, (work) => {
            if (workRegistered) throw new Error('DOCUMENT_DOWNLOAD_WORK_ALREADY_REGISTERED');
            workRegistered = true;
            // The route's own error handler owns the rejection. The permit stays
            // held until both application work and socket delivery settle, so a
            // slow client cannot accumulate response buffers outside the cap.
            void work.finally(() => {
                workSettled = true;
                releaseWhenSettled();
            }).catch(() => undefined);
        });
        const deadline = setTimeout(() => {
            controller.abort(new DocumentDownloadDeadlineError());
            try {
                sendDocumentDownloadDeadline(res);
            } catch (error) {
                logger.error('Failed to terminate a timed-out document download', { error });
                if (!res.writableEnded) {
                    try {
                        res.destroy();
                    } catch {
                        // The live work permit remains held until handler settlement.
                    }
                }
            } finally {
                if (!workRegistered) release();
            }
        }, deadlineMs);
        deadline.unref?.();
        res.once('finish', () => {
            responseSettled = true;
            releaseWhenSettled();
        });
        res.once('close', () => {
            responseSettled = true;
            if (!controller.signal.aborted) {
                controller.abort(new Error('DOCUMENT_DOWNLOAD_CLIENT_CLOSED'));
            }
            releaseWhenSettled();
        });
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
