import { LogAction, Prisma, UserRole, UserStatus } from '@prisma/client';
import {
    BadRequestError,
    ConflictError,
    ForbiddenError,
} from '../utils/errors';
import {
    validateRankLevelCascade,
} from '../utils/permissionCascade';
import { isUserAuthenticationEligible } from '../utils/userAuthorizationVersion';

export interface PersonnelRankContext {
    id?: string;
    level: number;
    maxManageableLevel?: number | null;
    canManagePersonnel?: boolean;
    permissions?: string[];
    canApprove?: boolean;
    canAssignPermissions?: boolean;
    canCreateRanks?: boolean;
}

export interface PersonnelActor {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
    rank?: PersonnelRankContext | null;
    /** Locked facility scope used by in-transaction assignment authorization. */
    facilityIds?: string[];
}

export interface PersonnelTarget {
    id: string;
    companyId: string;
    role: UserRole;
    status: UserStatus;
    isActive: boolean;
    deletedAt: Date | null;
    rank?: { level: number } | null;
    facilityIds?: string[];
}

interface PersonnelVisibilityDb {
    facilityAssignment: {
        findMany(args: unknown): Promise<Array<{ facilityId: string }>>;
    };
}

/** Canonical personnel read scope shared by the list and global search. */
export async function buildPersonnelVisibilityWhere(
    db: PersonnelVisibilityDb,
    actor: PersonnelActor,
): Promise<Record<string, unknown> | null> {
    if (actor.role === UserRole.ADMIN || actor.role === UserRole.SUPER_ADMIN) {
        return { role: { not: UserRole.SUPER_ADMIN } };
    }
    if (
        (actor.role !== UserRole.MANAGER && actor.role !== UserRole.TECHNICIAN)
        || !actor.rank?.canManagePersonnel
        || actor.rank.maxManageableLevel === null
        || actor.rank.maxManageableLevel === undefined
    ) return null;

    const facilityIds = actor.facilityIds ?? (await db.facilityAssignment.findMany({
        where: {
            userId: actor.id,
            facility: { deletedAt: null, isActive: true },
        },
        select: { facilityId: true },
    })).map(({ facilityId }) => facilityId);
    if (facilityIds.length === 0) return { id: { in: [] } };
    const uniqueFacilityIds = [...new Set(facilityIds)];

    return {
        role: {
            in: [UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER],
        },
        rank: {
            level: {
                gt: actor.rank.level,
                lte: actor.rank.maxManageableLevel,
            },
        },
        facilityAssignments: {
            some: { facilityId: { in: uniqueFacilityIds } },
            none: { facilityId: { notIn: uniqueFacilityIds } },
        },
    };
}

export function isEmptyPersonnelVisibilityWhere(
    where: Record<string, unknown>,
): boolean {
    const id = where.id as { in?: unknown[] } | undefined;
    return Array.isArray(id?.in) && id.in.length === 0;
}

export type PersonnelMutationOperation =
    | 'CREATE'
    | 'UPDATE'
    | 'APPROVE'
    | 'DEACTIVATE'
    | 'RESET_PASSWORD'
    | 'RESEND_CONFIRMATION'
    | 'INLINE_UPDATE'
    | 'RESTORE';

export type PersonnelMutationField =
    | 'name'
    | 'email'
    | 'role'
    | 'rankId'
    | 'facilityIds'
    | 'partIds'
    | 'isActive'
    | 'status'
    | 'deletedAt'
    | 'passwordReset'
    | 'emailVerification';

export interface PersonnelChangeSet {
    operation: PersonnelMutationOperation;
    fields: PersonnelMutationField[];
    requestedRole?: UserRole;
    requestedRank?: PersonnelRankContext | null;
}

const TENANT_ROLES = new Set<UserRole>([
    UserRole.ADMIN,
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
    UserRole.REQUESTER,
]);

const CANONICAL_SECURITY_FIELDS = new Set<PersonnelMutationField>([
    'email',
    'role',
    'rankId',
    'isActive',
    'status',
    'deletedAt',
    'passwordReset',
    'emailVerification',
]);

