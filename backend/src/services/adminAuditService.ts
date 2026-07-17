import { AdminAuditLog, AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { redactFreeForm } from '../config/logger';

const REDACTED_VALUE = '[REDACTED]';
const FORBIDDEN_KEY = /(authorization|cookie|credential|csrf|otp|totp|recovery|secret|token|password|prompt|stack|api[-_]?key|private[-_]?key)/i;
type MutableJsonObject = Record<string, Prisma.InputJsonValue | null>;

export interface AdminAuditActor {
    id: string;
    email?: string | null;
    role?: AdminRole | null;
    authLevel?: AdminAuthLevel | null;
    ipAddress?: string | null;
    userAgent?: string | null;
}

export interface AdminAuditTarget {
    companyId?: string | null;
    userId?: string | null;
    description?: string | null;
    metadata?: Record<string, unknown> | null;
}

export interface AdminAuditRequestContext {
    method?: string | null;
    path?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    params?: Record<string, unknown> | null;
    query?: Record<string, unknown> | null;
    body?: Record<string, unknown> | null;
}

export interface AdminAuditInput {
    actor: AdminAuditActor;
    sessionId?: string | null;
    requestId?: string | null;
    action: string;
    request?: AdminAuditRequestContext;
    target?: AdminAuditTarget;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    result?: Record<string, unknown> | null;
}

type AdminAuditClient = Pick<Prisma.TransactionClient, 'adminAuditLog'>;

export async function writeAdminAudit(
    input: AdminAuditInput,
    db: AdminAuditClient = prisma,
): Promise<AdminAuditLog> {
    const metadata = compactObject({
        request: compactObject({
            id: input.requestId ?? null,
            method: input.request?.method ?? null,
            path: input.request?.path ?? null,
            ipAddress: input.request?.ipAddress ?? input.actor.ipAddress ?? null,
            userAgent: input.request?.userAgent ?? input.actor.userAgent ?? null,
            params: input.request?.params ?? undefined,
            // Query strings and request bodies are intentionally excluded.
            // Key-name redaction can never prove arbitrary payloads secret-free.
        }),
        session: compactObject({
            id: input.sessionId ?? null,
        }),
        auth: compactObject({
            actorId: input.actor.id,
            actorEmail: input.actor.email ?? null,
            actorRole: input.actor.role ?? null,
            authLevel: input.actor.authLevel ?? null,
        }),
        target: compactObject({
            companyId: input.target?.companyId ?? null,
            userId: input.target?.userId ?? null,
            metadata: input.target?.metadata ?? undefined,
        }),
    });

    return db.adminAuditLog.create({
        data: {
            adminUserId: input.actor.id,
            action: input.action,
            description: normalizeDescription(input.target?.description, input.action),
            targetCompanyId: input.target?.companyId,
            targetUserId: input.target?.userId,
            metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
            requestId: input.requestId,
            sessionId: input.sessionId,
            userAgent: input.request?.userAgent ?? input.actor.userAgent,
            authLevel: input.actor.authLevel,
            result: sanitizeTopLevelJsonValue(input.result),
            beforeAfter: sanitizeBeforeAfter(input.before, input.after),
            ipAddress: input.request?.ipAddress ?? input.actor.ipAddress,
        },
    });
}

function normalizeDescription(description: string | null | undefined, action: string): string {
    const trimmedDescription = description?.trim();
    return trimmedDescription && trimmedDescription.length > 0 ? trimmedDescription : action;
}

function sanitizeBeforeAfter(
    before: Record<string, unknown> | null | undefined,
    after: Record<string, unknown> | null | undefined,
): Prisma.InputJsonValue | undefined {
    if (!before && !after) {
        return undefined;
    }

    const payload = compactObject({
        before: before ? sanitizeObject(before) : undefined,
        after: after ? sanitizeObject(after) : undefined,
    });

    return Object.keys(payload).length > 0 ? (payload as Prisma.InputJsonObject) : undefined;
}

function sanitizeObject(value: Record<string, unknown>): MutableJsonObject {
    const output: MutableJsonObject = {};

    for (const [key, rawValue] of Object.entries(value)) {
        if (rawValue === undefined) {
            continue;
        }

        if (FORBIDDEN_KEY.test(key)) {
            output[key] = REDACTED_VALUE;
            continue;
        }

        output[key] = sanitizeNestedJsonValue(rawValue);
    }

    return output;
}

function sanitizeTopLevelJsonValue(
    value: unknown,
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
    if (value === undefined) {
        return undefined;
    }

    if (value === null) {
        return Prisma.JsonNull;
    }

    return sanitizeNestedJsonValue(value) as Prisma.InputJsonValue;
}

function sanitizeNestedJsonValue(value: unknown): Prisma.InputJsonValue | null {
    if (value === null) {
        return null;
    }

    if (value instanceof Date) {
        return value.toISOString();
    }

    if (value instanceof Error) {
        return sanitizeObject({
            name: value.name,
            message: value.message,
            stack: value.stack,
        });
    }

    if (Array.isArray(value)) {
        return value.map((entry) => sanitizeNestedJsonValue(entry));
    }

    if (typeof value === 'string') {
        return redactFreeForm(value);
    }

    if (typeof value === 'boolean') {
        return value;
    }

    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : String(value);
    }

    if (typeof value === 'bigint') {
        return value.toString();
    }

    if (typeof value === 'object') {
        return sanitizeObject(value as Record<string, unknown>);
    }

    return String(value);
}

function compactObject(input: Record<string, unknown>): MutableJsonObject {
    const output: MutableJsonObject = {};

    for (const [key, value] of Object.entries(input)) {
        if (value === undefined || value === null) {
            continue;
        }

        if (typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
            const sanitized = sanitizeObject(value as Record<string, unknown>);
            if (Object.keys(sanitized).length === 0) {
                continue;
            }

            output[key] = sanitized as Prisma.InputJsonObject;
            continue;
        }

        const sanitizedValue = sanitizeNestedJsonValue(value);
        if (sanitizedValue !== undefined) {
            output[key] = sanitizedValue;
        }
    }

    return output;
}

export const __adminAuditInternals = {
    FORBIDDEN_KEY,
    REDACTED_VALUE,
    sanitizeTopLevelJsonValue,
    sanitizeNestedJsonValue,
};
