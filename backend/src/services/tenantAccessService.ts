import {
    LogAction,
    NotificationDeliveryStatus,
    NotificationOutboxChannel,
    NotificationOutboxStatus,
    NotificationReconciliationDecision,
    Prisma,
    UserRole,
    UserStatus,
} from '@prisma/client';
import { Request, Response, NextFunction } from 'express';
import {
    BadRequestError,
    ConflictError,
    ForbiddenError,
    NotFoundError,
    buildErrorResponse,
    HttpError,
} from '../utils/errors';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma as basePrisma } from '../config/database';
import {
    ensureActiveAdminRemains,
    lockAndReloadPersonnelMutationContext,
    PersonnelActor,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
} from './personnelAuthorizationService';
import { nextAuthorizationUpdatedAt } from '../utils/userAuthorizationVersion';
import { invalidateUserCache } from '../middleware/auth';
import { disconnectPersonnelSockets } from '../socket/socketServer';
import { generateUsername } from '../utils/usernameGenerator';
import { lockAndCheckTenantQuota } from './tenantQuotaService';
import { isOperationRole } from './planDefinitions';
import { canonicalizeEmail } from '../utils/emailCanonicalization';
import { checkEmailDeliverability } from '../utils/emailDeliverability';
import {
    getInvitationSummary,
    InvitationSummary,
    queueInvitationIntent,
    TENANT_ACCESS_INVITATION_EVENT,
} from './tenantAccessInvitationDelivery';
import {
    EMAIL_RECONCILIATION_REASON_CODES,
    isEmailReconciliationReasonCodeAllowed,
} from './emailReconciliationPolicy';
import {
    expireSecurityEventIntentsInTransaction,
    prepareSecurityAction,
    queueAccountDeactivatedSecurityEvent,
    queuePasswordResetSecurityEvent,
    SecurityEmailSuppressedError,
    SECURITY_PASSWORD_RESET,
    SECURITY_EMAIL_CHANGE_NEW,
    SECURITY_EMAIL_CHANGE_OLD,
} from './securityEventOutboxService';

/** Canonical tenant roles. SUPER_ADMIN is deliberately not part of this set. */
export const TENANT_ASSIGNABLE_ROLES = [
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
    UserRole.REQUESTER,
] as const;

export type TenantAssignableRole = typeof TENANT_ASSIGNABLE_ROLES[number];

export const TENANT_ACCESS_ACTIONS = [
    'CHANGE_ROLE',
    'ACTIVATE',
    'DEACTIVATE',
    'APPROVE',
    'RESTORE',
    'RESET_PASSWORD',
    'RESEND_CONFIRMATION',
    'RECONCILE_INVITATION',
] as const;

export type TenantAccessAction = typeof TENANT_ACCESS_ACTIONS[number];

export interface TenantAccessUser {
    id: string;
    name: string;
    email: string;
    accessRole: TenantAssignableRole;
    operationalRank: { id: string; name: string } | null;
    status: UserStatus;
    isActive: boolean;
    emailVerified: boolean;
    twoFactorEnabled: boolean;
    lastActiveAt: string | null;
    version: string;
    allowedActions: TenantAccessAction[];
    assignableRoles: TenantAssignableRole[];
    denialReasons: Partial<Record<TenantAccessAction, string>>;
    invitation: InvitationSummary | null;
}

export interface TenantAccessActor {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
}

export interface TenantAccessCreateInput {
    name: string;
    email: string;
    accessRole?: unknown;
    operationalRankId?: string | null;
    facilityIds?: string[];
    partIds?: string[];
}

export interface TenantAccessStateInput {
    action: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE';
}

export interface TenantAccessStateResult {
    data: TenantAccessUser;
    invitationQueued: boolean;
}

export interface InvitationReconciliationInput {
    outboxId: unknown;
    expectedVersion: unknown;
    expectedOutboxVersion: unknown;
    decision: unknown;
    reasonCode: unknown;
}

export const INVITATION_RECONCILIATION_REASON_CODES = EMAIL_RECONCILIATION_REASON_CODES;

export interface TenantAccessDb {
    user: any;
    rank: any;
    facility: any;
    facilityAssignment: any;
    partAssignment: any;
    refreshToken: any;
    deviceSession: any;
    activityLog: any;
    notificationOutbox: any;
    $transaction: any;
    $queryRaw: any;
}

/**
 * These fields belong to the new tenant-access contract. Personnel must not
 * silently accept them: ignoring one key in a mixed payload would otherwise
 * create a partial write that looks successful to the caller.
 */
export const LEGACY_TENANT_ACCESS_FIELDS = new Set([
    'role',
    'email',
    'status',
    'isActive',
    'password',
    'passwordHash',
    'passwordReset',
    'passwordResetToken',
    'passwordResetExpires',
    'emailVerification',
    'emailVerificationToken',
    'emailVerificationExpires',
    'deletedAt',
    'delete',
    'restore',
    'resetPassword',
    'approve',
    'invite',
    'activation',
]);

export function findLegacyTenantAccessFields(payload: unknown): string[] {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
    const record = payload as Record<string, unknown>;
    const fields = Object.keys(record)
        .filter((field) => LEGACY_TENANT_ACCESS_FIELDS.has(field));
    // Personnel's inline endpoint encodes the changed field as a value, so
    // inspect it too; otherwise `{ field: 'email', value: ... }` would bypass
    // the moved-field boundary while the top-level key remains harmless.
    if (typeof record.field === 'string' && LEGACY_TENANT_ACCESS_FIELDS.has(record.field)) {
        fields.push(record.field);
    }
    return [...new Set(fields)];
}

/** Route middleware used by the old personnel surface. */
export function rejectLegacyTenantAccessPayload(
    req: Request,
    res: Response,
    next: NextFunction,
): void {
    const fields = findLegacyTenantAccessFields(req.body);
    if (fields.length === 0) {
        next();
        return;
    }
    res.status(400).json(buildErrorResponse(
        'FIELD_MOVED_TO_TENANT_ACCESS',
        'Tenant access fields must be changed through the tenant access API',
        { fields },
    ));
}