const CANONICAL_SECURITY_OPERATIONS = new Set<PersonnelMutationOperation>([
    'CREATE',
    'APPROVE',
    'DEACTIVATE',
    'RESET_PASSWORD',
    'RESEND_CONFIRMATION',
    'RESTORE',
]);

/**
 * Resolve an optional tenant role without coercing invalid input. Omission is
 * the only case that defaults to TECHNICIAN; explicit bad input fails closed.
 */
export function resolveTenantRole(requestedRole: unknown): UserRole {
    if (requestedRole === undefined) return UserRole.TECHNICIAN;

    const normalized = typeof requestedRole === 'string'
        ? requestedRole.trim().toUpperCase()
        : '';

    if (normalized === UserRole.SUPER_ADMIN) {
        throw new ForbiddenError(
            'SUPER_ADMIN is not a tenant personnel role',
            'TENANT_SUPER_ADMIN_FORBIDDEN',
        );
    }

    if (!TENANT_ROLES.has(normalized as UserRole)) {
        throw new BadRequestError('Invalid tenant role', 'INVALID_ROLE');
    }

    return normalized as UserRole;
}

/**
 * Authorize the complete requested change set in one pass. Callers must list
 * every field they intend to persist; a single forbidden field denies the
 * entire mutation rather than partially applying a mixed payload.
 */
export function authorizePersonnelMutation(
    actor: PersonnelActor,
    target: PersonnelTarget | null,
    changeSet: PersonnelChangeSet,
): void {
    const actorIsTenantAdmin = actor.role === UserRole.ADMIN || actor.role === UserRole.SUPER_ADMIN;

    if (target && target.companyId !== actor.companyId) {
        throw new ForbiddenError('Personnel belongs to another tenant', 'PERSONNEL_TARGET_FORBIDDEN');
    }

    if (target?.role === UserRole.SUPER_ADMIN || changeSet.requestedRole === UserRole.SUPER_ADMIN) {
        throw new ForbiddenError(
            'SUPER_ADMIN cannot be managed through tenant personnel endpoints',
            'TENANT_SUPER_ADMIN_FORBIDDEN',
        );
    }

    const touchesCanonicalSecurity =
        CANONICAL_SECURITY_OPERATIONS.has(changeSet.operation)
        || changeSet.fields.some((field) => CANONICAL_SECURITY_FIELDS.has(field));

    if (
        target?.id === actor.id
        && (
            changeSet.fields.includes('role')
            || changeSet.fields.includes('isActive')
            || changeSet.operation === 'DEACTIVATE'
            || changeSet.operation === 'RESTORE'
        )
    ) {
        throw new ForbiddenError(
            'You cannot change your own role or activation state',
            'SELF_ACCOUNT_CHANGE_FORBIDDEN',
        );
    }

    if (actorIsTenantAdmin) return;

    if (touchesCanonicalSecurity) {
        throw new ForbiddenError(
            'Rank managers cannot change tenant account security',
            'TENANT_SECURITY_CHANGE_FORBIDDEN',
        );
    }

    if (!target || target.role === UserRole.ADMIN) {
        throw new ForbiddenError('This personnel account cannot be managed', 'PERSONNEL_TARGET_FORBIDDEN');
    }

    const actorRank = actor.rank;
    if (
        !actorRank?.canManagePersonnel
        || actorRank.maxManageableLevel === null
        || actorRank.maxManageableLevel === undefined
        || !target.rank
        || !validateRankLevelCascade(
            actorRank.level,
            actorRank.maxManageableLevel,
            target.rank.level,
        )
    ) {
        throw new ForbiddenError('Cannot manage this personnel rank', 'PERSONNEL_RANK_FORBIDDEN');
    }

    if (actor.facilityIds !== undefined) {
        const actorFacilities = new Set(actor.facilityIds);
        if (
            !target.facilityIds
            || target.facilityIds.length === 0
            || target.facilityIds.some((facilityId) => !actorFacilities.has(facilityId))
        ) {
            throw new ForbiddenError(
                'Cannot manage personnel outside your facility scope',
                'PERSONNEL_FACILITY_SCOPE_FORBIDDEN',
            );
        }
    }

}

