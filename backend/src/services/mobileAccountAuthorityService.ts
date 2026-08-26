import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { type MobileAccountAccess } from '@neryth/shared/mobile';
import {
    buildUserAuthorizationVersion,
    COMPANY_AUTHENTICATION_STATE_SELECT,
    USER_AUTHORIZATION_STATE_SELECT,
} from '../utils/userAuthorizationVersion';
import { classifyMobileAccountAccess } from './mobileAccountAccessService';
import { MobileApiError } from './mobileApiError';

export const MOBILE_ACCOUNT_AUTHORITY_PRINCIPAL_SELECT = {
    ...USER_AUTHORIZATION_STATE_SELECT,
    name: true,
    rank: {
        select: {
            ...USER_AUTHORIZATION_STATE_SELECT.rank.select,
            name: true,
            department: true,
        },
    },
    company: {
        select: {
            id: true,
            ...COMPANY_AUTHENTICATION_STATE_SELECT,
            suspendedAt: true,
            subscriptionStartDate: true,
            supportEmail: true,
            supportUrl: true,
            features: true,
            updatedAt: true,
            subscription: {
                select: {
                    id: true,
                    companyId: true,
                    status: true,
                    source: true,
                    trialStartedAt: true,
                    trialEndsAt: true,
                    readOnlyEndsAt: true,
                    currentPeriodEnd: true,
                    canceledAt: true,
                    endedAt: true,
                    version: true,
                    updatedAt: true,
                },
            },
            selfServiceEnrollment: {
                select: {
                    id: true,
                    companyId: true,
                    subscriptionId: true,
                    status: true,
                    ownerUserId: true,
                    verifiedAt: true,
                    reviewRequestedAt: true,
                    reviewedAt: true,
                    reviewedByAdminId: true,
                    approvedTrialDays: true,
                    updatedAt: true,
                    ownerUser: {
                        select: {
                            id: true,
                            companyId: true,
                            securityVersion: true,
                            updatedAt: true,
                        },
                    },
                },
            },
        },
    },
} as const;

export type MobileAccountAuthorityPrincipal = Prisma.UserGetPayload<{
    select: typeof MOBILE_ACCOUNT_AUTHORITY_PRINCIPAL_SELECT;
}>;

export interface MobileAccountAuthorityScope {
    companyId: string;
    principalId: string;
}

/** Read authority needs raw SQL only; every statement carries exact tenant scope. */
export interface MobileAccountAuthorityReadDb {
    $queryRaw(query: Prisma.Sql): Promise<unknown>;
}

/** Locking is legal only inside an existing transaction callback. */
export type MobileAccountAuthorityTransactionDb = MobileAccountAuthorityReadDb & {
    readonly $transaction?: never;
};

export interface MobileAccountAuthority {
    accountAccess: MobileAccountAccess;
    accountAccessRevision: string;
    databaseNow: Date;
    graphStatus: 'SCOPED' | 'MISSING' | 'MALFORMED';
    principal: MobileAccountAuthorityPrincipal | null;
}

type AuthorityGraph = {
    status: MobileAccountAuthority['graphStatus'];
    principal: MobileAccountAuthorityPrincipal | null;
};

type AuthoritySnapshot = {
    databaseNow: Date;
    graph: AuthorityGraph;
};

type AuthorityTopology =
    | { kind: 'ENROLLMENT'; companyId: string; principalId: string; rankId: string | null; subscriptionId: string; enrollmentId: string; ownerId: string }
    | { kind: 'SUBSCRIPTION'; companyId: string; principalId: string; rankId: string | null; subscriptionId: string };

