import { AdminAuthLevel, Prisma } from '@prisma/client';
import { prisma } from '../config/database';

const FORBIDDEN_KEY = /(password|secret|token|cookie|recovery|prompt|stack|authorization|private.?key)/i;

function redact(value: unknown, depth = 0): unknown {
    if (depth > 4) return '[REDACTED_DEPTH]';
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, 100).map(([key, item]) => [
        key,
        FORBIDDEN_KEY.test(key) ? '[REDACTED]' : redact(item, depth + 1),
    ]));
}

export interface AdminAuditInput {
    actor: { id: string };
    sessionId?: string;
    requestId?: string;
    userAgent?: string;
    authLevel?: AdminAuthLevel;
    action: string;
    target?: { companyId?: string; userId?: string; label?: string };
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    result: 'SUCCESS' | 'DENIED' | 'FAILED';
    description: string;
    ipAddress?: string;
}

export async function writeAdminAudit(input: AdminAuditInput): Promise<void> {
    await prisma.adminAuditLog.create({
        data: {
            adminUserId: input.actor.id,
            action: input.action,
            description: input.description.slice(0, 500),
            targetCompanyId: input.target?.companyId,
            targetUserId: input.target?.userId,
            ipAddress: input.ipAddress,
            requestId: input.requestId,
            sessionId: input.sessionId,
            userAgent: input.userAgent?.slice(0, 512),
            authLevel: input.authLevel,
            result: input.result,
            beforeAfter: { before: redact(input.before), after: redact(input.after) } as Prisma.InputJsonValue,
        },
    });
}

export const __adminAuditInternals = { redact, FORBIDDEN_KEY };