/** Explicitly retire a canonical personnel endpoint with an atomic 400. */
export function rejectMovedTenantAccessEndpoint(
    _req: Request,
    res: Response,
    _next: NextFunction,
): void {
    res.status(400).json(buildErrorResponse(
        'FIELD_MOVED_TO_TENANT_ACCESS',
        'Tenant account lifecycle changes must use the tenant access API',
    ));
}

/** Exact tenant-admin guard. Hierarchical requireRole('ADMIN') is not enough. */
export function assertExactTenantAdmin(actor: Pick<TenantAccessActor, 'role'>): void {
    if (actor.role !== UserRole.ADMIN) {
        throw new ForbiddenError(
            'Only an active tenant ADMIN may manage tenant access',
            'TENANT_ACCESS_ADMIN_REQUIRED',
        );
    }
}

/** Express guard for all tenant-access routes. */
export function requireExactTenantAdmin(req: Request, res: Response, next: NextFunction): void {
    if (!req.user) {
        res.status(401).json(buildErrorResponse('AUTHENTICATION_REQUIRED', 'Authentication required'));
        return;
    }
    try {
        assertExactTenantAdmin(req.user);
        next();
    } catch (error) {
        const httpError = error instanceof HttpError
            ? error
            : new ForbiddenError('Tenant access is unavailable', 'TENANT_ACCESS_ADMIN_REQUIRED');
        res.status(httpError.statusCode).json(buildErrorResponse(httpError.code, httpError.message));
    }
}

const USER_ACCESS_SELECT = {
    id: true,
    name: true,
    email: true,
    role: true,
    rank: { select: { id: true, name: true } },
    status: true,
    isActive: true,
    emailVerified: true,
    twoFactorEnabled: true,
    updatedAt: true,
    deletedAt: true,
    deviceSessions: {
        where: { isActive: true },
        orderBy: { lastActiveAt: 'desc' },
        take: 1,
        select: { lastActiveAt: true },
    },
    emailVerificationInvitationId: true,
    emailVerificationResendAvailableAt: true,
    emailDeliveryComplaintAt: true,
    notificationOutbox: {
        where: { eventType: TENANT_ACCESS_INVITATION_EVENT },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
            id: true,
            status: true,
            deliveryStatus: true,
            invitationExpiresAt: true,
            lastAttemptAt: true,
            submittedAt: true,
            availableAt: true,
            providerNextRetryAt: true,
            updatedAt: true,
            quarantinedAt: true,
            reconciliationDecision: true,
        },
    },
} as const;

function isTenantRole(value: unknown): value is TenantAssignableRole {
    return typeof value === 'string'
        && (TENANT_ASSIGNABLE_ROLES as readonly string[]).includes(value.trim().toUpperCase());
}

export function resolveTenantAccessRole(value: unknown): TenantAssignableRole {
    if (value === undefined) return UserRole.TECHNICIAN;
    if (typeof value !== 'string') {
        throw new BadRequestError('accessRole must be a tenant role', 'INVALID_ACCESS_ROLE');
    }
    const normalized = value.trim().toUpperCase();
    if (normalized === UserRole.SUPER_ADMIN) {
        throw new ForbiddenError(
            'SUPER_ADMIN cannot be assigned in a tenant',
            'TENANT_SUPER_ADMIN_FORBIDDEN',
        );
    }
    if (!isTenantRole(normalized)) {
        throw new BadRequestError('Invalid tenant access role', 'INVALID_ACCESS_ROLE');
    }
    return normalized as TenantAssignableRole;
}

function toPersonnelActor(actor: TenantAccessActor): PersonnelActor {
    return {
        id: actor.id,
        companyId: actor.companyId,
        name: actor.name,
        role: actor.role,
        rank: null,
    };
}

function toLastActiveAt(user: any): string | null {
    const session = Array.isArray(user.deviceSessions) ? user.deviceSessions[0] : null;
    return session?.lastActiveAt instanceof Date
        ? session.lastActiveAt.toISOString()
        : typeof session?.lastActiveAt === 'string'
            ? session.lastActiveAt
            : null;
}

function targetIsActiveAdmin(user: any): boolean {
    return user.role === UserRole.ADMIN
        && user.status === UserStatus.APPROVED
        && user.isActive === true
        && user.deletedAt === null;
}