const SANITIZED_BLOCKED_INPUT = {
    subscription: null,
    enrollment: null,
    company: null,
    user: null,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

function validDate(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
}

function validSecurityVersion(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 1;
}

function authorityScopeIsValid(scope: MobileAccountAuthorityScope): boolean {
    return nonEmptyString(scope.companyId) && nonEmptyString(scope.principalId);
}

function nullableDate(value: unknown): Date | null {
    return value === null || validDate(value) ? value : new Date(Number.NaN);
}

function principalFromSnapshotRow(row: Record<string, unknown>): unknown {
    if ('principal' in row) return row.principal;
    if (row.principalId === null) return null;
    const rank = row.rankId === null ? null : {
        id: row.rankId,
        name: row.rankName,
        level: row.rankLevel,
        maxManageableLevel: row.rankMaxManageableLevel,
        canManagePersonnel: row.rankCanManagePersonnel,
        permissions: row.rankPermissions,
        canApprove: row.rankCanApprove,
        canAssignPermissions: row.rankCanAssignPermissions,
        canCreateRanks: row.rankCanCreateRanks,
        updatedAt: row.rankUpdatedAt,
        department: row.rankDepartment,
    };
    const subscription = row.subscriptionId === null ? null : {
        id: row.subscriptionId,
        companyId: row.subscriptionCompanyId,
        status: row.subscriptionStatus,
        source: row.subscriptionSource,
        trialStartedAt: nullableDate(row.subscriptionTrialStartedAt),
        trialEndsAt: nullableDate(row.subscriptionTrialEndsAt),
        readOnlyEndsAt: nullableDate(row.subscriptionReadOnlyEndsAt),
        currentPeriodEnd: nullableDate(row.subscriptionCurrentPeriodEnd),
        canceledAt: nullableDate(row.subscriptionCanceledAt),
        endedAt: nullableDate(row.subscriptionEndedAt),
        version: row.subscriptionVersion,
        updatedAt: row.subscriptionUpdatedAt,
    };
    const ownerUser = row.ownerId === null ? null : {
        id: row.ownerId,
        companyId: row.ownerCompanyId,
        securityVersion: row.ownerSecurityVersion,
        updatedAt: row.ownerUpdatedAt,
    };
    const selfServiceEnrollment = row.enrollmentId === null ? null : {
        id: row.enrollmentId,
        companyId: row.enrollmentCompanyId,
        subscriptionId: row.enrollmentSubscriptionId,
        status: row.enrollmentStatus,
        ownerUserId: row.enrollmentOwnerUserId,
        verifiedAt: nullableDate(row.enrollmentVerifiedAt),
        reviewRequestedAt: nullableDate(row.enrollmentReviewRequestedAt),
        reviewedAt: nullableDate(row.enrollmentReviewedAt),
        reviewedByAdminId: row.enrollmentReviewedByAdminId,
        approvedTrialDays: row.enrollmentApprovedTrialDays,
        updatedAt: row.enrollmentUpdatedAt,
        ownerUser,
    };
    return {
        id: row.principalId,
        companyId: row.principalCompanyId,
        email: row.principalEmail,
        passwordHash: row.principalPasswordHash,
        name: row.principalName,
        role: row.principalRole,
        invitedById: row.principalInvitedById,
        rankId: row.principalRankId,
        status: row.principalStatus,
        isActive: row.principalIsActive,
        securityVersion: row.principalSecurityVersion,
        emailVerified: row.principalEmailVerified,
        deletedAt: nullableDate(row.principalDeletedAt),
        mobileDeletionRequestedAt: nullableDate(row.principalMobileDeletionRequestedAt),
        createdAt: row.principalCreatedAt,
        updatedAt: row.principalUpdatedAt,
        rank,
        company: {
            id: row.companyId,
            isActive: row.companyIsActive,
            status: row.companyStatus,
            subscriptionEndDate: nullableDate(row.companySubscriptionEndDate),
            trialEndsAt: nullableDate(row.companyTrialEndsAt),
            suspendedAt: nullableDate(row.companySuspendedAt),
            subscriptionStartDate: nullableDate(row.companySubscriptionStartDate),
            supportEmail: row.companySupportEmail,
            supportUrl: row.companySupportUrl,
            features: row.companyFeatures,
            updatedAt: row.companyUpdatedAt,
            subscription,
            selfServiceEnrollment,
        },
    };
}

function parseGraph(value: unknown, scope: MobileAccountAuthorityScope): AuthorityGraph {
    if (value === null) return { status: 'MISSING', principal: null };
    if (!isRecord(value)
        || value.id !== scope.principalId
        || value.companyId !== scope.companyId
        || !validSecurityVersion(value.securityVersion)
        || !validDate(value.updatedAt)
        || !isRecord(value.company)
        || value.company.id !== scope.companyId
        || !validDate(value.company.updatedAt)) {
        return { status: 'MALFORMED', principal: null };
    }

    const company = value.company;
    const subscription = company.subscription;
    const enrollment = company.selfServiceEnrollment;
    if (!isRecord(subscription)
        || !nonEmptyString(subscription.id)
        || subscription.companyId !== scope.companyId
        || !validSecurityVersion(subscription.version)
        || !validDate(subscription.updatedAt)) {
        return { status: subscription === null ? 'MISSING' : 'MALFORMED', principal: null };
    }
    if (enrollment !== null) {
        if (!isRecord(enrollment)
            || !nonEmptyString(enrollment.id)
            || enrollment.companyId !== scope.companyId
            || enrollment.subscriptionId !== subscription.id
            || !nonEmptyString(enrollment.ownerUserId)
            || !validDate(enrollment.updatedAt)
            || !isRecord(enrollment.ownerUser)
            || enrollment.ownerUser.id !== enrollment.ownerUserId
            || enrollment.ownerUser.companyId !== scope.companyId
            || !validSecurityVersion(enrollment.ownerUser.securityVersion)
            || !validDate(enrollment.ownerUser.updatedAt)) {
            return { status: 'MALFORMED', principal: null };
        }
    }
    const rank = value.rank;
    if ((value.rankId === null && rank !== null)
        || (value.rankId !== null && (
            !nonEmptyString(value.rankId)
            || !isRecord(rank)
            || rank.id !== value.rankId
            || !validDate(rank.updatedAt)
        ))) {
        return { status: 'MALFORMED', principal: null };
    }

    const principal = value as unknown as MobileAccountAuthorityPrincipal;
    try {
        buildUserAuthorizationVersion(principal);
    } catch {
        return { status: 'MALFORMED', principal: null };
    }
    return { status: 'SCOPED', principal };
}

async function readAuthoritySnapshot(
    db: MobileAccountAuthorityReadDb,
    scope: MobileAccountAuthorityScope,
): Promise<AuthoritySnapshot> {
    if (!authorityScopeIsValid(scope)) {
        throw new MobileApiError(403, 'MOBILE_ACCOUNT_ACCESS_RESTRICTED', 'Mobile account access is restricted');
    }
    const rows = await db.$queryRaw(Prisma.sql`
        WITH snapshot_clock AS MATERIALIZED (
            SELECT clock_timestamp() AS "databaseNow"
        ),
        authority AS MATERIALIZED (
            SELECT
                snapshot_clock."databaseNow" AS "authorityDatabaseNow",
                principal_user."id" AS "principalId",
                principal_user."companyId" AS "principalCompanyId",
                principal_user."email" AS "principalEmail",
                principal_user."passwordHash" AS "principalPasswordHash",
                principal_user."name" AS "principalName",
                principal_user."role" AS "principalRole",
                principal_user."invitedById" AS "principalInvitedById",
                principal_user."rankId" AS "principalRankId",
                principal_user."status" AS "principalStatus",
                principal_user."isActive" AS "principalIsActive",
                principal_user."securityVersion" AS "principalSecurityVersion",
                principal_user."emailVerified" AS "principalEmailVerified",
                principal_user."deletedAt" AS "principalDeletedAt",
                principal_user."mobileDeletionRequestedAt" AS "principalMobileDeletionRequestedAt",
                principal_user."createdAt" AS "principalCreatedAt",
                principal_user."updatedAt" AS "principalUpdatedAt",
                rank."id" AS "rankId",
                rank."name" AS "rankName",
                rank."level" AS "rankLevel",
                rank."maxManageableLevel" AS "rankMaxManageableLevel",
                rank."canManagePersonnel" AS "rankCanManagePersonnel",
                rank."permissions" AS "rankPermissions",
                rank."canApprove" AS "rankCanApprove",
                rank."canAssignPermissions" AS "rankCanAssignPermissions",
                rank."canCreateRanks" AS "rankCanCreateRanks",
                rank."updatedAt" AS "rankUpdatedAt",
                rank."department" AS "rankDepartment",
                company."id" AS "companyId",
                company."isActive" AS "companyIsActive",
                company."status" AS "companyStatus",
                company."subscriptionEndDate" AS "companySubscriptionEndDate",
                company."trialEndsAt" AS "companyTrialEndsAt",
                company."suspendedAt" AS "companySuspendedAt",
                company."subscriptionStartDate" AS "companySubscriptionStartDate",
                company."supportEmail" AS "companySupportEmail",
                company."supportUrl" AS "companySupportUrl",
                company."features" AS "companyFeatures",
                company."updatedAt" AS "companyUpdatedAt",
                subscription."id" AS "subscriptionId",
                subscription."companyId" AS "subscriptionCompanyId",
                subscription."status" AS "subscriptionStatus",
                subscription."source" AS "subscriptionSource",
                subscription."trialStartedAt" AS "subscriptionTrialStartedAt",
                subscription."trialEndsAt" AS "subscriptionTrialEndsAt",
                subscription."readOnlyEndsAt" AS "subscriptionReadOnlyEndsAt",
                subscription."currentPeriodEnd" AS "subscriptionCurrentPeriodEnd",
                subscription."canceledAt" AS "subscriptionCanceledAt",
                subscription."endedAt" AS "subscriptionEndedAt",
                subscription."version" AS "subscriptionVersion",
                subscription."updatedAt" AS "subscriptionUpdatedAt",
                enrollment."id" AS "enrollmentId",
                enrollment."companyId" AS "enrollmentCompanyId",
                enrollment."subscriptionId" AS "enrollmentSubscriptionId",
                enrollment."status" AS "enrollmentStatus",
                enrollment."ownerUserId" AS "enrollmentOwnerUserId",
                enrollment."verifiedAt" AS "enrollmentVerifiedAt",
                enrollment."reviewRequestedAt" AS "enrollmentReviewRequestedAt",
                enrollment."reviewedAt" AS "enrollmentReviewedAt",
                enrollment."reviewedByAdminId" AS "enrollmentReviewedByAdminId",
                enrollment."approvedTrialDays" AS "enrollmentApprovedTrialDays",
                enrollment."updatedAt" AS "enrollmentUpdatedAt",
                owner_user."id" AS "ownerId",
                owner_user."companyId" AS "ownerCompanyId",
                owner_user."securityVersion" AS "ownerSecurityVersion",
                owner_user."updatedAt" AS "ownerUpdatedAt"
            FROM snapshot_clock
            CROSS JOIN "users" AS principal_user
            JOIN "companies" AS company
              ON company."id" = principal_user."companyId"
            LEFT JOIN "ranks" AS rank
              ON rank."id" = principal_user."rankId"
             AND rank."companyId" = principal_user."companyId"
            LEFT JOIN "subscriptions" AS subscription
              ON subscription."companyId" = company."id"
            LEFT JOIN "self_service_enrollments" AS enrollment
              ON enrollment."companyId" = company."id"
             AND enrollment."subscriptionId" = subscription."id"
            LEFT JOIN "users" AS owner_user
              ON owner_user."id" = enrollment."ownerUserId"
             AND owner_user."companyId" = enrollment."companyId"
            WHERE principal_user."companyId" = ${scope.companyId}
              AND principal_user."id" = ${scope.principalId}
            LIMIT 1
        )
        SELECT snapshot_clock."databaseNow", authority.*
        FROM snapshot_clock
        LEFT JOIN authority ON TRUE
    `) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows)
        || rows.length !== 1
        || !isRecord(rows[0])
        || !validDate(rows[0].databaseNow)) {
        throw new Error('Mobile account authority snapshot is unavailable');
    }
    const value = principalFromSnapshotRow(rows[0]);
    return {
        databaseNow: rows[0].databaseNow,
        graph: parseGraph(value, scope),
    };
}