export interface LockedPersonnelTarget extends Omit<PersonnelTarget, 'rank'> {
    email: string;
    name: string;
    username: string | null;
    passwordHash: string;
    invitedById: string | null;
    emailVerified: boolean;
    mobileDeletionRequestedAt: Date | null;
    emailVerificationToken: string | null;
    emailVerificationExpires: Date | null;
    emailVerificationInvitationId: string | null;
    emailVerificationResendAvailableAt: Date | null;
    emailDeliveryComplaintAt: Date | null;
    createdAt: Date;
    rankId: string | null;
    updatedAt: Date;
    rank: PersonnelRankContext | null;
    facilityAssignments: Array<{ facilityId: string }>;
    partAssignments: Array<{ partId: string }>;
}

interface PersonnelLockDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    user: {
        findMany<T>(args: unknown): Promise<T[]>;
    };
}

/**
 * Lock personnel rows in a deterministic order, then re-read both their rank
 * references and complete authorization/assignment state inside the same
 * transaction. Requested rank rows are locked alongside current target ranks.
 *
 * The raw locks are explicitly tenant-scoped because Prisma extensions cannot
 * inject tenant predicates into raw SQL. All subsequent reads still go through
 * the tenant Prisma transaction delegate.
 */
export async function lockAndReloadPersonnelTargets(
    db: PersonnelLockDb,
    companyId: string,
    targetIds: string[],
    requestedRankIds: string[] = [],
): Promise<LockedPersonnelTarget[]> {
    const uniqueTargetIds = [...new Set(targetIds)].sort();
    let rankReferences: Array<{ id: string; rankId: string | null }> = [];

    if (uniqueTargetIds.length > 0) {
        await db.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "users"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(uniqueTargetIds)})
            ORDER BY "id"
            FOR UPDATE
        `);

        rankReferences = await db.user.findMany<{ id: string; rankId: string | null }>({
            where: {
                id: { in: uniqueTargetIds },
                _includeDeleted: true,
            },
            select: { id: true, rankId: true },
        });
        if (rankReferences.length !== uniqueTargetIds.length) {
            throw new ConflictError(
                'Personnel state changed; reload and retry',
                'PERSONNEL_STATE_CHANGED',
            );
        }
    }

    const rankIds = [...new Set([
        ...rankReferences
            .map(({ rankId }) => rankId)
            .filter((id): id is string => typeof id === 'string'),
        ...requestedRankIds,
    ])].sort();
    if (rankIds.length > 0) {
        await db.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "ranks"
            WHERE "companyId" = ${companyId}
              AND "id" IN (${Prisma.join(rankIds)})
            ORDER BY "id"
            FOR UPDATE
        `);
    }

    if (uniqueTargetIds.length === 0) return [];

    const currentTargets = await db.user.findMany<LockedPersonnelTarget>({
        where: {
            id: { in: uniqueTargetIds },
            _includeDeleted: true,
        },
        select: {
            id: true,
            companyId: true,
            email: true,
            name: true,
            username: true,
            passwordHash: true,
            invitedById: true,
            emailVerified: true,
            mobileDeletionRequestedAt: true,
            emailVerificationToken: true,
            emailVerificationExpires: true,
            emailVerificationInvitationId: true,
            emailVerificationResendAvailableAt: true,
            emailDeliveryComplaintAt: true,
            createdAt: true,
            role: true,
            status: true,
            isActive: true,
            deletedAt: true,
            updatedAt: true,
            rankId: true,
            rank: {
                select: {
                    id: true,
                    level: true,
                    maxManageableLevel: true,
                    canManagePersonnel: true,
                    permissions: true,
                    canApprove: true,
                    canAssignPermissions: true,
                    canCreateRanks: true,
                },
            },
            facilityAssignments: {
                where: {
                    facility: { deletedAt: null, isActive: true },
                },
                select: { facilityId: true },
            },
            partAssignments: { select: { partId: true } },
        },
    });
    if (currentTargets.length !== uniqueTargetIds.length) {
        throw new ConflictError(
            'Personnel state changed; reload and retry',
            'PERSONNEL_STATE_CHANGED',
        );
    }

    const targetById = new Map(currentTargets.map((target) => [target.id, target]));
    return targetIds.map((id) => {
        const target = targetById.get(id);
        if (!target) {
            throw new ConflictError(
                'Personnel state changed; reload and retry',
                'PERSONNEL_STATE_CHANGED',
            );
        }
        return target;
    });
}