function buildCapabilities(
    actor: TenantAccessActor,
    user: any,
    activeAdminCount: number,
): Pick<TenantAccessUser, 'allowedActions' | 'assignableRoles' | 'denialReasons'> {
    const allowedActions: TenantAccessAction[] = [];
    const denialReasons: Partial<Record<TenantAccessAction, string>> = {};
    const isSelf = actor.id === user.id;
    const deny = (action: TenantAccessAction, reason: string) => {
        denialReasons[action] = reason;
    };
    const allow = (action: TenantAccessAction) => allowedActions.push(action);
    const suppress = (action: TenantAccessAction) => {
        const index = allowedActions.indexOf(action);
        if (index !== -1) allowedActions.splice(index, 1);
    };
    const latestInvitation = Array.isArray(user.notificationOutbox)
        ? user.notificationOutbox[0] ?? null
        : null;
    const hasCurrentInvitation = typeof user.emailVerificationInvitationId === 'string'
        && user.emailVerificationInvitationId.length > 0;

    if (isSelf) {
        deny('CHANGE_ROLE', 'SELF_ACCOUNT_CHANGE_FORBIDDEN');
        deny('ACTIVATE', 'SELF_ACCOUNT_CHANGE_FORBIDDEN');
        deny('DEACTIVATE', 'SELF_ACCOUNT_CHANGE_FORBIDDEN');
        deny('APPROVE', 'SELF_ACCOUNT_CHANGE_FORBIDDEN');
        deny('RESTORE', 'SELF_ACCOUNT_CHANGE_FORBIDDEN');
    } else {
        allow('CHANGE_ROLE');
        if (user.deletedAt !== null) {
            allow('RESTORE');
            deny('ACTIVATE', 'RESTORE_REQUIRED');
            deny('DEACTIVATE', 'PERSONNEL_ALREADY_DELETED');
        } else if (user.isActive) {
            if (targetIsActiveAdmin(user) && activeAdminCount <= 1) {
                deny('DEACTIVATE', 'LAST_ACTIVE_ADMIN_REQUIRED');
            } else {
                allow('DEACTIVATE');
            }
            deny('ACTIVATE', 'PERSONNEL_ALREADY_ACTIVE');
        } else {
            allow('ACTIVATE');
            deny('DEACTIVATE', 'PERSONNEL_ALREADY_INACTIVE');
        }

        if (user.status === UserStatus.PENDING && user.deletedAt === null && !user.emailVerified) {
            if (hasCurrentInvitation) {
                deny('APPROVE', 'INVITATION_ALREADY_EXISTS');
            } else {
                allow('APPROVE');
            }
            if (user.isActive && hasCurrentInvitation) {
                allow('RESEND_CONFIRMATION');
            } else if (!user.isActive) {
                deny('RESEND_CONFIRMATION', 'PERSONNEL_INACTIVE');
            } else {
                deny('RESEND_CONFIRMATION', 'INVITATION_RESEND_UNAVAILABLE');
            }
        } else if (user.status === UserStatus.PENDING && user.emailVerified) {
            deny('APPROVE', 'INVITATION_ALREADY_VERIFIED');
            deny('RESEND_CONFIRMATION', 'INVITATION_ALREADY_VERIFIED');
        } else {
            deny('APPROVE', 'PERSONNEL_NOT_PENDING');
            deny('RESEND_CONFIRMATION', 'PERSONNEL_NOT_PENDING');
        }
    }

    if (user.isActive && user.deletedAt === null) {
        allow('RESET_PASSWORD');
    } else {
        deny('RESET_PASSWORD', 'PERSONNEL_INACTIVE');
    }

    if (!isSelf && user.deletedAt === null) {
        deny('RESTORE', 'PERSONNEL_NOT_DELETED');
    }

    // An admin cannot demote the last active admin. This is reflected in the
    // capability response as well as enforced again inside each transaction.
    if (targetIsActiveAdmin(user) && activeAdminCount <= 1) {
        deny('CHANGE_ROLE', 'LAST_ACTIVE_ADMIN_REQUIRED');
    }

    if (latestInvitation?.deliveryStatus === NotificationDeliveryStatus.COMPLAINED) {
        suppress('APPROVE');
        suppress('RESEND_CONFIRMATION');
        deny('APPROVE', 'INVITATION_COMPLAINT_RECONSENT_REQUIRED');
        deny('RESEND_CONFIRMATION', 'INVITATION_COMPLAINT_RECONSENT_REQUIRED');
    }


    if (latestInvitation?.deliveryStatus === NotificationDeliveryStatus.SUBMISSION_UNKNOWN) {
        suppress('RESEND_CONFIRMATION');
        deny('RESEND_CONFIRMATION', 'INVITATION_SUBMISSION_UNKNOWN');
        if (
            latestInvitation.status === NotificationOutboxStatus.QUARANTINED
            && user.status === UserStatus.PENDING
            && user.isActive
            && user.deletedAt === null
            && !user.emailVerified
            && !user.emailDeliveryComplaintAt
        ) {
            allow('RECONCILE_INVITATION');
        } else {
            deny('RECONCILE_INVITATION', 'INVITATION_RECONCILIATION_UNAVAILABLE');
        }
    } else {
        deny('RECONCILE_INVITATION', 'INVITATION_RECONCILIATION_UNAVAILABLE');
    }

    return {
        allowedActions: [...new Set(allowedActions)],
        assignableRoles: [...TENANT_ASSIGNABLE_ROLES],
        denialReasons,
    };
}

function toTenantAccessUser(
    actor: TenantAccessActor,
    user: any,
    activeAdminCount: number,
): TenantAccessUser {
    // The list query excludes SUPER_ADMIN. Keep this defensive guard in the
    // mapper so a future caller cannot accidentally serialize one.
    if (user.role === UserRole.SUPER_ADMIN) {
        throw new ForbiddenError(
            'SUPER_ADMIN cannot be exposed through tenant access',
            'TENANT_SUPER_ADMIN_FORBIDDEN',
        );
    }
    const capabilities = buildCapabilities(actor, user, activeAdminCount);
    return {
        id: user.id,
        name: user.name,
        email: user.email,
        accessRole: user.role as TenantAssignableRole,
        operationalRank: user.rank ? { id: user.rank.id, name: user.rank.name } : null,
        status: user.status,
        isActive: user.isActive,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        lastActiveAt: toLastActiveAt(user),
        version: user.updatedAt instanceof Date ? user.updatedAt.toISOString() : String(user.updatedAt),
        invitation: getInvitationSummary(
            user,
            Array.isArray(user.notificationOutbox) ? user.notificationOutbox[0] ?? null : null,
        ),
        ...capabilities,
    };
}

async function activeAdminCount(db: any): Promise<number> {
    return db.user.count({
        where: {
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            isActive: true,
            deletedAt: null,
        },
    });
}

export async function listTenantAccess(
    db: TenantAccessDb,
    actor: TenantAccessActor,
): Promise<TenantAccessUser[]> {
    assertExactTenantAdmin(actor);
    const [users, count] = await Promise.all([
        db.user.findMany({
            where: { role: { not: UserRole.SUPER_ADMIN }, _includeDeleted: true },
            select: USER_ACCESS_SELECT,
            orderBy: { name: 'asc' },
        }),
        activeAdminCount(db),
    ]);
    return users.map((user: any) => toTenantAccessUser(actor, user, count));
}

export async function getTenantAccessUser(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    const [user, count] = await Promise.all([
        db.user.findFirst({
            where: {
                id: targetId,
                role: { not: UserRole.SUPER_ADMIN },
                _includeDeleted: true,
            },
            select: USER_ACCESS_SELECT,
        }),
        activeAdminCount(db),
    ]);
    if (!user) throw new NotFoundError('Tenant access target not found', 'TENANT_ACCESS_TARGET_NOT_FOUND');
    return toTenantAccessUser(actor, user, count);
}

function assertExpectedVersion(expectedVersion: unknown, current: { updatedAt: Date }): void {
    if (typeof expectedVersion !== 'string' || expectedVersion.trim().length === 0) {
        throw new BadRequestError('expectedVersion is required', 'EXPECTED_VERSION_REQUIRED');
    }
    const currentVersion = current.updatedAt.toISOString();
    if (expectedVersion !== currentVersion) {
        throw new ConflictError(
            'Tenant access state changed; reload and retry',
            'STALE_VERSION',
        );
    }
}

