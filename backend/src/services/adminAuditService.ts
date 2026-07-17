import { AdminAuditLog, AdminAuthLevel, AdminRole, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { prisma } from '../config/database';

const REVIEWED_ADMIN_AUDIT_ACTIONS = [
    'ADMIN_2FA_DISABLED',
    'ADMIN_2FA_ENABLED',
    'ADMIN_2FA_SETUP_STARTED',
    'ADMIN_ALL_SESSIONS_REVOKED',
    'ADMIN_AI_QUOTA_DELETE',
    'ADMIN_AI_QUOTA_SAVE',
    'ADMIN_SUPPORT_REPLY',
    'ADMIN_SUPPORT_THREAD_UPDATE',
    'ADMIN_LOGIN_CHALLENGE_REQUESTED',
    'ADMIN_LOGIN_SUCCEEDED',
    'ADMIN_PASSKEY_DELETED',
    'ADMIN_PASSKEY_ENROLLED',
    'ADMIN_PASSKEY_REGISTRATION_REQUESTED',
    'ADMIN_RECOVERY_CODES_REGENERATED',
    'ADMIN_RECOVERY_LOGIN_SUCCEEDED',
    'ADMIN_SESSION_REFRESHED',
    'ADMIN_SESSION_REVOKED',
    'ADMIN_STEP_UP_CHALLENGE_REQUESTED',
    'ADMIN_STEP_UP_SUCCEEDED',
    'ADMIN_USAGE_ALERT_ACKNOWLEDGE',
    'ADMIN_USAGE_ALERT_NOTIFY',
    'ADMIN_USAGE_THRESHOLD_CREATE',
    'ADMIN_USAGE_THRESHOLD_DELETE',
    'ADMIN_USAGE_THRESHOLD_UPDATE',
    'ADMIN_USER_CREATE',
    'ADMIN_USER_DELETE',
    'ADMIN_USER_PASSWORD_RESET',
    'ADMIN_USER_UPDATE',
    'ANALYTICS_ACTIVITY_LOGS',
    'ANALYTICS_COMPANY_USERS',
    'ANALYTICS_FEEDBACK',
    'ANALYTICS_OVERVIEW',
    'ANALYTICS_USER_DETAILS',
    'ANALYTICS_USERS',
    'ANALYTICS_WORKS',
    'DOMAIN_ADD',
    'DOMAIN_DELETE',
    'DOMAIN_VERIFY',
    'IMPERSONATE',
    'IMPERSONATE_FAILED',
    'TENANT_ACTIVATE',
    'TENANT_ADMIN_RECOVERY',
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
const SUPPORT_CHANGED_FIELDS = new Set(['assignedAdminId', 'status']);
const ADMIN_USER_CHANGED_FIELDS = new Set(['isActive', 'name', 'role']);
const TENANT_CHANGED_FIELDS = new Set([
    'billingEmail',
    'logoUrl',
    'maxFacilities',
    'maxUsers',
    'name',
    'plan',
    'subscriptionEndDate',
    'subscriptionStartDate',
    'trialEndsAt',
]);
const TENANT_PLANS = new Set(['basic', 'pro', 'enterprise']);
const DOMAIN_VERIFY_FAILURE_REASONS = new Set([
    'DNS_TIMEOUT',
    'DNS_LOOKUP_FAILED',
    'DNS_RESPONSE_LIMIT_EXCEEDED',
    'DNS_RECORD_COUNT_INVALID',
    'CHALLENGE_MISMATCH',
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

type AdminAuditClient = {
    adminAuditLog: {
        create(args: Prisma.AdminAuditLogCreateArgs): PromiseLike<AdminAuditLog>;
    };
};

export async function writeAdminAudit(
    input: AdminAuditInput,
    db: AdminAuditClient = prisma,
): Promise<AdminAuditLog> {
    if (!REVIEWED_ACTION_SET.has(input.action)) {
        throw new Error('Admin audit action is not in the reviewed registry');
    }

    const adminUserId = requiredUuid(input.actor.id, 'actor.id');
    const targetCompanyId = optionalUuid(input.target?.companyId, 'target.companyId');
    const targetUserId = optionalUuid(input.target?.userId, 'target.userId');
    const requestId = optionalUuid(input.requestId, 'requestId');
    const rawSessionId = optionalUuid(input.sessionId, 'sessionId');
    const sessionId = rawSessionId ? correlateAdminAuditSessionId(rawSessionId) : undefined;
    const ipAddress = optionalIpAddress(input.request?.ipAddress ?? input.actor.ipAddress, 'ipAddress');
    const requestMethod = optionalHttpMethod(input.request?.method, 'request.method');
    const actorRole = optionalReviewedValue(input.actor.role, ADMIN_ROLES, 'actor.role');
    const authLevel = optionalReviewedValue(input.actor.authLevel, ADMIN_AUTH_LEVELS, 'actor.authLevel');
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

function optionalUuid(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    return requiredUuid(value, field);
}

function optionalIpAddress(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') throw new Error(`Admin audit ${field} must be an IP address`);
    const normalized = value.trim().toLowerCase();
    if (isIP(normalized) === 0) throw new Error(`Admin audit ${field} must be an IP address`);
    return normalized;
}

function optionalHttpMethod(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') throw new Error(`Admin audit ${field} is invalid`);
    const normalized = value.toUpperCase();
    if (!HTTP_METHODS.has(normalized)) throw new Error(`Admin audit ${field} is invalid`);
    return normalized;
}

function optionalReviewedValue(value: unknown, reviewed: Set<string>, field?: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'string' && reviewed.has(value)) return value;
    if (field) throw new Error(`Admin audit ${field} is invalid`);
    return undefined;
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
        const value = optionalUuid(metadata[field], `metadata.${field}`);
        if (value) output[field] = value;
    }
    return output;
}

function safeUuidCorrelation(value: string, purpose: string): string {
    const digest = createHash('sha256').update(`${purpose}\0${value}`, 'utf8').digest('hex').slice(0, 32).split('');
    digest[12] = '5';
    digest[16] = ['8', '9', 'a', 'b'][Number.parseInt(digest[16], 16) % 4];
    const hex = digest.join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function correlateAdminAuditSessionId(value: string): string {
    return safeUuidCorrelation(requiredUuid(value, 'sessionId'), 'admin-audit-session');
}

function sanitizeActionMetadata(
    action: AdminAuditAction,
    value: unknown,
): Prisma.InputJsonObject | undefined {
    if (!isPlainRecord(value)) return undefined;
    let output: MutableJsonObject = {};

    switch (action) {
        case 'ADMIN_USER_CREATE': {
            const role = optionalReviewedValue(value.role, ADMIN_ROLES);
            if (role) output.role = role;
            if (value.status === 'active') output.status = 'active';
            break;
        }
        case 'ADMIN_USER_UPDATE':
            if (Array.isArray(value.changedFields)) {
                const changedFields = [...new Set(value.changedFields
                    .filter((entry): entry is string => typeof entry === 'string' && ADMIN_USER_CHANGED_FIELDS.has(entry)))]
                    .sort();
                if (changedFields.length > 0) output.changedFields = changedFields;
            }
            break;
        case 'ADMIN_USER_PASSWORD_RESET':
            if (value.status === 'password-replaced') output.status = 'password-replaced';
            break;
        case 'ADMIN_USER_DELETE': {
            if (value.status === 'inactive') output.status = 'inactive';
            break;
        }
        case 'ADMIN_SUPPORT_REPLY':
            output = uuidMetadata(value, ['threadId']);
            break;
        case 'ADMIN_SUPPORT_THREAD_UPDATE': {
            output = uuidMetadata(value, ['threadId']);
            if (Array.isArray(value.changedFields)) {
                const changedFields = [...new Set(value.changedFields
                    .filter((entry): entry is string => typeof entry === 'string' && SUPPORT_CHANGED_FIELDS.has(entry)))]
                    .sort();
                if (changedFields.length > 0) output.changedFields = changedFields;
            }
            break;
        }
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
        case 'TENANT_CREATE': {
            const plan = optionalReviewedValue(value.plan, TENANT_PLANS);
            if (plan) output.plan = plan;
            if (typeof value.tenantAdminCreated === 'boolean') {
                output.tenantAdminCreated = value.tenantAdminCreated;
            }
            break;
        }
        case 'TENANT_UPDATE':
            if (Array.isArray(value.changedFields)) {
                const changedFields = [...new Set(value.changedFields
                    .filter((entry): entry is string => typeof entry === 'string' && TENANT_CHANGED_FIELDS.has(entry)))]
                    .sort();
                if (changedFields.length > 0) output.changedFields = changedFields;
            }
            break;
        case 'TENANT_SUSPEND':
        case 'TENANT_ACTIVATE':
            if (
                typeof value.affectedUserCount === 'number'
                && Number.isSafeInteger(value.affectedUserCount)
                && value.affectedUserCount >= 0
                && value.affectedUserCount <= 100_000
            ) {
                output.affectedUserCount = value.affectedUserCount;
            }
            if (action === 'TENANT_SUSPEND' && typeof value.reasonProvided === 'boolean') {
                output.reasonProvided = value.reasonProvided;
            }
            break;
        case 'DOMAIN_ADD':
        case 'DOMAIN_DELETE':
        case 'DOMAIN_VERIFY':
            output = uuidMetadata(value, ['domainId']);
            break;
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
    if (
        action === 'ADMIN_LOGIN_CHALLENGE_REQUESTED'
        || action === 'ADMIN_PASSKEY_REGISTRATION_REQUESTED'
        || action === 'ADMIN_STEP_UP_CHALLENGE_REQUESTED'
    ) {
        return value.status === 'attempted' ? { status: 'attempted' } : undefined;
    }
    if (action === 'ADMIN_USAGE_ALERT_NOTIFY') {
        return typeof value.notificationCount === 'number'
            && Number.isSafeInteger(value.notificationCount)
            && value.notificationCount >= 0
            && value.notificationCount <= 100_000
            ? { notificationCount: value.notificationCount }
            : undefined;
    }
    if (action === 'DOMAIN_VERIFY') {
        if (value.status === 'requested' || value.status === 'verified') {
            return { status: value.status };
        }
        if (value.status === 'failed' && typeof value.failureReason === 'string'
            && DOMAIN_VERIFY_FAILURE_REASONS.has(value.failureReason)) {
            return { status: 'failed', failureReason: value.failureReason };
        }
        throw new Error('Admin audit DOMAIN_VERIFY result is invalid');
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
