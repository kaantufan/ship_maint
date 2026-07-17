import crypto from 'crypto';
import { LogAction, UserRole, UserStatus } from '@prisma/client';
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
import {
    ensureActiveAdminRemains,
    lockAndReloadPersonnelMutationContext,
    PersonnelActor,
    revokePersonnelSessions,
    validatePersonnelAssignments,
    writePersonnelAudit,
} from './personnelAuthorizationService';
import {
    buildUserAuthorizationVersion,
    nextAuthorizationUpdatedAt,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { invalidateUserCacheAcrossInstances } from '../middleware/auth';
import { disconnectPersonnelSocketsAcrossInstances } from '../socket/socketServer';
import { generateUsername } from '../utils/usernameGenerator';
import { sendPasswordResetEmail, sendVerificationEmail } from './emailService';
import logger from '../config/logger';
import { lockAndCheckTenantQuota } from './tenantQuotaService';
import {
    prepareUserAuthorizationBarrierStrict,
    setUserAuthorizationVersionFromBarrierStrict,
} from './cacheInvalidator';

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
}

export interface TenantAccessActor {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
    requestId?: string;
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
    action?: 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE';
    isActive?: boolean;
    status?: UserStatus;
}

export interface TenantAccessDb {
    user: any;
    rank: any;
    facility: any;
    facilityAssignment: any;
    partAssignment: any;
    refreshToken: any;
    deviceSession: any;
    activityLog: any;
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

type TenantAccessExternalEffect = 'authorization-propagation' | 'authorization-fanout' | 'verification-email' | 'password-reset-email';

async function recordExternalEffectOutcome(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    effect: TenantAccessExternalEffect,
    outcome: 'accepted' | 'failed',
): Promise<void> {
    await db.$transaction(async (tx: any) => {
        await writePersonnelAudit(
            tx,
            toPersonnelActor(actor),
            LogAction.UPDATE,
            targetId,
            'Tenant access external effect outcome',
            { effect, outcome, requestId: actor.requestId },
        );
    });
}

async function propagateAuthorizationChange(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    reason: string,
): Promise<void> {
    try {
        await Promise.all([
            invalidateUserCacheAcrossInstances(targetId),
            disconnectPersonnelSocketsAcrossInstances(actor.companyId, [targetId], reason),
        ]);
    } catch {
        await recordExternalEffectOutcome(db, actor, targetId, 'authorization-fanout', 'failed');
        return;
    }
    await recordExternalEffectOutcome(db, actor, targetId, 'authorization-fanout', 'accepted');
}

async function deliverTenantAccessEmail(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    effect: 'verification-email' | 'password-reset-email',
    delivery: () => Promise<boolean>,
): Promise<void> {
    let delivered: boolean;
    try {
        delivered = await delivery();
    } catch {
        delivered = false;
    }
    await recordExternalEffectOutcome(db, actor, targetId, effect, delivered ? 'accepted' : 'failed');
    if (!delivered) {
        logger.error('Tenant access email delivery failed', { userId: targetId, effect });
        throw new HttpError(
            503,
            'TENANT_ACCESS_EMAIL_DELIVERY_FAILED',
            'The access change committed but the required email was not accepted for delivery',
        );
    }
}

interface AuthorizationBarrierHandle {
    nonce: string;
    previousVersion: string;
}

async function readAuthorizationVersion(tx: any, targetId: string): Promise<string> {
    const state = await tx.user.findFirst({
        where: { id: targetId, _includeDeleted: true },
        select: USER_AUTHORIZATION_STATE_SELECT,
    });
    if (!state) throw new Error('Authorization state no longer exists');
    return buildUserAuthorizationVersion(state);
}

async function runAuthorizationMutation(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    targetId: string,
    mutation: (
        tx: any,
        beginBarrier: () => Promise<void>,
    ) => Promise<boolean>,
): Promise<boolean> {
    const barrier: { current: AuthorizationBarrierHandle | null } = { current: null };
    let nextVersion = '';
    let changed: boolean;
    try {
        changed = await db.$transaction(async (tx: any) => {
            const beginBarrier = async () => {
                if (barrier.current) throw new Error('Authorization barrier already prepared');
                const previousVersion = await readAuthorizationVersion(tx, targetId);
                const nonce = crypto.randomBytes(16).toString('hex');
                await prepareUserAuthorizationBarrierStrict(actor.companyId, targetId, nonce);
                barrier.current = { nonce, previousVersion };
            };
            const applied = await mutation(tx, beginBarrier);
            if (applied) {
                if (!barrier.current) throw new Error('Authorization mutation omitted its barrier');
                nextVersion = await readAuthorizationVersion(tx, targetId);
            }
            return applied;
        });
    } catch (error) {
        if (barrier.current) {
            try {
                await setUserAuthorizationVersionFromBarrierStrict(
                    actor.companyId,
                    targetId,
                    barrier.current.nonce,
                    barrier.current.previousVersion,
                );
            } catch {
                throw new HttpError(
                    503,
                    'AUTHORIZATION_BARRIER_COMPENSATION_FAILED',
                    'The access change was rolled back but authorization remains blocked',
                );
            }
        }
        throw error;
    }

    if (!changed || !barrier.current) return false;
    try {
        await setUserAuthorizationVersionFromBarrierStrict(
            actor.companyId,
            targetId,
            barrier.current.nonce,
            nextVersion,
        );
    } catch {
        await recordExternalEffectOutcome(db, actor, targetId, 'authorization-propagation', 'failed');
        throw new HttpError(
            503,
            'AUTHORIZATION_BARRIER_FINALIZATION_FAILED',
            'The access change committed but authorization remains blocked',
        );
    }
    await recordExternalEffectOutcome(db, actor, targetId, 'authorization-propagation', 'accepted');
    return true;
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

        if (user.status === UserStatus.PENDING && user.deletedAt === null) {
            allow('APPROVE');
            allow('RESEND_CONFIRMATION');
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
    const changed = await runAuthorizationMutation(db, actor, targetId, async (tx, beginBarrier) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        ensureNotSelf(actor, target);
        assertOperationalTarget(target);
        if (target.role === requestedRole) return false;

        await ensureActiveAdminRemains(tx, currentActor.companyId, [target.id], {
            role: requestedRole,
        });
        await beginBarrier();
        await updateUserCas(tx, target, { role: requestedRole });
        await revokePersonnelSessions(tx, [target.id]);
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant access role changed',
            { previousRole: target.role, accessRole: requestedRole, requestId: actor.requestId },
        );
        return true;
    });
    if (changed) {
        await propagateAuthorizationChange(db, actor, targetId, 'authorization-changed');
    }
    return getTenantAccessUser(db, actor, targetId);
}