function assertTargetIsManageable(target: any): void {
    if (target.role === UserRole.SUPER_ADMIN) {
        throw new ForbiddenError(
            'SUPER_ADMIN cannot be managed through tenant access',
            'TENANT_SUPER_ADMIN_FORBIDDEN',
        );
    }
}

async function lockTarget(
    tx: any,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
): Promise<{ actor: PersonnelActor; target: any }> {
    const context = await lockAndReloadPersonnelMutationContext(
        tx,
        toPersonnelActor(actor),
        [targetId],
    );
    assertExactTenantAdmin(context.actor);
    const target = context.targets[0];
    if (!target) {
        throw new NotFoundError('Tenant access target not found', 'TENANT_ACCESS_TARGET_NOT_FOUND');
    }
    assertTargetIsManageable(target);
    assertExpectedVersion(expectedVersion, target);
    return { actor: context.actor, target };
}

/**
 * A tenant-scoped preflight turns foreign/missing IDs into a metadata-safe
 * 404 while the locked transaction below remains the authority for writes.
 * SUPER_ADMIN is deliberately distinguishable only as a forbidden target.
 */
async function assertTargetExistsForTenant(db: TenantAccessDb, targetId: string): Promise<void> {
    const target = await db.user.findFirst({
        where: { id: targetId, _includeDeleted: true },
        select: { id: true, role: true },
    });
    if (!target) {
        throw new NotFoundError('Tenant access target not found', 'TENANT_ACCESS_TARGET_NOT_FOUND');
    }
    if (target.role === UserRole.SUPER_ADMIN) {
        throw new ForbiddenError(
            'SUPER_ADMIN cannot be managed through tenant access',
            'TENANT_SUPER_ADMIN_FORBIDDEN',
        );
    }
}

function assertOperationalTarget(target: any): void {
    if (target.deletedAt !== null) {
        throw new ConflictError(
            'Restore the personnel account before changing its operational access',
            'PERSONNEL_DELETED',
        );
    }
}

async function updateUserCas(
    tx: any,
    target: any,
    data: Record<string, unknown>,
): Promise<Date> {
    const updatedAt = nextAuthorizationUpdatedAt(target.updatedAt);
    const result = await tx.user.updateMany({
        where: {
            id: target.id,
            updatedAt: target.updatedAt,
            deletedAt: target.deletedAt,
        },
        data: { ...data, updatedAt },
    });
    if (result.count !== 1) {
        throw new ConflictError(
            'Tenant access state changed; reload and retry',
            'STALE_VERSION',
        );
    }
    return updatedAt;
}

function normalizeIds(value: unknown, field: string, max: number): string[] {
    if (!Array.isArray(value) || value.length > max || value.some((id) => typeof id !== 'string' || id.length === 0)) {
        throw new BadRequestError(`${field} must be an array of identifiers`, 'INVALID_ASSIGNMENTS');
    }
    if (new Set(value).size !== value.length) {
        throw new BadRequestError(`${field} cannot contain duplicate identifiers`, 'DUPLICATE_ASSIGNMENT');
    }
    return [...value];
}

function ensureNotSelf(actor: TenantAccessActor, target: any, code = 'SELF_ACCOUNT_CHANGE_FORBIDDEN'): void {
    if (actor.id === target.id) {
        throw new ForbiddenError('You cannot change your own tenant access', code);
    }
}

export async function changeTenantAccessRole(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
    accessRole: unknown,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    const requestedRole = resolveTenantAccessRole(accessRole);
    await assertTargetExistsForTenant(db, targetId);
    await db.$transaction(async (tx: any) => {
        // Company row before the user row, the same lock order as changeTenantAccessState.
        const seatQuota = isOperationRole(requestedRole)
            ? await lockAndCheckTenantQuota(tx, actor.companyId, 'user')
            : null;
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        ensureNotSelf(actor, target);
        assertOperationalTarget(target);
        if (target.role === requestedRole) return;
        // Only a free role (viewer, requester) becoming an operation role takes a new seat.
        if (seatQuota && !seatQuota.allowed && target.isActive && !isOperationRole(target.role)) {
            throw new ForbiddenError(
                `User limit reached (${seatQuota.max}). Please upgrade your plan.`,
                'USER_LIMIT_REACHED',
            );
        }

        await ensureActiveAdminRemains(tx, currentActor.companyId, [target.id], {
            role: requestedRole,
        });
        await updateUserCas(tx, target, { role: requestedRole });
        await revokePersonnelSessions(tx, [target.id]);
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant access role changed',
            { previousRole: target.role, accessRole: requestedRole },
        );
    });
    invalidateUserCache(targetId);
    disconnectPersonnelSockets(actor.companyId, [targetId], 'authorization-changed');
    return getTenantAccessUser(db, actor, targetId);
}

function resolveStateChange(input: TenantAccessStateInput): Record<string, unknown> {
    const changes: Record<string, unknown> = {};
    const keys = Object.keys(input as unknown as Record<string, unknown>);
    if (keys.length !== 1 || keys[0] !== 'action') {
        throw new BadRequestError(
            'Tenant access state changes accept exactly one named action',
            'INVALID_ACCESS_STATE_PAYLOAD',
        );
    }
    switch (input.action) {
            case 'ACTIVATE':
                changes.isActive = true;
                break;
            case 'DEACTIVATE':
                changes.isActive = false;
                changes.deletedAt = new Date();
                break;
            case 'APPROVE':
                // Approval starts the existing verified-email + user-chosen
                // password flow. The account stays PENDING until the invitee
                // verifies email and completes /auth/set-password.
                changes.status = UserStatus.PENDING;
                changes.isActive = true;
                changes.deletedAt = null;
                break;
            case 'RESTORE':
                changes.isActive = true;
                changes.deletedAt = null;
                break;
        default:
            throw new BadRequestError('Invalid tenant access state action', 'INVALID_ACCESS_ACTION');
    }
    return changes;
}