export interface LockedPersonnelMutationContext {
    actor: PersonnelActor;
    targets: LockedPersonnelTarget[];
}

/**
 * Lock the actor and every target in one deterministic lock set. Authorization
 * must use the returned actor, never the request-time actor snapshot.
 */
export async function lockAndReloadPersonnelMutationContext(
    db: PersonnelLockDb,
    actor: PersonnelActor,
    targetIds: string[],
    requestedRankIds: string[] = [],
): Promise<LockedPersonnelMutationContext> {
    const [currentActor, ...targets] = await lockAndReloadPersonnelTargets(
        db,
        actor.companyId,
        [actor.id, ...targetIds],
        requestedRankIds,
    );

    if (
        !currentActor
        || currentActor.companyId !== actor.companyId
        || currentActor.isActive !== true
        || !isUserAuthenticationEligible(currentActor)
        || currentActor.deletedAt !== null
    ) {
        throw new ForbiddenError(
            'Personnel manager authorization changed; sign in again',
            'PERSONNEL_ACTOR_STATE_CHANGED',
        );
    }

    return {
        actor: {
            id: currentActor.id,
            companyId: currentActor.companyId,
            name: currentActor.name,
            role: currentActor.role,
            rank: currentActor.rank,
            facilityIds: currentActor.facilityAssignments.map(({ facilityId }) => facilityId),
        },
        targets,
    };
}

interface AssignmentValidationInput {
    facilityIds?: string[];
    partIds?: string[];
    /** The facilities the target will have after the mutation. */
    effectiveFacilityIds: string[];
}

interface AssignmentDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    facility: { findMany(args: unknown): Promise<Array<{ id: string }>> };
    part: {
        findMany(args: unknown): Promise<Array<{
            id: string;
            systemId: string;
            system: {
                id: string;
                companyId: string;
                facilityId: string;
                deletedAt: Date | null;
            };
        }>>;
    };
    facilityAssignment: {
        findMany(args: unknown): Promise<Array<{ facilityId: string }>>;
    };
}

function assertUniqueIds(ids: string[] | undefined): void {
    if (ids && new Set(ids).size !== ids.length) {
        throw new BadRequestError('Duplicate assignment IDs are not allowed', 'DUPLICATE_ASSIGNMENT');
    }
}

