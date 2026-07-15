import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { LogAction, Prisma } from '@prisma/client';
import logger from '../config/logger';
import { redactSafeMetadata, setActivityContext, writeActivityEvent } from '../services/activityEventService';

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
    companyId?: string,
    ipAddress?: string,
    userNameSnapshot?: string
): Promise<void> => {
    try {
         
        await prisma.activityLog.create({
            data: {
                userId,
                // userNameSnapshot column added in V7.2 migration — Prisma client
                // regenerated after migration is applied; cast until then.
                ...(userNameSnapshot ? { userNameSnapshot } as any : {}),
                action,
                entityType,
                entityId,
                description,
                metadata: redactSafeMetadata(metadata),
                companyId: companyId || '',
                ipAddress: ipAddress || undefined
            }
        });
    } catch (error) {
        // Don't let audit logging failures break the app
        logger.error('Audit log failed', { error });
    }
};

/**
 * Extract client IP address from request, handling reverse proxies.
 */
export function getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        const first = Array.isArray(forwarded) ? forwarded[0] : forwarded.split(',')[0];
        return first.trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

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
    // God sessions are also logged with isGodSession flag for full audit trail
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const originalSend = res.json.bind(res);

        res.json = (body: any) => {
            // Log only successful mutations
            if (res.statusCode >= 200 && res.statusCode < 300 && req.user) {
                const clientIp = getClientIp(req);

                setImmediate(() => {
                    const existingContext = req.activityContext;
                    setActivityContext(req, {
                        ...(existingContext || {
                            eventCode: 'GENERIC_MUTATION',
                            category: 'SYSTEM',
                            entityType: 'Mutation',
                        }),
                        safeMetadata: {
                            ...(existingContext?.safeMetadata && typeof existingContext.safeMetadata === 'object'
                                ? existingContext.safeMetadata
                                : {}),
                            statusCode: res.statusCode,
                            ip: clientIp,
                            isGodSession: req.isGodSession || false,
                            godAdminId: req.godAdminId || undefined,
                        },
                    });

                    writeActivityEvent(req, 'SUCCESS').catch((err) => logger.warn('Audit log write failed', { error: err?.message }));
                });
            }

            return originalSend(body);
        };
    }

    next();
};