function resolveStateChange(target: any, input: TenantAccessStateInput): Record<string, unknown> {
    if (input.isActive !== undefined || input.status !== undefined) {
        throw new BadRequestError(
            'State changes must use one explicit action',
            'AMBIGUOUS_ACCESS_STATE',
        );
    }
    if (!input.action) {
        throw new BadRequestError('A state action is required', 'NO_ACCESS_CHANGES');
    }
    const changes: Record<string, unknown> = {};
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
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    await assertTargetExistsForTenant(db, targetId);
    const approvalToken = input.action === 'APPROVE'
        ? crypto.randomBytes(32).toString('hex')
        : null;
    const approvalExpires = approvalToken
        ? new Date(Date.now() + 24 * 60 * 60 * 1000)
        : null;
    let approvalEmail = '';
    let approvalName = '';
    await runAuthorizationMutation(db, actor, targetId, async (tx, beginBarrier) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        ensureNotSelf(actor, target);
        const changes = resolveStateChange(target, input);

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

        await ensureActiveAdminRemains(tx, currentActor.companyId, [target.id], changes as any);
        const updateData = { ...changes };
        if (input.action === 'APPROVE' && approvalToken && approvalExpires) {
            approvalEmail = target.email;
            approvalName = target.name;
            updateData.emailVerified = false;
            updateData.emailVerificationToken = approvalToken;
            updateData.emailVerificationExpires = approvalExpires;
            updateData.passwordResetToken = null;
            updateData.passwordResetExpires = null;
        }
        if (updateData.isActive === false) {
            updateData.passwordResetToken = null;
            updateData.passwordResetExpires = null;
            updateData.emailVerificationToken = null;
            updateData.emailVerificationExpires = null;
        }
        await beginBarrier();
        await updateUserCas(tx, target, updateData);
        await revokePersonnelSessions(tx, [target.id]);
        const action = input.action === 'DEACTIVATE' ? LogAction.DELETE
            : input.action === 'APPROVE' ? LogAction.APPROVE
                : LogAction.UPDATE;
        await writePersonnelAudit(
            tx,
            currentActor,
            action,
            target.id,
            'Tenant access state changed',
            { action: input.action, before: { status: target.status, isActive: target.isActive, deletedAt: target.deletedAt }, after: changes, requestId: actor.requestId },
        );
        return true;
    });
    await propagateAuthorizationChange(db, actor, targetId, 'authorization-changed');
    if (approvalToken && approvalEmail) {
        await deliverTenantAccessEmail(
            db,
            actor,
            targetId,
            'verification-email',
            () => sendVerificationEmail(approvalEmail, approvalToken, approvalName),
        );
    }
    return getTenantAccessUser(db, actor, targetId);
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
    await runAuthorizationMutation(db, actor, targetId, async (tx, beginBarrier) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        ensureNotSelf(actor, target);
        const partIds = (target.partAssignments ?? []).map((assignment: { partId: string }) => assignment.partId);
        assertOperationalTarget(target);
        await validatePersonnelAssignments(tx, currentActor, {
            facilityIds,
            partIds,
            effectiveFacilityIds: facilityIds,
        });
        await beginBarrier();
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
            { facilityIds, requestId: actor.requestId },
        );
        return true;
    });
    await propagateAuthorizationChange(db, actor, targetId, 'authorization-changed');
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
    await runAuthorizationMutation(db, actor, targetId, async (tx, beginBarrier) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        ensureNotSelf(actor, target);
        assertOperationalTarget(target);
        if (operationalRankId) {
            const rank = await tx.rank.findFirst({ where: { id: operationalRankId } });
            if (!rank) {
                throw new BadRequestError('Invalid operational rank', 'INVALID_OPERATIONAL_RANK');
            }
        }
        await beginBarrier();
        await updateUserCas(tx, target, { rankId: operationalRankId });
        await revokePersonnelSessions(tx, [target.id]);
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Operational rank changed',
            { rankId: operationalRankId, requestId: actor.requestId },
        );
        return true;
    });
    await propagateAuthorizationChange(db, actor, targetId, 'authorization-changed');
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
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
    let targetEmail = '';
    let targetName = '';
    await runAuthorizationMutation(db, actor, targetId, async (tx, beginBarrier) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        if (target.deletedAt !== null || !target.isActive) {
            throw new ConflictError('Cannot reset an inactive personnel account', 'PERSONNEL_INACTIVE');
        }
        targetEmail = target.email;
        targetName = target.name;
        await beginBarrier();
        await updateUserCas(tx, target, { passwordResetToken: token, passwordResetExpires: expiresAt });
        await revokePersonnelSessions(tx, [target.id]);
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant password reset initiated',
            { flow: 'one-time-reset-link', expiresAt, requestId: actor.requestId },
        );
        return true;
    });
    await propagateAuthorizationChange(db, actor, targetId, 'password-reset-required');
    await deliverTenantAccessEmail(
        db,
        actor,
        targetId,
        'password-reset-email',
        () => sendPasswordResetEmail(targetEmail, token, targetName),
    );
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
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    let targetEmail = '';
    let targetName = '';
    await runAuthorizationMutation(db, actor, targetId, async (tx, beginBarrier) => {
        const { actor: currentActor, target } = await lockTarget(tx, actor, targetId, expectedVersion);
        if (target.deletedAt !== null || target.status !== UserStatus.PENDING) {
            throw new ConflictError(
                'Confirmation can only be resent for pending personnel',
                'INVALID_PERSONNEL_STATUS',
            );
        }
        targetEmail = target.email;
        targetName = target.name;
        await beginBarrier();
        await updateUserCas(tx, target, {
            emailVerificationToken: token,
            emailVerificationExpires: expiresAt,
        });
        await writePersonnelAudit(
            tx,
            currentActor,
            LogAction.UPDATE,
            target.id,
            'Tenant confirmation email requested',
            { expiresAt, requestId: actor.requestId },
        );
        return true;
    });
    await propagateAuthorizationChange(db, actor, targetId, 'verification-restarted');
    await deliverTenantAccessEmail(
        db,
        actor,
        targetId,
        'verification-email',
        () => sendVerificationEmail(targetEmail, token, targetName),
    );
    return getTenantAccessUser(db, actor, targetId);
}