function topologyFor(graph: AuthorityGraph, scope: MobileAccountAuthorityScope): AuthorityTopology | null {
    const principal = graph.principal;
    const company = principal?.company;
    const subscription = company?.subscription;
    if (!principal || !company || !subscription) return null;
    const enrollment = company.selfServiceEnrollment;
    if (enrollment) {
        return {
            kind: 'ENROLLMENT',
            companyId: scope.companyId,
            principalId: scope.principalId,
            rankId: principal.rankId,
            subscriptionId: subscription.id,
            enrollmentId: enrollment.id,
            ownerId: enrollment.ownerUserId,
        };
    }
    return {
        kind: 'SUBSCRIPTION',
        companyId: scope.companyId,
        principalId: scope.principalId,
        rankId: principal.rankId,
        subscriptionId: subscription.id,
    };
}

function sameTopology(left: AuthorityTopology | null, right: AuthorityTopology | null): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function lockResultHasId(value: unknown, expectedId: string): boolean {
    return Array.isArray(value)
        && value.length === 1
        && isRecord(value[0])
        && value[0].id === expectedId;
}

async function lockTopology(db: MobileAccountAuthorityTransactionDb, topology: AuthorityTopology): Promise<boolean> {
    let rootLocked: boolean;
    if (topology.kind === 'ENROLLMENT') {
        const rows = await db.$queryRaw(Prisma.sql`
            SELECT enrollment."id"
            FROM "self_service_enrollments" AS enrollment
            JOIN "subscriptions" AS subscription
              ON subscription."id" = enrollment."subscriptionId"
             AND subscription."companyId" = enrollment."companyId"
            JOIN "companies" AS company
              ON company."id" = enrollment."companyId"
            JOIN "users" AS owner_user
              ON owner_user."id" = enrollment."ownerUserId"
             AND owner_user."companyId" = enrollment."companyId"
            JOIN "users" AS principal_user
              ON principal_user."companyId" = enrollment."companyId"
            WHERE enrollment."id" = ${topology.enrollmentId}
              AND enrollment."companyId" = ${topology.companyId}
              AND subscription."id" = ${topology.subscriptionId}
              AND owner_user."id" = ${topology.ownerId}
              AND principal_user."id" = ${topology.principalId}
            FOR UPDATE OF enrollment, subscription, company, owner_user, principal_user
        `);
        rootLocked = lockResultHasId(rows, topology.enrollmentId);
    } else {
        const rows = await db.$queryRaw(Prisma.sql`
            SELECT subscription."id"
            FROM "subscriptions" AS subscription
            JOIN "companies" AS company
              ON company."id" = subscription."companyId"
            JOIN "users" AS principal_user
              ON principal_user."companyId" = subscription."companyId"
            WHERE subscription."id" = ${topology.subscriptionId}
              AND subscription."companyId" = ${topology.companyId}
              AND principal_user."id" = ${topology.principalId}
              AND NOT EXISTS (
                  SELECT 1
                  FROM "self_service_enrollments" AS enrollment
                  WHERE enrollment."companyId" = subscription."companyId"
              )
            FOR UPDATE OF subscription, company, principal_user
        `);
        rootLocked = lockResultHasId(rows, topology.subscriptionId);
    }
    if (!rootLocked || topology.rankId === null) return rootLocked;

    const rankRows = await db.$queryRaw(Prisma.sql`
        SELECT rank."id"
        FROM "ranks" AS rank
        JOIN "users" AS principal_user
          ON principal_user."rankId" = rank."id"
         AND principal_user."companyId" = rank."companyId"
        WHERE rank."id" = ${topology.rankId}
          AND rank."companyId" = ${topology.companyId}
          AND principal_user."id" = ${topology.principalId}
        FOR UPDATE OF rank
    `);
    return lockResultHasId(rankRows, topology.rankId);
}