export async function changeTenantAccessState(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
    input: TenantAccessStateInput,
): Promise<TenantAccessStateResult> {
    assertExactTenantAdmin(actor);
    await assertTargetExistsForTenant(db, targetId);
    let invitationQueued = false;
    await db.$transaction(async (tx: any) => {
        const mayActivate = input.action === 'ACTIVATE'
            || input.action === 'APPROVE'
            || input.action === 'RESTORE';
        const activationQuota = mayActivate
            ? await lockAndCheckTenantQuota(tx, actor.companyId, 'user')
            : null;
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        ensureNotSelf(actor, target);
        const changes = resolveStateChange(input);

        if (input.action === 'RESTORE' && target.deletedAt === null) {
            throw new ConflictError('Personnel account is not deleted', 'INVALID_ACCESS_STATE');
        }
        if (input.action === 'DEACTIVATE' && target.deletedAt !== null) {
            throw new ConflictError('Personnel account is already deleted', 'INVALID_ACCESS_STATE');
        }
        if (input.action === 'ACTIVATE' && target.deletedAt !== null) {
            throw new ConflictError('Restore the personnel account before activating it', 'INVALID_ACCESS_STATE');
        }
        if (input.action === 'APPROVE' && target.status !== UserStatus.PENDING) {
            throw new ConflictError(
                'Only pending personnel can start activation',
                'INVALID_PERSONNEL_STATUS',
            );
        }
        if (input.action === 'APPROVE' && target.emailVerified) {
            throw new ConflictError(
                'A verified pending account cannot be invited again',
                'INVITATION_TARGET_INELIGIBLE',
            );
        }
        const takesSeat = changes.isActive === true
            && (target.isActive === false || target.deletedAt !== null)
            && isOperationRole(target.role);
        if (takesSeat && activationQuota && !activationQuota.allowed) {
            throw new ForbiddenError(
                `User limit reached (${activationQuota.max}). Please upgrade your plan.`,
                'USER_LIMIT_REACHED',
            );
        }

        await ensureActiveAdminRemains(tx, currentActor.companyId, [target.id], changes as any);
        const updateData = { ...changes };
        const identityLifecycle = updateData.isActive === false
            ? await tx.user.findFirst({
                where: { id: target.id, _includeDeleted: true },
                select: {
                    passwordResetToken: true,
                    pendingEmailChangeIntentId: true,
                },
            })
            : null;
        if (input.action === 'APPROVE') {
            updateData.emailVerified = false;
            updateData.passwordResetToken = null;
            updateData.passwordResetExpires = null;
        }
        if (updateData.isActive === false) {
            updateData.passwordResetToken = null;
            updateData.passwordResetExpires = null;
            updateData.pendingEmail = null;
            updateData.pendingEmailChangeToken = null;
            updateData.pendingEmailChangeExpires = null;
            updateData.pendingEmailChangeIntentId = null;
            updateData.emailVerificationToken = null;
            updateData.emailVerificationExpires = null;
            updateData.emailVerificationInvitationId = null;
            updateData.emailVerificationResendAvailableAt = null;
        }
        if (updateData.isActive === false && identityLifecycle?.passwordResetToken) {
            await expireSecurityEventIntentsInTransaction(tx, {
                companyId: currentActor.companyId,
                recipientId: target.id,
                eventTypes: [SECURITY_PASSWORD_RESET],
                reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
            });
        }
        if (updateData.isActive === false && identityLifecycle?.pendingEmailChangeIntentId) {
            await expireSecurityEventIntentsInTransaction(tx, {
                companyId: currentActor.companyId,
                recipientId: target.id,
                eventTypes: [SECURITY_EMAIL_CHANGE_NEW, SECURITY_EMAIL_CHANGE_OLD],
                intentId: identityLifecycle.pendingEmailChangeIntentId,
                reason: 'IDENTITY_LIFECYCLE_INVALIDATED',
            });
        }
        const shouldQueueInvitation = input.action === 'APPROVE'
            || (input.action === 'RESTORE' && target.status === UserStatus.PENDING && !target.emailVerified);
        if (shouldQueueInvitation) {
            await queueInvitationIntent(tx, {
                companyId: currentActor.companyId,
                user: target,
                mutation: updateData,
                enforceCooldown: true,
                reason: input.action === 'APPROVE' ? 'APPROVE' : 'RESTORE',
            });
            invitationQueued = true;
        } else {
            await updateUserCas(tx, target, updateData);
        }
        if (updateData.isActive === false && target.emailVerificationInvitationId) {
            const invalidatedAt = new Date();
            await tx.notificationOutbox.updateMany({
                where: {
                    companyId: currentActor.companyId,
                    recipientId: target.id,
                    eventType: TENANT_ACCESS_INVITATION_EVENT,
                    invitationId: target.emailVerificationInvitationId,
                    status: { in: ['PENDING', 'QUARANTINED'] },
                },
                data: {
                    status: 'DEAD_LETTER',
                    deliveryStatus: 'EXPIRED',
                    deliveryStatusAt: invalidatedAt,
                    processedAt: invalidatedAt,
                    lastError: 'INVITATION_LIFECYCLE_INVALIDATED',
                },
            });
            await tx.notificationOutbox.updateMany({
                where: {
                    companyId: currentActor.companyId,
                    recipientId: target.id,
                    eventType: TENANT_ACCESS_INVITATION_EVENT,
                    invitationId: target.emailVerificationInvitationId,
                    status: 'PROCESSING',
                    deliveryStatus: { notIn: ['CONFIRMED', 'EXPIRED'] },
                },
                data: {
                    deliveryStatus: 'EXPIRED',
                    deliveryStatusAt: invalidatedAt,
                    lastError: 'INVITATION_LIFECYCLE_INVALIDATED',
                },
            });
        }
        await revokePersonnelSessions(tx, [target.id]);
        if (input.action === 'DEACTIVATE') {
            await queueAccountDeactivatedSecurityEvent(tx, {
                companyId: currentActor.companyId,
                recipientId: target.id,
                recipientEmailSnapshot: target.email,
            });
        }
        const action = input.action === 'DEACTIVATE' ? LogAction.DELETE
            : input.action === 'APPROVE' ? LogAction.APPROVE
                : LogAction.UPDATE;
        await writePersonnelAudit(
            tx,
            currentActor,
            action,
            target.id,
            'Tenant access state changed',
            { action: input.action, before: { status: target.status, isActive: target.isActive, deletedAt: target.deletedAt }, after: changes },
        );
    });
    invalidateUserCache(targetId);
    disconnectPersonnelSockets(actor.companyId, [targetId], 'authorization-changed');
    return { data: await getTenantAccessUser(db, actor, targetId), invitationQueued };
}