export async function createTenantAccess(
    db: TenantAccessDb,
    actor: TenantAccessActor,
    input: TenantAccessCreateInput,
): Promise<TenantAccessUser> {
    assertExactTenantAdmin(actor);
    if (typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 100) {
        throw new BadRequestError('name must be between 2 and 100 characters', 'VALIDATION_ERROR');
    }
    if (typeof input.email !== 'string' || !/^\S+@\S+\.\S+$/.test(input.email.trim())) {
        throw new BadRequestError('A valid email is required', 'VALIDATION_ERROR');
    }
    const accessRole = resolveTenantAccessRole(input.accessRole);
    const facilityIds = input.facilityIds === undefined ? [] : normalizeIds(input.facilityIds, 'facilityIds', 100);
    const partIds = input.partIds === undefined ? [] : normalizeIds(input.partIds, 'partIds', 500);
    if (input.operationalRankId !== undefined && input.operationalRankId !== null && typeof input.operationalRankId !== 'string') {
        throw new BadRequestError('operationalRankId must be a string or null', 'INVALID_OPERATIONAL_RANK');
    }
    const email = input.email.trim().toLowerCase();
    const existing = await db.user.findFirst({
        where: { email, _includeDeleted: true },
        select: { id: true },
    });
    if (existing) {
        throw new ConflictError('A tenant user with this email already exists', 'EMAIL_ALREADY_IN_USE');
    }

    const username = await generateUsername(input.name.trim(), actor.companyId, db as any);
    const verificationToken = crypto.randomBytes(32).toString('hex');
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
    let targetId = '';

    await db.$transaction(async (tx: any) => {
        const lockedContext = await lockAndReloadPersonnelMutationContext(
            tx,
            toPersonnelActor(actor),
            [],
        );
        const currentActor = lockedContext.actor;
        assertExactTenantAdmin(currentActor);

        const quota = await lockAndCheckTenantQuota(tx, currentActor.companyId, 'user');
        if (!quota.allowed) {
            throw new ForbiddenError(
                `User limit reached (${quota.max}). Please upgrade your plan.`,
                'USER_LIMIT_REACHED',
            );
        }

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
                emailVerificationToken: verificationToken,
                emailVerificationExpires: verificationExpires,
                rankId: input.operationalRankId ?? null,
                invitedById: currentActor.id,
                companyId: currentActor.companyId,
            },
        });
        targetId = created.id;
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
            { accessRole, operationalRankId: input.operationalRankId ?? null, facilityIds, partIds, requestId: actor.requestId },
        );
    });

    await deliverTenantAccessEmail(
        db,
        actor,
        targetId,
        'verification-email',
        () => sendVerificationEmail(email, verificationToken, input.name.trim()),
    );
    return getTenantAccessUser(db, actor, targetId);
}

export function tenantAccessDbForRequest(companyId: string): TenantAccessDb {
    return getTenantPrisma(companyId) as unknown as TenantAccessDb;
}
