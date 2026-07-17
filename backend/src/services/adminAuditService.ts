import { AdminAuditLog, AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { prisma } from '../config/database';
import { redactFreeForm } from '../config/logger';

const REDACTED_VALUE = '[REDACTED]';
const FORBIDDEN_KEY = /(authorization|basic|bearer|cookie|credential|csrf|otp|totp|mfa|recovery|secret|token|jwt|password|passwd|pwd|prompt|stack|session|api[-_]?key|private[-_]?key)/i;
const AUDIT_HASH_PREFIX = 'sha256:';
const AUDIT_ACTION_PATTERN = /^[A-Z][A-Z0-9_]{1,127}$/;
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
    if (!AUDIT_ACTION_PATTERN.test(input.action)) {
        throw new Error('Admin audit action must be a stable uppercase code');
    }

    const metadata = compactObject({
        request: compactObject({
            id: input.requestId ?? null,
            method: input.request?.method ?? null,
            ipAddress: input.request?.ipAddress ?? input.actor.ipAddress ?? null,
            // Paths, params, query strings, bodies and user agents are deliberately
            // excluded. They are attacker-controlled and can carry opaque secrets
            // under names that no key-pattern scrubber can recognize reliably.
        }),
        session: compactObject({
            id: input.sessionId ? hashAuditString(input.sessionId) : null,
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
            metadata: input.target?.metadata ? sanitizeObject(input.target.metadata) : undefined,
        }),
    });

    return db.adminAuditLog.create({
        data: {
            adminUserId: input.actor.id,
            action: input.action,
            // Caller descriptions are free-form. Keep only the stable action code;
            // target identifiers remain queryable in their dedicated columns.
            description: input.action,
            targetCompanyId: input.target?.companyId,
            targetUserId: input.target?.userId,
            metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
            requestId: input.requestId,
            sessionId: input.sessionId ? hashAuditString(input.sessionId) : undefined,
            authLevel: input.actor.authLevel,
            result: sanitizeTopLevelJsonValue(input.result),
            beforeAfter: sanitizeBeforeAfter(input.before, input.after),
            ipAddress: input.request?.ipAddress ?? input.actor.ipAddress,
        },
    });
}

function hashAuditString(value: string): string {
    return `${AUDIT_HASH_PREFIX}${createHash('sha256').update(value, 'utf8').digest('hex')}`;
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
        // Arbitrary audit payload strings are irreversibly summarized. Pattern
        // redaction cannot distinguish an opaque credential from an ordinary ID.
        return hashAuditString(redactFreeForm(value));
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
    AUDIT_HASH_PREFIX,
    AUDIT_ACTION_PATTERN,
    hashAuditString,
    sanitizeTopLevelJsonValue,
    sanitizeNestedJsonValue,
};
