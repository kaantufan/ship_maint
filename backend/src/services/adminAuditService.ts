import { AdminAuditLog, AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { isIP } from 'node:net';
import { prisma } from '../config/database';

const REVIEWED_ADMIN_AUDIT_ACTIONS = [
    'ADMIN_2FA_DISABLED',
    'ADMIN_2FA_ENABLED',
    'ADMIN_2FA_SETUP_STARTED',
    'ADMIN_AI_QUOTA_DELETE',
    'ADMIN_AI_QUOTA_SAVE',
    'ADMIN_SUPPORT_REPLY',
    'ADMIN_SUPPORT_THREAD_UPDATE',
    'ADMIN_USAGE_ALERT_ACKNOWLEDGE',
    'ADMIN_USAGE_ALERT_NOTIFY',
    'ADMIN_USAGE_THRESHOLD_CREATE',
    'ADMIN_USAGE_THRESHOLD_DELETE',
    'ADMIN_USAGE_THRESHOLD_UPDATE',
    'ADMIN_USER_CREATE',
    'ADMIN_USER_DELETE',
    'ADMIN_USER_PASSWORD_RESET',
    'ADMIN_USER_UPDATE',
    'DOMAIN_ADD',
    'DOMAIN_DELETE',
    'DOMAIN_VERIFY',
    'IMPERSONATE',
    'IMPERSONATE_FAILED',
    'TENANT_ACTIVATE',
    'TENANT_CREATE',
    'TENANT_SUSPEND',
    'TENANT_UPDATE',
] as const;

export type AdminAuditAction = typeof REVIEWED_ADMIN_AUDIT_ACTIONS[number];

const REVIEWED_ACTION_SET = new Set<string>(REVIEWED_ADMIN_AUDIT_ACTIONS);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HTTP_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT']);
const ADMIN_ROLES = new Set<string>(Object.values(AdminRole));
const ADMIN_AUTH_LEVELS = new Set<string>(Object.values(AdminAuthLevel));
const AUDIT_SCOPES = new Set(['company', 'user', 'COMPANY', 'FACILITY', 'GLOBAL', 'ROUTE', 'USER']);
const THRESHOLD_CHANGED_FIELDS = new Set([
    'cooldownSeconds',
    'enabled',
    'facilityId',
    'limit',
    'metric',
    'name',
    'routeTemplate',
    'scope',
    'severity',
    'userId',
    'window',
]);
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
    action: AdminAuditAction;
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
    if (!REVIEWED_ACTION_SET.has(input.action)) {
        throw new Error('Admin audit action is not in the reviewed registry');
    }

    const adminUserId = requiredUuid(input.actor.id, 'actor.id');
    const targetCompanyId = optionalUuid(input.target?.companyId);
    const targetUserId = optionalUuid(input.target?.userId);
    const requestId = optionalUuid(input.requestId);
    const sessionId = optionalUuid(input.sessionId);
    const ipAddress = optionalIpAddress(input.request?.ipAddress ?? input.actor.ipAddress);
    const requestMethod = optionalHttpMethod(input.request?.method);
    const actorRole = optionalReviewedValue(input.actor.role, ADMIN_ROLES);
    const authLevel = optionalReviewedValue(input.actor.authLevel, ADMIN_AUTH_LEVELS);
    const actionMetadata = sanitizeActionMetadata(input.action, input.target?.metadata);
    const result = sanitizeActionResult(input.action, input.result);
    // Free-form descriptions, request payloads and before/after objects are
    // omitted. They become persistent only after an action-specific schema
    // defines a bounded field and runtime validator below.

    const metadata = compactJsonObject({
        request: compactJsonObject({
            id: requestId,
            method: requestMethod,
        }),
        auth: compactJsonObject({
            actorRole,
            authLevel,
        }),
        target: actionMetadata,
    });

    return db.adminAuditLog.create({
        data: {
            adminUserId,
            action: input.action,
            description: input.action,
            targetCompanyId,
            targetUserId,
            metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
            requestId,
            sessionId,
            authLevel: authLevel as AdminAuthLevel | undefined,
            result,
            ipAddress,
        },
    });
}

function requiredUuid(value: unknown, field: string): string {
    if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
        throw new Error(`Admin audit ${field} must be a UUID`);
    }
    return value.toLowerCase();
}