export async function changeTenantAccessFacilities(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
    facilityIdsInput: unknown,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    const facilityIds = normalizeIds(facilityIdsInput, 'facilityIds', 100);
    await assertTargetExistsForTenant(db, targetId);
    await db.$transaction(async (tx: any) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        const partIds = (target.partAssignments ?? []).map((assignment: { partId: string }) => assignment.partId);
        assertOperationalTarget(target);
        await validatePersonnelAssignments(tx, currentActor, {
            facilityIds,
            partIds,
            effectiveFacilityIds: facilityIds,
        });
        await updateUserCas(tx, target, {});
        await tx.facilityAssignment.deleteMany({ where: { userId: target.id } });
        if (facilityIds.length > 0) {
            await tx.facilityAssignment.createMany({
                data: facilityIds.map((facilityId) => ({
                    userId: target.id,
                    facilityId,
                    companyId: currentActor.companyId,
                })),
            });
        }
        await revokePersonnelSessions(tx, [target.id]);
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant access facility scope changed',
            { facilityIds },
        );
    });
    invalidateUserCache(targetId);
    disconnectPersonnelSockets(actor.companyId, [targetId], 'authorization-changed');
    return getTenantAccessUser(db, actor, targetId);
}

export async function changeTenantOperationalRank(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
    operationalRankId: string | null,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    if (operationalRankId !== null && typeof operationalRankId !== 'string') {
        throw new BadRequestError('operationalRankId must be a string or null', 'INVALID_OPERATIONAL_RANK');
    }
    await assertTargetExistsForTenant(db, targetId);
    await db.$transaction(async (tx: any) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        assertOperationalTarget(target);
        if (operationalRankId) {
            const rank = await tx.rank.findFirst({ where: { id: operationalRankId } });
            if (!rank) {
                throw new BadRequestError('Invalid operational rank', 'INVALID_OPERATIONAL_RANK');
            }
        }
        await updateUserCas(tx, target, { rankId: operationalRankId });
        await revokePersonnelSessions(tx, [target.id]);
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Operational rank changed',
            { rankId: operationalRankId },
        );
    });
    invalidateUserCache(targetId);
    disconnectPersonnelSockets(actor.companyId, [targetId], 'authorization-changed');
    return getTenantAccessUser(db, actor, targetId);
}

export async function resetTenantAccessPassword(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    await assertTargetExistsForTenant(db, targetId);
    await db.$transaction(async (tx: any) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        if (target.deletedAt !== null || !target.isActive) {
            throw new ConflictError('Cannot reset an inactive personnel account', 'PERSONNEL_INACTIVE');
        }
        if (target.emailDeliveryComplaintAt) throw new SecurityEmailSuppressedError();
        const complained = await tx.notificationOutbox.findFirst({
            where: {
                companyId: currentActor.companyId,
                recipientId: target.id,
                eventType: SECURITY_PASSWORD_RESET,
                deliveryStatus: NotificationDeliveryStatus.COMPLAINED,
            },
            select: { id: true },
        });
        if (complained) throw new SecurityEmailSuppressedError();

        const now = new Date();
        const reset = prepareSecurityAction({
            purpose: 'password-reset',
            companyId: currentActor.companyId,
            userId: target.id,
            subjectId: target.id,
            now,
        });
        await updateUserCas(tx, target, {
            passwordResetToken: reset.tokenDigest,
            passwordResetExpires: reset.expiresAt,
        });
        await revokePersonnelSessions(tx, [target.id]);
        await tx.notificationOutbox.updateMany({
            where: {
                companyId: currentActor.companyId,
                recipientId: target.id,
                eventType: SECURITY_PASSWORD_RESET,
                status: { in: [NotificationOutboxStatus.PENDING, NotificationOutboxStatus.QUARANTINED] },
            },
            data: {
                status: NotificationOutboxStatus.DEAD_LETTER,
                deliveryStatus: NotificationDeliveryStatus.EXPIRED,
                deliveryStatusAt: now,
                processedAt: now,
                lastError: 'SECURITY_ACTION_SUPERSEDED',
            },
        });
        await queuePasswordResetSecurityEvent(tx, {
            companyId: currentActor.companyId,
            recipientId: target.id,
            intentId: reset.intentId,
            expiresAt: reset.expiresAt,
            now,
        });
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant password reset initiated',
            { flow: 'durable-one-time-reset-link', expiresAt: reset.expiresAt },
        );
    });
    invalidateUserCache(targetId);
    disconnectPersonnelSockets(actor.companyId, [targetId], 'password-reset-required');
    return getTenantAccessUser(db, actor, targetId);
}

function normalizeInvitationReconciliationInput(input: InvitationReconciliationInput): {
    outboxId: string;
    expectedVersion: string;
    expectedOutboxVersion: string;
    decision: NotificationReconciliationDecision;
    reasonCode: string;
} {
    if (typeof input.outboxId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.outboxId)) {
        throw new BadRequestError('outboxId is invalid', 'INVALID_INVITATION_RECONCILIATION');
    }
    if (typeof input.expectedVersion !== 'string' || input.expectedVersion.trim().length === 0) {
        throw new BadRequestError('expectedVersion is required', 'EXPECTED_VERSION_REQUIRED');
    }
    if (typeof input.expectedOutboxVersion !== 'string') {
        throw new BadRequestError('expectedOutboxVersion is required', 'EXPECTED_OUTBOX_VERSION_REQUIRED');
    }
    const expectedOutboxVersion = new Date(input.expectedOutboxVersion);
    if (
        !Number.isFinite(expectedOutboxVersion.getTime())
        || expectedOutboxVersion.toISOString() !== input.expectedOutboxVersion
    ) {
        throw new BadRequestError('expectedOutboxVersion is invalid', 'EXPECTED_OUTBOX_VERSION_REQUIRED');
    }
    if (
        input.decision !== NotificationReconciliationDecision.RETRY_APPROVED
        && input.decision !== NotificationReconciliationDecision.CANCELLED
    ) {
        throw new BadRequestError('decision is invalid', 'INVALID_INVITATION_RECONCILIATION');
    }
    if (!isEmailReconciliationReasonCodeAllowed(input.decision, input.reasonCode)) {
        throw new BadRequestError(
            'reasonCode is invalid for this reconciliation decision',
            'INVITATION_RECONCILIATION_REASON_CODE_INVALID',
        );
    }
    return {
        outboxId: input.outboxId,
        expectedVersion: input.expectedVersion,
        expectedOutboxVersion: input.expectedOutboxVersion,
        decision: input.decision,
        reasonCode: input.reasonCode,
    };
}

