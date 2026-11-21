import crypto from 'crypto';
import { Prisma } from '@prisma/client';

export interface UserAuthorizationState {
    id: string;
    companyId: string;
    email: string;
    passwordHash: string;
    role: string;
    invitedById: string | null;
    rankId: string | null;
    status: string;
    isActive: boolean;
    securityVersion: number;
    emailVerified: boolean;
    deletedAt: Date | null;
    mobileDeletionRequestedAt?: Date | null;
    createdAt: Date;
    updatedAt: Date;
    rank: {
        id: string;
        level: number;
        maxManageableLevel: number | null;
        canManagePersonnel: boolean;
        permissions: string[];
        canApprove: boolean;
        canAssignPermissions: boolean;
        canCreateRanks: boolean;
        updatedAt: Date;
    } | null;
}

export interface CompanyAuthenticationState {
    isActive: boolean;
    status: string;
    subscriptionEndDate: Date | null;
    trialEndsAt: Date | null;
}

export const COMPANY_AUTHENTICATION_STATE_SELECT = {
    isActive: true,
    status: true,
    subscriptionEndDate: true,
    trialEndsAt: true,
} as const;

/** Shared Prisma projection for the exact security state carried by a JWT. */
export const USER_AUTHORIZATION_STATE_SELECT = {
    id: true,
    companyId: true,
    email: true,
    passwordHash: true,
    role: true,
    invitedById: true,
    rankId: true,
    status: true,
    isActive: true,
    securityVersion: true,
    emailVerified: true,
    deletedAt: true,
    mobileDeletionRequestedAt: true,
    createdAt: true,
    updatedAt: true,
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
            updatedAt: true,
        },
    },
} as const;

export const INITIAL_USER_SECURITY_VERSION = 1;
export const USER_AUTHORIZATION_VERSION_PREFIX = 'v2:';
const LEGACY_USER_AUTHORIZATION_VERSION_PATTERN = /^[a-f0-9]{64}$/;
const CURRENT_USER_AUTHORIZATION_VERSION_PATTERN = /^v2:[a-f0-9]{64}$/;

/**
 * Compare the durable per-user session epoch carried by access JWTs.
 *
 * Tokens minted before the epoch claim was introduced are accepted only while
 * the database row is still at the initial version. The server-switch capture
 * increments every row after stopping all writers, so both legacy and current
 * tokens fail closed on the restored target without rotating the global JWT
 * secret or disrupting sessions before the capture window.
 */
export function isUserSecurityVersionCurrent(
    tokenVersion: unknown,
    currentVersion: number,
): boolean {
    if (!Number.isSafeInteger(currentVersion) || currentVersion < INITIAL_USER_SECURITY_VERSION) {
        return false;
    }
    if (tokenVersion === undefined) {
        return currentVersion === INITIAL_USER_SECURITY_VERSION;
    }
    return Number.isSafeInteger(tokenVersion)
        && (tokenVersion as number) >= INITIAL_USER_SECURITY_VERSION
        && tokenVersion === currentVersion;
}

/**
 * Produce an exact, millisecond-resolution authorization revision without
 * materializing assignment collections. User security/credential and scoped
 * assignment mutation paths bump User.updatedAt; rank policy updates bump the
 * joined Rank.updatedAt. Canonical scalars make the comparison fail closed if
 * an unsafe writer ever bypasses Prisma's @updatedAt behavior.
 */
function canonicalUserAuthorizationState(
    state: UserAuthorizationState,
    includeSecurityVersion: boolean,
): string {
    if (!Number.isSafeInteger(state.securityVersion)
        || state.securityVersion < INITIAL_USER_SECURITY_VERSION) {
        throw new Error('Invalid user security version');
    }
    return JSON.stringify({
        ...(includeSecurityVersion ? {
            fingerprintVersion: 2,
            securityVersion: state.securityVersion,
        } : {}),
        id: state.id,
        companyId: state.companyId,
        email: state.email,
        passwordHash: state.passwordHash,
        role: state.role,
        invitedById: state.invitedById,
        rankId: state.rankId,
        status: state.status,
        isActive: state.isActive,
        emailVerified: state.emailVerified,
        deletedAt: state.deletedAt?.toISOString() ?? null,
        mobileDeletionRequestedAt: state.mobileDeletionRequestedAt?.toISOString() ?? null,
        createdAt: state.createdAt.toISOString(),
        userUpdatedAt: state.updatedAt.toISOString(),
        rank: state.rank ? {
            id: state.rank.id,
            level: state.rank.level,
            maxManageableLevel: state.rank.maxManageableLevel,
            canManagePersonnel: state.rank.canManagePersonnel,
            permissions: [...state.rank.permissions].sort(),
            canApprove: state.rank.canApprove,
            canAssignPermissions: state.rank.canAssignPermissions,
            canCreateRanks: state.rank.canCreateRanks,
            updatedAt: state.rank.updatedAt.toISOString(),
        } : null,
    });
}