function optionalUuid(value: unknown): string | undefined {
    return typeof value === 'string' && UUID_PATTERN.test(value)
        ? value.toLowerCase()
        : undefined;
}

function optionalIpAddress(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    return isIP(normalized) > 0 ? normalized : undefined;
}

function optionalHttpMethod(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = value.toUpperCase();
    return HTTP_METHODS.has(normalized) ? normalized : undefined;
}

function optionalReviewedValue(value: unknown, reviewed: Set<string>): string | undefined {
    return typeof value === 'string' && reviewed.has(value) ? value : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function uuidMetadata(
    metadata: Record<string, unknown>,
    fields: string[],
): MutableJsonObject {
    const output: MutableJsonObject = {};
    for (const field of fields) {
        const value = optionalUuid(metadata[field]);
        if (value) output[field] = value;
    }
    return output;
}

function sanitizeActionMetadata(
    action: AdminAuditAction,
    value: unknown,
): Prisma.InputJsonObject | undefined {
    if (!isPlainRecord(value)) return undefined;
    let output: MutableJsonObject = {};

    switch (action) {
        case 'ADMIN_2FA_DISABLED':
        case 'ADMIN_2FA_ENABLED':
        case 'ADMIN_2FA_SETUP_STARTED':
            if (value.factorType === 'TOTP') output.factorType = 'TOTP';
            break;
        case 'ADMIN_AI_QUOTA_DELETE':
        case 'ADMIN_AI_QUOTA_SAVE': {
            output = uuidMetadata(value, ['quotaId']);
            const scope = optionalReviewedValue(value.scope, AUDIT_SCOPES);
            if (scope) output.scope = scope;
            break;
        }
        case 'ADMIN_USAGE_THRESHOLD_CREATE': {
            output = uuidMetadata(value, ['thresholdId', 'facilityId']);
            const scope = optionalReviewedValue(value.scope, AUDIT_SCOPES);
            if (scope) output.scope = scope;
            break;
        }
        case 'ADMIN_USAGE_THRESHOLD_DELETE':
            output = uuidMetadata(value, ['thresholdId', 'facilityId']);
            break;
        case 'ADMIN_USAGE_THRESHOLD_UPDATE': {
            output = uuidMetadata(value, ['thresholdId']);
            if (Array.isArray(value.changedFields)) {
                const changedFields = [...new Set(value.changedFields
                    .filter((entry): entry is string => typeof entry === 'string' && THRESHOLD_CHANGED_FIELDS.has(entry)))]
                    .sort();
                if (changedFields.length > 0) output.changedFields = changedFields;
            }
            break;
        }
        case 'ADMIN_USAGE_ALERT_ACKNOWLEDGE':
            output = uuidMetadata(value, ['alertId', 'thresholdId']);
            break;
        case 'ADMIN_USAGE_ALERT_NOTIFY': {
            output = uuidMetadata(value, ['alertId', 'thresholdId']);
            if (value.targetMode === 'user' || value.targetMode === 'company') {
                output.targetMode = value.targetMode;
            }
            break;
        }
        default:
            break;
    }

    return Object.keys(output).length > 0 ? output as Prisma.InputJsonObject : undefined;
}

function sanitizeActionResult(
    action: AdminAuditAction,
    value: unknown,
): Prisma.InputJsonObject | undefined {
    if (!isPlainRecord(value)) return undefined;
    if (action === 'ADMIN_USAGE_ALERT_NOTIFY') {
        return typeof value.notificationCount === 'number'
            && Number.isSafeInteger(value.notificationCount)
            && value.notificationCount >= 0
            && value.notificationCount <= 100_000
            ? { notificationCount: value.notificationCount }
            : undefined;
    }
    return value.status === 'committed' ? { status: 'committed' } : undefined;
}

function compactJsonObject(
    input: Record<string, Prisma.InputJsonValue | undefined>,
): Prisma.InputJsonObject {
    const output: MutableJsonObject = {};
    for (const [key, value] of Object.entries(input)) {
        if (value === undefined) continue;
        if (isPlainRecord(value) && Object.keys(value).length === 0) continue;
        output[key] = value;
    }
    return output as Prisma.InputJsonObject;
}