/** Validate tenant ownership, actor facility scope and part/facility coherence. */
export async function validatePersonnelAssignments(
    db: AssignmentDb,
    actor: PersonnelActor,
    input: AssignmentValidationInput,
): Promise<void> {
    assertUniqueIds(input.facilityIds);
    assertUniqueIds(input.partIds);
    assertUniqueIds(input.effectiveFacilityIds);

    const partIds = input.partIds ?? [];
    const effectiveFacilityIds = [...new Set(input.effectiveFacilityIds)].sort();

    // Lock every row that participates in the assignment invariant before
    // reading it. The deterministic facility -> part -> system order keeps
    // concurrent personnel mutations from deadlocking each other. Tenant
    // predicates are explicit because Prisma extensions cannot scope raw SQL.
    if (effectiveFacilityIds.length > 0) {
        await db.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "facilities"
            WHERE "companyId" = ${actor.companyId}
              AND "id" IN (${Prisma.join(effectiveFacilityIds)})
            ORDER BY "id"
            FOR UPDATE
        `);

        const facilities = await db.facility.findMany({
            where: { id: { in: effectiveFacilityIds }, deletedAt: null, isActive: true },
            select: { id: true },
        });
        if (facilities.length !== effectiveFacilityIds.length) {
            throw new BadRequestError('Invalid facility assignment', 'INVALID_FACILITY_ASSIGNMENT');
        }
    }

    type LockedPart = {
        id: string;
        systemId: string;
        system: {
            id: string;
            companyId: string;
            facilityId: string;
            deletedAt: Date | null;
        };
    };
    let parts: LockedPart[] = [];
    if (input.partIds !== undefined && partIds.length > 0) {
        const sortedPartIds = [...new Set(partIds)].sort();
        await db.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "parts"
            WHERE "companyId" = ${actor.companyId}
              AND "id" IN (${Prisma.join(sortedPartIds)})
            ORDER BY "id"
            FOR UPDATE
        `);

        const partSelect = {
            id: true,
            systemId: true,
            system: {
                select: {
                    id: true,
                    companyId: true,
                    facilityId: true,
                    deletedAt: true,
                },
            },
        };
        const partWhere = { id: { in: sortedPartIds }, deletedAt: null };
        const partReferences = await db.part.findMany({
            where: partWhere,
            select: partSelect,
        });
        if (partReferences.length !== sortedPartIds.length) {
            throw new BadRequestError('Invalid part assignment', 'INVALID_PART_ASSIGNMENT');
        }

        const systemIds = [...new Set(partReferences.map(({ systemId }) => systemId))].sort();
        await db.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "systems"
            WHERE "companyId" = ${actor.companyId}
              AND "id" IN (${Prisma.join(systemIds)})
            ORDER BY "id"
            FOR UPDATE
        `);

        // Re-read after all referenced system rows are locked. This closes the
        // window where a part's system or a system's facility changed between
        // the initial reference read and acquisition of the system lock.
        parts = await db.part.findMany({
            where: partWhere,
            select: partSelect,
        });
        if (
            parts.length !== sortedPartIds.length
            || parts.some((part) => (
                part.systemId !== part.system.id
                || part.system.companyId !== actor.companyId
                || part.system.deletedAt !== null
            ))
        ) {
            throw new BadRequestError('Invalid part assignment', 'INVALID_PART_ASSIGNMENT');
        }

        const effectiveFacilities = new Set(effectiveFacilityIds);
        if (parts.some((part) => !effectiveFacilities.has(part.system.facilityId))) {
            throw new BadRequestError(
                'Assigned parts must belong to an assigned facility',
                'PART_FACILITY_MISMATCH',
            );
        }
    }

    if (actor.role === UserRole.ADMIN || actor.role === UserRole.SUPER_ADMIN) return;

    const actorFacilityIds = actor.facilityIds ?? (await db.facilityAssignment.findMany({
        where: { userId: actor.id },
        select: { facilityId: true },
    })).map((assignment) => assignment.facilityId);
    const actorFacilities = new Set(actorFacilityIds);
    const requestedFacilities = input.facilityIds ?? [];
    const requestedPartFacilities = parts.map((part) => part.system.facilityId);

    if (
        requestedFacilities.some((facilityId) => !actorFacilities.has(facilityId))
        || requestedPartFacilities.some((facilityId) => !actorFacilities.has(facilityId))
    ) {
        throw new ForbiddenError(
            'Assignment is outside your facility scope',
            'ASSIGNMENT_SCOPE_FORBIDDEN',
        );
    }
}

type AdminStateChange = Partial<Pick<PersonnelTarget, 'role' | 'status' | 'isActive' | 'deletedAt'>>;

function valueAfter<K extends keyof AdminStateChange>(
    target: PersonnelTarget,
    change: AdminStateChange,
    key: K,
): PersonnelTarget[K] {
    return Object.prototype.hasOwnProperty.call(change, key)
        ? change[key] as PersonnelTarget[K]
        : target[key];
}

function isActiveAdmin(target: PersonnelTarget, change: AdminStateChange = {}): boolean {
    return valueAfter(target, change, 'role') === UserRole.ADMIN
        && valueAfter(target, change, 'status') === UserStatus.APPROVED
        && valueAfter(target, change, 'isActive') === true
        && valueAfter(target, change, 'deletedAt') === null;
}

interface AdminGuardDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    user: {
        findMany(args: unknown): Promise<Array<{
            id: string;
            companyId: string;
            role: UserRole;
            status: UserStatus;
            isActive: boolean;
            deletedAt: Date | null;
        }>>;
        count(args: unknown): Promise<number>;
    };
}

/**
 * Serialize ADMIN-removing mutations on the tenant row and ensure one active,
 * approved, non-deleted ADMIN remains after the complete mutation.
 */
export async function ensureActiveAdminRemains(
    db: AdminGuardDb,
    companyId: string,
    targetIds: string[],
    change: AdminStateChange,
): Promise<void> {
    if (Object.keys(change).length === 0) return;

    // Every role/activation/status lifecycle mutation takes the same tenant
    // lock, including promotions. This makes cooperating personnel mutations
    // serialize before they inspect the current target state.
    await db.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "companies"
        WHERE "id" = ${companyId}
        FOR UPDATE
    `);

    const uniqueTargetIds = [...new Set(targetIds)];
    const currentTargets = await db.user.findMany({
        // Lifecycle guards must observe the exact locked target even when the
        // requested transition is RESTORE. Tenant scoping still comes from the
        // tenant Prisma boundary; this flag only disables its soft-delete
        // visibility filter for the already tenant-bound IDs.
        where: { id: { in: uniqueTargetIds }, _includeDeleted: true },
        select: {
            id: true,
            companyId: true,
            role: true,
            status: true,
            isActive: true,
            deletedAt: true,
        },
    });
    if (currentTargets.length !== uniqueTargetIds.length) {
        throw new ConflictError(
            'Personnel state changed; reload and retry',
            'PERSONNEL_STATE_CHANGED',
        );
    }

    const removedActiveAdmins = currentTargets.filter((target) => {
        const snapshot: PersonnelTarget = { ...target, rank: null };
        return isActiveAdmin(snapshot) && !isActiveAdmin(snapshot, change);
    }).length;

    if (removedActiveAdmins === 0) return;

    const activeAdminCount = await db.user.count({
        where: {
            role: UserRole.ADMIN,
            status: UserStatus.APPROVED,
            isActive: true,
            deletedAt: null,
        },
    });

    if (activeAdminCount - removedActiveAdmins < 1) {
        throw new ConflictError(
            'At least one active tenant ADMIN must remain',
            'LAST_ACTIVE_ADMIN_REQUIRED',
        );
    }
}

