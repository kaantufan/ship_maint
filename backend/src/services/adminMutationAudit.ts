import { AdminAuthLevel } from '@prisma/client';
import { Request, Response } from 'express';
import { AdminAuditClient, writeAdminAudit } from './adminAuditService';

export interface AdminMutationAuditDetails {
    action: string;
    safePath?: string;
    companyId?: string;
    userId?: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    result: Record<string, unknown>;
}

export class AdminAuditPersistenceError extends Error {
    constructor() {
        super('ADMIN_AUDIT_FAILED');
    }
}

function requestUserAgent(req: Request): string | undefined {
    const value = req.get?.('user-agent') ?? req.headers?.['user-agent'];
    return typeof value === 'string' ? value.slice(0, 512) : undefined;
}

export async function auditAdminMutation(
    req: Request,
    details: AdminMutationAuditDetails,
    db?: AdminAuditClient,
): Promise<void> {
    const userAgent = requestUserAgent(req);
    const safePath = details.safePath;
    const targetUserId = details.userId ?? (safePath ? req.adminUser!.id : undefined);
    try {
        await writeAdminAudit({
            actor: {
                id: req.adminUser!.id,
                email: req.adminUser!.email,
                role: req.adminUser!.role,
                authLevel: req.adminAuthLevel as AdminAuthLevel | undefined,
                ipAddress: req.ip,
                userAgent,
            },
            sessionId: req.adminSessionId,
            requestId: req.requestId,
            action: details.action,
            request: {
                method: req.method,
                path: safePath ?? req.originalUrl ?? req.path,
                ipAddress: req.ip,
                userAgent,
                params: safePath ? {} : req.params,
                query: safePath ? {} : req.query,
            },
            target: {
                companyId: details.companyId,
                userId: targetUserId,
                description: `${details.action} ${details.targetId || details.companyId || targetUserId || ''}`.trim(),
                metadata: details.metadata,
            },
            before: details.before,
            after: details.after,
            result: details.result,
        }, db);
    } catch (error) {
        if (db) throw new AdminAuditPersistenceError();
        throw error;
    }
}

export async function auditAdminMutationFailure(
    req: Request,
    details: Omit<AdminMutationAuditDetails, 'result'>,
    code: string,
): Promise<boolean> {
    try {
        await auditAdminMutation(req, {
            ...details,
            result: { outcome: 'failure', code },
        });
        return true;
    } catch {
        return false;
    }
}

export function respondAdminAuditUnavailable(res: Response): void {
    res.status(500).json({
        error: {
            code: 'ADMIN_AUDIT_FAILED',
            message: 'The admin operation could not be audited.',
        },
    });
}