function revisionDate(value: unknown): string {
    return value instanceof Date && Number.isFinite(value.getTime())
        ? value.toISOString()
        : 'INVALID_DATE';
}

export function buildMobileAccountAccessRevisionPreimage(
    principal: MobileAccountAuthorityPrincipal | null,
    accountAccess: MobileAccountAccess,
    graphStatus: MobileAccountAuthority['graphStatus'] = principal ? 'SCOPED' : 'MISSING',
    requestedScope: MobileAccountAuthorityScope | null = principal
        ? { companyId: principal.companyId, principalId: principal.id }
        : null,
): string {
    const company = principal?.company;
    const subscription = company?.subscription;
    const enrollment = company?.selfServiceEnrollment;
    return JSON.stringify({
        graphStatus,
        scope: requestedScope,
        authorizationFingerprint: principal
            ? buildUserAuthorizationVersion(principal)
            : null,
        company: company ? {
            id: company.id,
            status: company.status,
            isActive: company.isActive,
            suspendedAt: company.suspendedAt ? revisionDate(company.suspendedAt) : null,
            subscriptionStartDate: company.subscriptionStartDate ? revisionDate(company.subscriptionStartDate) : null,
            subscriptionEndDate: company.subscriptionEndDate ? revisionDate(company.subscriptionEndDate) : null,
            trialEndsAt: company.trialEndsAt ? revisionDate(company.trialEndsAt) : null,
            updatedAt: revisionDate(company.updatedAt),
        } : null,
        subscription: subscription ? {
            id: subscription.id,
            companyId: subscription.companyId,
            status: subscription.status,
            source: subscription.source,
            version: subscription.version,
            trialStartedAt: subscription.trialStartedAt ? revisionDate(subscription.trialStartedAt) : null,
            trialEndsAt: subscription.trialEndsAt ? revisionDate(subscription.trialEndsAt) : null,
            readOnlyEndsAt: subscription.readOnlyEndsAt ? revisionDate(subscription.readOnlyEndsAt) : null,
            currentPeriodEnd: subscription.currentPeriodEnd ? revisionDate(subscription.currentPeriodEnd) : null,
            canceledAt: subscription.canceledAt ? revisionDate(subscription.canceledAt) : null,
            endedAt: subscription.endedAt ? revisionDate(subscription.endedAt) : null,
            updatedAt: revisionDate(subscription.updatedAt),
        } : null,
        enrollment: enrollment ? {
            id: enrollment.id,
            companyId: enrollment.companyId,
            subscriptionId: enrollment.subscriptionId,
            ownerUserId: enrollment.ownerUserId,
            status: enrollment.status,
            ownerIsPrincipal: enrollment.ownerUserId === principal?.id,
            verifiedAt: enrollment.verifiedAt ? revisionDate(enrollment.verifiedAt) : null,
            reviewRequestedAt: enrollment.reviewRequestedAt ? revisionDate(enrollment.reviewRequestedAt) : null,
            reviewedAt: enrollment.reviewedAt ? revisionDate(enrollment.reviewedAt) : null,
            reviewedByAdminPresent: enrollment.reviewedByAdminId !== null,
            approvedTrialDays: enrollment.approvedTrialDays,
            updatedAt: revisionDate(enrollment.updatedAt),
        } : null,
        owner: enrollment ? {
            id: enrollment.ownerUser.id,
            companyId: enrollment.ownerUser.companyId,
            securityVersion: enrollment.ownerUser.securityVersion,
            updatedAt: revisionDate(enrollment.ownerUser.updatedAt),
        } : null,
        principal: principal ? {
            id: principal.id,
            companyId: principal.companyId,
            status: principal.status,
            role: principal.role,
            isInvited: principal.invitedById !== null,
            passwordPresent: typeof principal.passwordHash === 'string' && principal.passwordHash.length > 0,
            createdAt: revisionDate(principal.createdAt),
            isActive: principal.isActive,
            emailVerified: principal.emailVerified,
            deletedAt: principal.deletedAt ? revisionDate(principal.deletedAt) : null,
            mobileDeletionRequestedAt: principal.mobileDeletionRequestedAt
                ? revisionDate(principal.mobileDeletionRequestedAt)
                : null,
            securityVersion: principal.securityVersion,
            updatedAt: revisionDate(principal.updatedAt),
        } : null,
        accountAccess: {
            state: accountAccess.state,
            mode: accountAccess.mode,
            dates: accountAccess.dates,
            checkoutEnabled: accountAccess.checkoutEnabled,
        },
    });
}