const SENSITIVE_AUDIT_KEY = /(password|token|secret|credential)/i;

function sanitizeAuditValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sanitizeAuditValue);
    if (!value || typeof value !== 'object' || value instanceof Date) return value;

    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
            .filter(([key]) => !SENSITIVE_AUDIT_KEY.test(key))
            .map(([key, nested]) => [key, sanitizeAuditValue(nested)]),
    );
}

interface AuditDb {
    activityLog: { create(args: unknown): Promise<unknown> };
}

interface SessionRevocationDb {
    refreshToken: { updateMany(args: unknown): Promise<{ count: number }> };
    deviceSession: { updateMany(args: unknown): Promise<{ count: number }> };
}

/** Revoke dormant credentials whenever personnel is deactivated or restored. */
export async function revokePersonnelSessions(
    db: SessionRevocationDb,
    userIds: string[],
    revokedAt = new Date(),
): Promise<void> {
    const uniqueUserIds = [...new Set(userIds)];
    if (uniqueUserIds.length === 0) return;

    await db.refreshToken.updateMany({
        where: { userId: { in: uniqueUserIds }, revokedAt: null },
        data: { revokedAt },
    });
    await db.deviceSession.updateMany({
        where: { userId: { in: uniqueUserIds }, isActive: true },
        data: { isActive: false },
    });
}

/** Write a tenant-scoped, secret-free personnel audit record. */
export async function writePersonnelAudit(
    db: AuditDb,
    actor: PersonnelActor,
    action: LogAction,
    targetId: string,
    description: string,
    metadata: Record<string, unknown>,
): Promise<void> {
    await db.activityLog.create({
        data: {
            action,
            entityType: 'User',
            entityId: targetId,
            description,
            metadata: sanitizeAuditValue(metadata) as Prisma.InputJsonValue,
            userId: actor.id,
            userNameSnapshot: actor.name,
            companyId: actor.companyId,
        },
    });
}
