import { Request, Response, NextFunction } from 'express';
import logger from '../config/logger';
import { captureException } from '../config/sentry';
import { buildErrorResponse, ErrorCode } from '../utils/errors';

// Error handler middleware
export const errorHandler = (
    err: Error,
    req: Request,
    res: Response,
    next: NextFunction
): void => {
    logger.error('Unhandled error', {
        error: err.message,
        stack: err.stack,
        method: req.method,
        path: req.originalUrl,
        requestId: (req as any).requestId
    });

    // Report to Sentry with request context
    captureException(err, {
        requestId: (req as any).requestId,
        method: req.method,
        path: req.originalUrl,
        userId: (req as any).user?.id,
        tenantId: (req as any).user?.companyId,
    });

    // Prisma errors
    if (err.name === 'PrismaClientKnownRequestError') {
        const devMessage = process.env.NODE_ENV === 'development' ? err.message : undefined;
        res.status(400).json(
            buildErrorResponse(ErrorCode.DATABASE_ERROR, 'Database operation failed', devMessage)
        );
        return;
    }

    // Validation errors
    if (err.name === 'ValidationError') {
        res.status(400).json(
            buildErrorResponse(ErrorCode.VALIDATION_ERROR, err.message)
        );
        return;
    }

    // Default error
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
