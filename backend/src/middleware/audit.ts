import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { LogAction, Prisma } from '@prisma/client';

/**
 * Audit logging utility.
 * Logs significant user actions to the ActivityLog table.
 */
export const logActivity = async (
    userId: string,
    action: LogAction,
    entityType: string,
    entityId: string | null,
    description: string,
    metadata?: Prisma.InputJsonValue,
    companyId?: string
): Promise<void> => {
    try {
        await prisma.activityLog.create({
            data: {
                userId,
                action,
                entityType,
                entityId,
                description,
                metadata: metadata || undefined,
                companyId: companyId || undefined
            }
        });
    } catch (error) {
        // Don't let audit logging failures break the app
        console.error('Audit log failed:', error);
    }
};

/**
 * Request logging middleware for tracking API access patterns.
 * Logs mutating requests (POST, PUT, DELETE) only — not GETs.
 */
export const auditMiddleware = (
    req: Request,
    res: Response,
    next: NextFunction
): void => {
    // Only log after response is sent, and only for mutating methods
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const originalSend = res.json.bind(res);

        res.json = (body: any) => {
            // Log only successful mutations
            if (res.statusCode >= 200 && res.statusCode < 300 && req.user) {
                const action = req.method === 'POST' ? LogAction.CREATE
                    : req.method === 'DELETE' ? LogAction.DELETE
                    : LogAction.UPDATE;

                setImmediate(() => {
                    logActivity(
                        req.user!.id,
                        action,
                        req.baseUrl + req.path,
                        req.params.id || null,
                        `${req.method} ${req.originalUrl}`,
                        { statusCode: res.statusCode, ip: req.ip },
                        req.user!.companyId
                    ).catch(() => { /* swallow */ });
                });
            }

            return originalSend(body);
        };
    }

    next();
};