/**
 * Reproduce only the pre-v2 digest for explicit, drain-only compatibility.
 * Never persist or issue this value for new authorization state.
 */
export function buildLegacyUserAuthorizationVersion(state: UserAuthorizationState): string {
    return crypto.createHash('sha256')
        .update(canonicalUserAuthorizationState(state, false))
        .digest('hex');
}

export function isCurrentUserAuthorizationVersion(value: unknown): value is string {
    return typeof value === 'string' && CURRENT_USER_AUTHORIZATION_VERSION_PATTERN.test(value);
}

export function isLegacyUserAuthorizationVersion(value: unknown): value is string {
    return typeof value === 'string' && LEGACY_USER_AUTHORIZATION_VERSION_PATTERN.test(value);
}

/**
 * Produce a domain-separated authorization revision bound to the durable
 * security epoch. The version prefix prevents an unversioned digest from being
 * interpreted under the current canonical format.
 */
export function buildUserAuthorizationVersion(state: UserAuthorizationState): string {
    const digest = crypto.createHash('sha256')
        .update(canonicalUserAuthorizationState(state, true))
        .digest('hex');
    return `${USER_AUTHORIZATION_VERSION_PREFIX}${digest}`;
}

/**
 * Resolve a presented fingerprint to the exact current authority. Legacy
 * digests are eligible only while the durable user epoch is still the initial
 * value: once securityVersion has moved, their issue epoch cannot be proven.
 */
export function resolveUserAuthorizationVersion(
    presented: unknown,
    state: UserAuthorizationState,
    options: { allowInitialSecurityVersionLegacy?: boolean } = {},
): string | null {
    if (isCurrentUserAuthorizationVersion(presented)) {
        return presented === buildUserAuthorizationVersion(state) ? presented : null;
    }
    if (!options.allowInitialSecurityVersionLegacy
        || !isLegacyUserAuthorizationVersion(presented)
        || state.securityVersion !== INITIAL_USER_SECURITY_VERSION) {
        return null;
    }

    return presented === buildLegacyUserAuthorizationVersion(state) ? presented : null;
}

/**
 * Authentication lifecycle compatibility policy.
 *
 * Historical self-registered tenant owners were auto-signed-in while the
 * schema default still left their status at PENDING. Keep only that narrow
 * legacy signature alive during rollout; invited or passwordless PENDING
 * users remain denied until they complete onboarding.
 */
export function isUserAuthenticationEligible(
    state: Pick<UserAuthorizationState,
        'status' | 'role' | 'invitedById' | 'passwordHash' | 'emailVerified' | 'createdAt'
        | 'isActive' | 'deletedAt' | 'mobileDeletionRequestedAt'
    >,
    options: { allowMobileDeletionPending?: boolean } = {},
): boolean {
    const lifecycleEligible = state.status === 'APPROVED' || (
        state.status === 'PENDING'
        && state.role === 'ADMIN'
        && state.invitedById === null
        && state.passwordHash.length > 0
    );
    const verificationEligible = state.emailVerified
        || state.createdAt < new Date('2026-07-14T00:00:00.000Z');
    const accountEligible = state.isActive
        && state.deletedAt === null
        && (options.allowMobileDeletionPending === true || state.mobileDeletionRequestedAt === null);
    return lifecycleEligible && verificationEligible && accountEligible;
}

export function isCompanyAuthenticationEligible(
    company: CompanyAuthenticationState,
    now = new Date(),
): boolean {
    return company.isActive
        && company.status !== 'suspended'
        && (
            company.subscriptionEndDate === null
            || company.subscriptionEndDate >= now
        )
        && (
            company.status !== 'trial'
            || company.trialEndsAt === null
            || company.trialEndsAt >= now
        );
}

/** Monotonic millisecond timestamp for assignment-only authorization changes. */
export function nextAuthorizationUpdatedAt(previous: Date, now = new Date()): Date {
    return new Date(Math.max(now.getTime(), previous.getTime() + 1));
}

interface AuthorizationTimestampDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
    user: {
        findFirst(args: unknown): Promise<{ updatedAt: Date } | null>;
        updateMany(args: unknown): Promise<{ count: number }>;
    };
}

/** Serialize and monotonically invalidate every access token for one user. */
export async function bumpUserAuthorizationUpdatedAt(
    db: AuthorizationTimestampDb,
    companyId: string,
    userId: string,
): Promise<Date> {
    await db.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "users"
        WHERE "companyId" = ${companyId}
          AND "id" = ${userId}
        FOR UPDATE
    `);
    const current = await db.user.findFirst({
        where: { id: userId, _includeDeleted: true },
        select: { updatedAt: true },
    });
    if (!current) throw new Error('User authorization state no longer exists');

    const updatedAt = nextAuthorizationUpdatedAt(current.updatedAt);
    const result = await db.user.updateMany({
        where: { id: userId, updatedAt: current.updatedAt },
        data: { updatedAt },
    });
    if (result.count !== 1) throw new Error('User authorization state changed');
    return updatedAt;
}
