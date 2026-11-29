import { Request, Response, NextFunction } from 'express';
import logger from '../config/logger';
import { captureException } from '../config/sentry';
import { buildErrorResponse, ErrorCode, HttpError, INPUT_CAUSED_PRISMA_CODES } from '../utils/errors';

/**
 * Detect malformed JSON body raised by `express.json()` body parser.
 * It sets `err.type === 'entity.parse.failed'` and `statusCode === 400`.
 */
function isBodyParseError(err: any): boolean {
    return (
        err instanceof SyntaxError &&
        ((err as any).type === 'entity.parse.failed' ||
            (err as any).status === 400 ||
            /JSON|Unexpected token/i.test(err.message))
    );
}

/**
 * Detect CORS rejection raised by `cors()` middleware.
 * It throws plain Error('Origin not allowed by CORS') / Error('Origin not allowed').
 */
function isCorsError(err: any): boolean {
    if (!err || typeof err.message !== 'string') return false;
    return (
        err.message.includes('not allowed by CORS') ||
        err.message.startsWith('Origin not allowed')
    );
}

/**
 * Detect filesystem ENOENT — typically bot-scan against `/api/.env`,
 * `/api/v1/this-route-does-not-exist`, etc. handled by static-file fallback.
 */
function isENoEnt(err: any): boolean {
    return err && (err.code === 'ENOENT' || /ENOENT/.test(err.message || ''));
}

// Error handler middleware
export const errorHandler = (
    err: Error,
    req: Request,
    res: Response,
    _next: NextFunction
): void => {
    // ── 1. HttpError sub-classes (NotFoundError, ForbiddenError, ...) ──
    if (err instanceof HttpError) {
        // Quiet log — these are expected client-side situations.
        logger.info('Handled HttpError', {
            error: err.message,
            statusCode: err.statusCode,
            code: err.code,
            method: req.method,
            path: req.originalUrl,
            requestId: (req as any).requestId,
        });
        res.status(err.statusCode).json(
            buildErrorResponse(err.code, err.message, err.details)
        );
        return;
    }

    // ── 2. Body parser SyntaxError — malformed JSON from client ──
    if (isBodyParseError(err)) {
        logger.info('Malformed JSON body', {
            method: req.method,
            path: req.originalUrl,
            requestId: (req as any).requestId,
        });
        res.status(400).json(
            buildErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid JSON body')
        );
        return;
    }

    // ── 3. CORS rejection ──
    if (isCorsError(err)) {
        logger.info('CORS rejected', {
            method: req.method,
            path: req.originalUrl,
            origin: req.headers.origin,
            requestId: (req as any).requestId,
        });
        res.status(403).json(
            buildErrorResponse('CORS_REJECTED', 'Origin not allowed')
        );
        return;
    }

    // ── 4. Static-file ENOENT (bot scans / unknown paths) ──
    if (isENoEnt(err)) {
        logger.info('ENOENT for path', {
            method: req.method,
            path: req.originalUrl,
            requestId: (req as any).requestId,
        });
        res.status(404).json(
            buildErrorResponse(ErrorCode.NOT_FOUND, 'Not Found')
        );
        return;
    }

    // ── 5. Prisma known errors caused by the caller's input → 400 ──
    // Any other code (missing column, pool timeout, deadlock) is a server fault and falls through to 500.
    if (err.name === 'PrismaClientKnownRequestError' && INPUT_CAUSED_PRISMA_CODES.has(String((err as { code?: unknown }).code))) {
        logger.warn('Prisma known error', {
            error: err.message,
            method: req.method,
            path: req.originalUrl,
            requestId: (req as any).requestId,
        });
        const devMessage = process.env.NODE_ENV === 'development' ? err.message : undefined;
        res.status(400).json(
            buildErrorResponse(ErrorCode.DATABASE_ERROR, 'Database operation failed', devMessage)
        );
        return;
    }

    // ── 6. Generic ValidationError → 400 ──
    if (err.name === 'ValidationError') {
        logger.warn('ValidationError', {
            error: err.message,
            method: req.method,
            path: req.originalUrl,
            requestId: (req as any).requestId,
        });
        res.status(400).json(
            buildErrorResponse(ErrorCode.VALIDATION_ERROR, err.message)
        );
        return;
    }

    // ── 7. Truly unexpected — log + Sentry (5xx only) ──
    logger.error('Unhandled error', {
        error: err.message,
        stack: err.stack,
        method: req.method,
        path: req.originalUrl,
        requestId: (req as any).requestId,
    });
    captureException(err, {
        requestId: (req as any).requestId,
        method: req.method,
        path: req.originalUrl,
        userId: (req as any).user?.id,
        tenantId: (req as any).user?.companyId,
    });
    const devMessage = process.env.NODE_ENV === 'development' ? err.message : undefined;
    res.status(500).json(
        buildErrorResponse(ErrorCode.INTERNAL_ERROR, 'Internal server error', devMessage)
    );
};

// Not found handler — generic message so we don't echo the requested path/method
// back to the client (that's a free routing-pattern oracle for an attacker
// fuzzing the surface). The full path is still in the request log for ops use.
export const notFoundHandler = (
    req: Request,
    res: Response
): void => {
    logger.info('404 not found', {
        method: req.method,
        path: req.originalUrl,
        ip: req.ip,
        requestId: (req as any).requestId,
    });
    res.status(404).json(
        buildErrorResponse(ErrorCode.NOT_FOUND, 'Not Found')
    );
};