export async function reconcileTenantAccessInvitation(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    input: InvitationReconciliationInput,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    const normalized = normalizeInvitationReconciliationInput(input);
    await assertTargetExistsForTenant(db, targetId);
    const candidate = await db.notificationOutbox.findFirst({
        where: {
            id: normalized.outboxId,
            companyId: actor.companyId,
            recipientId: targetId,
            eventType: TENANT_ACCESS_INVITATION_EVENT,
            channel: NotificationOutboxChannel.EMAIL,
        },
        select: { id: true },
    });
    if (!candidate) {
        throw new NotFoundError('Invitation reconciliation target not found', 'INVITATION_RECONCILIATION_NOT_FOUND');
    }

    await db.$transaction(async (tx: any) => {
        const { actor: currentActor, target } = await lockTarget(
            tx,
            actor,
            targetId,
            normalized.expectedVersion,
        );
        const lockedRows = typeof tx.$queryRaw === 'function'
            ? await tx.$queryRaw(Prisma.sql`
                SELECT "id", "companyId", "recipientId", "status", "deliveryStatus",
                       "invitationId", "invitationExpiresAt", "updatedAt"
                  FROM "notification_outbox"
                 WHERE "id" = ${normalized.outboxId}
                   AND "companyId" = ${currentActor.companyId}
                   AND "recipientId" = ${target.id}
                   AND "eventType" = ${TENANT_ACCESS_INVITATION_EVENT}
                   AND "channel" = 'EMAIL'
                 FOR UPDATE
              `) as any[]
            : [];
        const outbox = lockedRows[0] ?? await tx.notificationOutbox.findFirst({
            where: {
                id: normalized.outboxId,
                companyId: currentActor.companyId,
                recipientId: target.id,
                eventType: TENANT_ACCESS_INVITATION_EVENT,
                channel: NotificationOutboxChannel.EMAIL,
            },
            select: {
                id: true,
                companyId: true,
                recipientId: true,
                status: true,
                deliveryStatus: true,
                invitationId: true,
                invitationExpiresAt: true,
                updatedAt: true,
            },
        });
        if (!outbox) {
            throw new NotFoundError('Invitation reconciliation target not found', 'INVITATION_RECONCILIATION_NOT_FOUND');
        }
        if (outbox.updatedAt.toISOString() !== normalized.expectedOutboxVersion) {
            throw new ConflictError(
                'Invitation delivery state changed; reload and retry',
                'INVITATION_RECONCILIATION_STALE',
            );
        }
        const now = new Date();
        const eligibleRecipient = target.deletedAt === null
            && target.isActive
            && target.status === UserStatus.PENDING
            && !target.emailVerified
            && !target.emailDeliveryComplaintAt
            && target.emailVerificationInvitationId === outbox.invitationId
            && target.emailVerificationExpires instanceof Date
            && target.emailVerificationExpires > now
            && outbox.invitationExpiresAt instanceof Date
            && outbox.invitationExpiresAt > now;
        if (
            !eligibleRecipient
            || outbox.status !== NotificationOutboxStatus.QUARANTINED
            || outbox.deliveryStatus !== NotificationDeliveryStatus.SUBMISSION_UNKNOWN
        ) {
            throw new ConflictError(
                'Invitation is not eligible for reconciliation',
                'INVITATION_RECONCILIATION_INELIGIBLE',
            );
        }

        const retryApproved = normalized.decision === NotificationReconciliationDecision.RETRY_APPROVED;
        const updated = await tx.notificationOutbox.updateMany({
            where: {
                id: outbox.id,
                companyId: currentActor.companyId,
                recipientId: target.id,
                status: NotificationOutboxStatus.QUARANTINED,
                deliveryStatus: NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
                updatedAt: outbox.updatedAt,
            },
            data: {
                status: retryApproved
                    ? NotificationOutboxStatus.PENDING
                    : NotificationOutboxStatus.DEAD_LETTER,
                deliveryStatus: retryApproved
                    ? NotificationDeliveryStatus.QUEUED
                    : NotificationDeliveryStatus.SUBMISSION_UNKNOWN,
                deliveryStatusAt: now,
                availableAt: retryApproved ? now : outbox.invitationExpiresAt,
                processedAt: retryApproved ? null : now,
                lockExpiresAt: null,
                lockToken: null,
                lastError: retryApproved ? null : 'EMAIL_SUBMISSION_CANCELLED',
                submissionAttemptId: null,
                submissionStartedAt: null,
                submissionDeadlineAt: null,
                transportMessageId: null,
                quarantinedAt: null,
                quarantineReason: null,
                submittedAt: null,
                acceptedRecipientCount: null,
                rejectedRecipientCount: null,
                providerMessageId: null,
                providerNextRetryAt: null,
                reconciledAt: now,
                reconciledById: currentActor.id,
                reconciliationDecision: normalized.decision,
                reconciliationReasonCode: normalized.reasonCode,
            },
        });
        if (updated.count !== 1) {
            throw new ConflictError(
                'Invitation delivery state changed; reload and retry',
                'INVITATION_RECONCILIATION_STALE',
            );
        }
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Invitation submission ambiguity reconciled',
            {
                decision: normalized.decision,
                outboxId: outbox.id,
                reasonCode: normalized.reasonCode,
            },
        );
    });
    return getTenantAccessUser(db, actor, targetId);
}

