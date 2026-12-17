import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { LogAction, Prisma } from '@prisma/client';
import logger from '../config/logger';
import { ActivityContext, redactSafeMetadata, setActivityContext, writeActivityEvent } from '../services/activityEventService';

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

const API_PREFIX = /^\/api(?:\/v1)?\//;

function stringField(value: unknown, key: string): string | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const field = (value as Record<string, unknown>)[key];
    return typeof field === 'string' && field ? field : undefined;
}

/**
 * What a mutation touched, read from what the request already carries: the
 * mounted route (`/api/v1/work-orders/:id/complete` -> `work-orders`), its first
 * route parameter (`:id` preferred), else the id of the record in the response.
 * Read synchronously in `res.json`, while `req.route` and `req.params` still
 * belong to the handler that answered.
 */
function deriveMutationTarget(req: Request, body: unknown): Pick<ActivityContext, 'entityType' | 'entityId' | 'facilityId'> & { routePattern?: string } {
    const routePath = req.route?.path;
    const routePattern = typeof routePath === 'string'
        ? `${req.baseUrl || ''}${routePath === '/' ? '' : routePath}`
        : undefined;
    const params: Record<string, string> = req.params || {};
    const record = stringField(body, 'id') ? body : (body as { data?: unknown } | null)?.data;
    return {
        entityType: routePattern?.replace(API_PREFIX, '').split('/')[0] || 'Mutation',
        entityId: params.id || Object.values(params)[0] || stringField(record, 'id') || null,
        facilityId: params.facilityId || stringField(record, 'facilityId') || null,
        routePattern,
    };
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
                const { routePattern, ...target } = deriveMutationTarget(req, body);

                setImmediate(() => {
                    const existingContext = req.activityContext;
                    setActivityContext(req, {
                        ...(existingContext
                            ? {
                                ...existingContext,
                                entityId: existingContext.entityId || target.entityId,
                                facilityId: existingContext.facilityId || target.facilityId,
                            }
                            : { eventCode: 'GENERIC_MUTATION', category: 'SYSTEM', ...target }),
                        safeMetadata: {
                            ...(existingContext?.safeMetadata && typeof existingContext.safeMetadata === 'object'
                                ? existingContext.safeMetadata
                                : {}),
                            routePattern,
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