function finalizeAuthority(
    graph: AuthorityGraph,
    databaseNow: Date,
    scope: MobileAccountAuthorityScope,
): MobileAccountAuthority {
    const principal = graph.principal;
    const accountAccess = principal
        ? classifyMobileAccountAccess({
            now: databaseNow,
            subscription: principal.company?.subscription ?? null,
            enrollment: principal.company?.selfServiceEnrollment ?? null,
            company: principal.company ?? null,
            user: principal,
        })
        : classifyMobileAccountAccess({ now: databaseNow, ...SANITIZED_BLOCKED_INPUT });
    const accountAccessRevision = crypto.createHash('sha256').update(
        buildMobileAccountAccessRevisionPreimage(principal, accountAccess, graph.status, scope),
    ).digest('hex');
    return {
        accountAccess,
        accountAccessRevision,
        databaseNow,
        graphStatus: graph.status,
        principal,
    };
}

export async function readMobileAccountAuthority(
    db: MobileAccountAuthorityReadDb,
    scope: MobileAccountAuthorityScope,
): Promise<MobileAccountAuthority> {
    const snapshot = await readAuthoritySnapshot(db, scope);
    return finalizeAuthority(snapshot.graph, snapshot.databaseNow, scope);
}

export async function lockMobileAccountAuthority(
    db: MobileAccountAuthorityTransactionDb,
    scope: MobileAccountAuthorityScope,
): Promise<MobileAccountAuthority> {
    let snapshot = await readAuthoritySnapshot(db, scope);
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const topology = topologyFor(snapshot.graph, scope);
        if (!topology) {
            return finalizeAuthority(snapshot.graph, snapshot.databaseNow, scope);
        }
        const locked = await lockTopology(db, topology);
        const reread = await readAuthoritySnapshot(db, scope);
        const rereadTopology = topologyFor(reread.graph, scope);
        if (locked && sameTopology(topology, rereadTopology)) {
            return finalizeAuthority(reread.graph, reread.databaseNow, scope);
        }
        snapshot = reread;
    }
    throw new MobileApiError(
        403,
        'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        'Mobile account access is restricted',
    );
}

export async function assertMobileDomainMutationAllowed(
    db: MobileAccountAuthorityTransactionDb,
    scope: MobileAccountAuthorityScope,
): Promise<MobileAccountAuthority> {
    const authority = await lockMobileAccountAuthority(db, scope);
    if (authority.graphStatus !== 'SCOPED' || authority.accountAccess.mode === 'BLOCKED') {
        throw new MobileApiError(
            403,
            'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            'Mobile account access is restricted',
        );
    }
    if (authority.accountAccess.mode === 'READ_ONLY') {
        throw new MobileApiError(
            403,
            'MOBILE_ACCOUNT_READ_ONLY',
            'Mobile account is read only',
        );
    }
    return authority;
}