export async function resendTenantAccessConfirmation(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    expectedVersion: unknown,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    await assertTargetExistsForTenant(db, targetId);
    await db.$transaction(async (tx: any) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        if (target.deletedAt !== null || target.status !== UserStatus.PENDING) {
            throw new ConflictError(
                'Confirmation can only be resent for pending personnel',
                'INVALID_PERSONNEL_STATUS',
            );
        }
        if (!target.isActive || target.emailVerified) {
            throw new ConflictError(
                'Confirmation can only be resent to an active unverified pending account',
                'INVITATION_TARGET_INELIGIBLE',
            );
        }
        const invitation = await queueInvitationIntent(tx, {
            companyId: currentActor.companyId,
            user: target,
            mutation: {},
            enforceCooldown: true,
            reason: 'RESEND',
        });
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant confirmation invitation queued',
            { expiresAt: invitation.expiresAt },
        );
    });
    invalidateUserCache(targetId);
    disconnectPersonnelSockets(actor.companyId, [targetId], 'verification-restarted');
    return getTenantAccessUser(db, actor, targetId);
}

export async function createTenantAccess(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    input: TenantAccessCreateInput,
): Promise<TenantAccessUser> {
    try {
        return await createTenantAccessOnce(db, actor, input);
    } catch (error) {
        if (!isUsernameUniqueViolation(error)) throw error;
    }
    // A concurrent invite took the username between the lookup and the insert. The failed
    // insert aborted that transaction, so run the whole create once more with a fresh username.
    try {
        return await createTenantAccessOnce(db, actor, input);
    } catch (error) {
        if (!isUsernameUniqueViolation(error)) throw error;
        throw new ConflictError(
            'Another account was created with the same username at the same time. Try again.',
            'TENANT_ACCESS_USERNAME_CONFLICT',
        );
    }
}

function isUsernameUniqueViolation(error: unknown): boolean {
    const candidate = error as { code?: unknown; meta?: { target?: unknown } } | null;
    if (candidate?.code !== 'P2002') return false;
    const target = candidate.meta?.target;
    return (Array.isArray(target) ? target : [target]).some((field) => String(field ?? '').includes('username'));
}

async function createTenantAccessOnce(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    input: TenantAccessCreateInput,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    if (typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 100) {
        throw new BadRequestError('name must be between 2 and 100 characters', 'VALIDATION_ERROR');
    }
    const email = canonicalizeEmail(input.email);
    if (!email) {
        throw new BadRequestError('A valid email is required', 'VALIDATION_ERROR');
    }
    const deliverability = await checkEmailDeliverability(email);
    if (!deliverability.ok) {
        throw new BadRequestError(
            'This email address cannot receive mail. Check it and try again.',
            'EMAIL_UNDELIVERABLE',
            { reason: deliverability.reason },
        );
    }
    const accessRole = resolveTenantAccessRole(input.accessRole);
    const facilityIds = input.facilityIds === undefined ? [] : normalizeIds(input.facilityIds, 'facilityIds', 100);
    const partIds = input.partIds === undefined ? [] : normalizeIds(input.partIds, 'partIds', 500);
    if (input.operationalRankId !== undefined && input.operationalRankId !== null && typeof input.operationalRankId !== 'string') {
        throw new BadRequestError('operationalRankId must be a string or null', 'INVALID_OPERATIONAL_RANK');
    }
    // Manager/technician permissions come only from the rank; without one they cannot act.
    if ((accessRole === UserRole.MANAGER || accessRole === UserRole.TECHNICIAN) && !input.operationalRankId) {
        throw new BadRequestError(
            'Managers and technicians need a personnel duty (rank)',
            'OPERATIONAL_RANK_REQUIRED',
        );
    }
    const existing = await db.user.findFirst({
        where: { email, _includeDeleted: true },
        select: { id: true },
    });
    if (existing) {
        throw new ConflictError('A tenant user with this email already exists', 'EMAIL_ALREADY_IN_USE');
    }

    // Base client: soft-deleted users still hold their username in the (username, companyId)
    // unique index, and the tenant client hides them. The compound selector carries companyId.
    const username = await generateUsername(input.name.trim(), actor.companyId, basePrisma);
    let targetId = '';

    await db.$transaction(async (tx: any) => {
        // The lock also serializes creates; only operation roles use a seat.
        const quota = await lockAndCheckTenantQuota(tx, actor.companyId, 'user');
        if (isOperationRole(accessRole) && !quota.allowed) {
            throw new ForbiddenError(
                `User limit reached (${quota.max}). Please upgrade your plan.`,
                'USER_LIMIT_REACHED',
            );
        }
        const lockedContext = await lockAndReloadPersonnelMutationContext(
            tx,
            toPersonnelActor(actor),
            [],
        );
        const currentActor = lockedContext.actor;
        assertExactTenantAdmin(currentActor);

        if (input.operationalRankId) {
            const rank = await tx.rank.findFirst({ where: { id: input.operationalRankId } });
            if (!rank) throw new BadRequestError('Invalid operational rank', 'INVALID_OPERATIONAL_RANK');
        }
        const personnelActor = currentActor;
        await validatePersonnelAssignments(tx, personnelActor, {
            facilityIds,
            partIds,
            effectiveFacilityIds: facilityIds,
        });

        const created = await tx.user.create({
            data: {
                name: input.name.trim(),
                email,
                username,
                passwordHash: '',
                role: accessRole,
                status: UserStatus.PENDING,
                isActive: true,
                emailVerified: false,
                rankId: input.operationalRankId ?? null,
                invitedById: currentActor.id,
                companyId: currentActor.companyId,
            },
        });
        targetId = created.id;
        await queueInvitationIntent(tx, {
            companyId: currentActor.companyId,
            user: created,
            mutation: {},
            enforceCooldown: false,
            reason: 'CREATE',
        });
        if (facilityIds.length > 0) {
            await tx.facilityAssignment.createMany({
                data: facilityIds.map((facilityId) => ({
                    userId: created.id,
                    facilityId,
                    companyId: currentActor.companyId,
                })),
            });
        }
        if (partIds.length > 0) {
            await tx.partAssignment.createMany({
                data: partIds.map((partId) => ({
                    userId: created.id,
                    partId,
                    companyId: currentActor.companyId,
                })),
            });
        }
        await writePersonnelAudit(
            tx,
            personnelActor,
            LogAction.CREATE,
            created.id,
            'Tenant access account created',
            { accessRole, operationalRankId: input.operationalRankId ?? null, facilityIds, partIds },
        );
    });

    return getTenantAccessUser(db, actor, targetId);
}

export function tenantAccessDbForRequest(companyId: string): TenantAccessDb {
    return getTenantPrisma(companyId) as unknown as TenantAccessDb;
}
