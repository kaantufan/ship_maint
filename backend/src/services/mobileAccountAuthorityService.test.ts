import { describe, expect, it, vi } from 'vitest';
import { type TenantPrismaClient } from '../config/tenantPrisma';
import { buildUserAuthorizationVersion } from '../utils/userAuthorizationVersion';
import { MobileApiError } from './mobileApiError';
import { toMobileWireAuthzVersion } from './mobileTokenService';
import {
    assertMobileDomainMutationAllowed,
    buildMobileAccountAccessRevisionPreimage,
    lockMobileAccountAuthority,
    readMobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const PRINCIPAL_ID = '00000000-0000-4000-8000-000000000002';
const OWNER_ID = '00000000-0000-4000-8000-000000000003';
const SUBSCRIPTION_ID = '00000000-0000-4000-8000-000000000004';
const ENROLLMENT_ID = '00000000-0000-4000-8000-000000000005';
const RANK_ID = '00000000-0000-4000-8000-000000000006';
const DATABASE_NOW = new Date('2026-08-26T12:00:00.000Z');
const UPDATED_AT = new Date('2026-08-01T00:00:00.000Z');
const TRIAL_STARTED_AT = new Date('2026-08-01T00:00:00.000Z');
const TRIAL_ENDS_AT = new Date('2026-08-31T00:00:00.000Z');

function principal(overrides: Record<string, unknown> = {}): MobileAccountAuthorityPrincipal {
    return {
        id: PRINCIPAL_ID,
        companyId: COMPANY_ID,
        email: 'invited@example.com',
        passwordHash: 'hash',
        name: 'Invited Principal',
        role: 'TECHNICIAN',
        invitedById: OWNER_ID,
        rankId: null,
        status: 'APPROVED',
        isActive: true,
        securityVersion: 7,
        emailVerified: true,
        deletedAt: null,
        mobileDeletionRequestedAt: null,
        createdAt: UPDATED_AT,
        updatedAt: UPDATED_AT,
        rank: null,
        company: {
            id: COMPANY_ID,
            isActive: true,
            status: 'trial',
            suspendedAt: null,
            subscriptionStartDate: TRIAL_STARTED_AT,
            subscriptionEndDate: TRIAL_ENDS_AT,
            trialEndsAt: TRIAL_ENDS_AT,
            supportEmail: 'support@neryth.com',
            supportUrl: 'https://app.neryth.com/support',
            features: {},
            updatedAt: UPDATED_AT,
            subscription: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'TRIALING',
                source: 'SELF_SERVICE',
                trialStartedAt: TRIAL_STARTED_AT,
                trialEndsAt: TRIAL_ENDS_AT,
                readOnlyEndsAt: null,
                currentPeriodEnd: TRIAL_ENDS_AT,
                canceledAt: null,
                endedAt: null,
                version: 3,
                updatedAt: UPDATED_AT,
            },
            selfServiceEnrollment: {
                id: ENROLLMENT_ID,
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                status: 'APPROVED',
                ownerUserId: OWNER_ID,
                verifiedAt: TRIAL_STARTED_AT,
                reviewRequestedAt: TRIAL_STARTED_AT,
                reviewedAt: TRIAL_STARTED_AT,
                reviewedByAdminId: 'admin-1',
                approvedTrialDays: 30,
                updatedAt: UPDATED_AT,
                ownerUser: {
                    id: OWNER_ID,
                    companyId: COMPANY_ID,
                    securityVersion: 11,
                    updatedAt: UPDATED_AT,
                },
            },
        },
        ...overrides,
    } as MobileAccountAuthorityPrincipal;
}

function subscriptionOf(value: MobileAccountAuthorityPrincipal) {
    const subscription = value.company.subscription;
    if (!subscription) throw new Error('test fixture requires a subscription');
    return subscription;
}

function enrollmentOf(value: MobileAccountAuthorityPrincipal) {
    const enrollment = value.company.selfServiceEnrollment;
    if (!enrollment) throw new Error('test fixture requires an enrollment');
    return enrollment;
}

function rankedPrincipal(collisionIndex = 5769): MobileAccountAuthorityPrincipal {
    const value = principal();
    value.rankId = RANK_ID;
    value.rank = {
        id: RANK_ID,
        name: 'Engineering Watch',
        level: 3,
        maxManageableLevel: 5,
        canManagePersonnel: true,
        permissions: ['WORK_ORDER_READ', `COLLISION_${collisionIndex}`],
        canApprove: false,
        canAssignPermissions: false,
        canCreateRanks: false,
        updatedAt: UPDATED_AT,
        department: 'TECHNICAL',
    };
    return value;
}

function rankOf(value: MobileAccountAuthorityPrincipal) {
    if (!value.rank) throw new Error('test fixture requires a rank');
    return value.rank;
}

function queryText(query: unknown): string {
    const sql = query as { strings?: string[] };
    return sql.strings?.join(' ') ?? '';
}

function queryValues(query: unknown): unknown[] {
    const sql = query as { values?: unknown[] };
    return sql.values ?? [];
}

function snapshotRow(value: unknown, databaseNow: Date): Record<string, unknown> {
    const principalValue = value && typeof value === 'object'
        ? value as Partial<MobileAccountAuthorityPrincipal>
        : null;
    const company = principalValue?.company;
    const subscription = company?.subscription;
    const enrollment = company?.selfServiceEnrollment;
    const owner = enrollment?.ownerUser;
    const rank = principalValue?.rank;
    return {
        databaseNow,
        principalId: principalValue?.id ?? null,
        principalCompanyId: principalValue?.companyId ?? null,
        principalEmail: principalValue?.email ?? null,
        principalPasswordHash: principalValue?.passwordHash ?? null,
        principalName: principalValue?.name ?? null,
        principalRole: principalValue?.role ?? null,
        principalInvitedById: principalValue?.invitedById ?? null,
        principalRankId: principalValue?.rankId ?? null,
        principalStatus: principalValue?.status ?? null,
        principalIsActive: principalValue?.isActive ?? null,
        principalSecurityVersion: principalValue?.securityVersion ?? null,
        principalEmailVerified: principalValue?.emailVerified ?? null,
        principalDeletedAt: principalValue?.deletedAt ?? null,
        principalMobileDeletionRequestedAt: principalValue?.mobileDeletionRequestedAt ?? null,
        principalCreatedAt: principalValue?.createdAt ?? null,
        principalUpdatedAt: principalValue?.updatedAt ?? null,
        rankId: rank?.id ?? null,
        rankName: rank?.name ?? null,
        rankLevel: rank?.level ?? null,
        rankMaxManageableLevel: rank?.maxManageableLevel ?? null,
        rankCanManagePersonnel: rank?.canManagePersonnel ?? null,
        rankPermissions: rank?.permissions ?? null,
        rankCanApprove: rank?.canApprove ?? null,
        rankCanAssignPermissions: rank?.canAssignPermissions ?? null,
        rankCanCreateRanks: rank?.canCreateRanks ?? null,
        rankUpdatedAt: rank?.updatedAt ?? null,
        rankDepartment: rank?.department ?? null,
        companyId: company?.id ?? null,
        companyIsActive: company?.isActive ?? null,
        companyStatus: company?.status ?? null,
        companySubscriptionEndDate: company?.subscriptionEndDate ?? null,
        companyTrialEndsAt: company?.trialEndsAt ?? null,
        companySuspendedAt: company?.suspendedAt ?? null,
        companySubscriptionStartDate: company?.subscriptionStartDate ?? null,
        companySupportEmail: company?.supportEmail ?? null,
        companySupportUrl: company?.supportUrl ?? null,
        companyFeatures: company?.features ?? null,
        companyUpdatedAt: company?.updatedAt ?? null,
        subscriptionId: subscription?.id ?? null,
        subscriptionCompanyId: subscription?.companyId ?? null,
        subscriptionStatus: subscription?.status ?? null,
        subscriptionSource: subscription?.source ?? null,
        subscriptionTrialStartedAt: subscription?.trialStartedAt ?? null,
        subscriptionTrialEndsAt: subscription?.trialEndsAt ?? null,
        subscriptionReadOnlyEndsAt: subscription?.readOnlyEndsAt ?? null,
        subscriptionCurrentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        subscriptionCanceledAt: subscription?.canceledAt ?? null,
        subscriptionEndedAt: subscription?.endedAt ?? null,
        subscriptionVersion: subscription?.version ?? null,
        subscriptionUpdatedAt: subscription?.updatedAt ?? null,
        enrollmentId: enrollment?.id ?? null,
        enrollmentCompanyId: enrollment?.companyId ?? null,
        enrollmentSubscriptionId: enrollment?.subscriptionId ?? null,
        enrollmentStatus: enrollment?.status ?? null,
        enrollmentOwnerUserId: enrollment?.ownerUserId ?? null,
        enrollmentVerifiedAt: enrollment?.verifiedAt ?? null,
        enrollmentReviewRequestedAt: enrollment?.reviewRequestedAt ?? null,
        enrollmentReviewedAt: enrollment?.reviewedAt ?? null,
        enrollmentReviewedByAdminId: enrollment?.reviewedByAdminId ?? null,
        enrollmentApprovedTrialDays: enrollment?.approvedTrialDays ?? null,
        enrollmentUpdatedAt: enrollment?.updatedAt ?? null,
        ownerId: owner?.id ?? null,
        ownerCompanyId: owner?.companyId ?? null,
        ownerSecurityVersion: owner?.securityVersion ?? null,
        ownerUpdatedAt: owner?.updatedAt ?? null,
    };
}

function database(
    rows: unknown[],
    options: { databaseNow?: Date; lockRows?: Array<Array<{ id: string }>> } = {},
) {
    const snapshotRows = [...rows];
    const fallbackSnapshot = rows.at(-1) ?? null;
    const lockRows = [...(options.lockRows ?? [])];
    const $queryRaw = vi.fn(async (query: unknown) => {
        if (queryText(query).includes('snapshot_clock AS MATERIALIZED')) {
            const graph = snapshotRows.length > 0 ? snapshotRows.shift() : fallbackSnapshot;
            return [snapshotRow(graph, options.databaseNow ?? DATABASE_NOW)];
        }
        if (queryText(query).includes('FROM "ranks" AS rank')) {
            return [{ id: queryValues(query)[0] }];
        }
        return lockRows.shift() ?? [{ id: ENROLLMENT_ID }];
    });
    return { $queryRaw };
}

describe('mobile account authority', () => {
    it('reads the graph and database clock from one scoped SQL statement', async () => {
        const db = database([principal()]);

        await readMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        expect(db.$queryRaw).toHaveBeenCalledOnce();
        const sql = queryText(db.$queryRaw.mock.calls[0]?.[0]);
        expect(sql).toContain('clock_timestamp()');
        expect(sql).toMatch(/WITH snapshot_clock AS MATERIALIZED[\s\S]*CROSS JOIN "users" AS principal_user[\s\S]*JOIN "companies" AS company/);
        expect(sql).toContain('principal_user."companyId"');
    });

    it('reads one explicitly scoped graph, classifies the invited principal and binds database time to that snapshot', async () => {
        const graph = principal();
        const db = database([graph]);

        const authority = await readMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        expect(authority.principal?.id).toBe(PRINCIPAL_ID);
        expect(authority.accountAccess).toMatchObject({ state: 'TRIAL', mode: 'FULL' });
        expect(authority.databaseNow).toEqual(DATABASE_NOW);
        expect(authority.accountAccessRevision).toMatch(/^[a-f0-9]{64}$/);
        expect(queryText(db.$queryRaw.mock.calls[0]?.[0])).toContain('clock_timestamp()');
        expect(queryValues(db.$queryRaw.mock.calls[0]?.[0])).toStrictEqual([COMPANY_ID, PRINCIPAL_ID]);
    });

    it('fails closed without leaking a principal when any company, subscription, enrollment or owner scope is crossed', async () => {
        const hostile = principal();
        enrollmentOf(hostile).ownerUser.companyId = 'foreign-company';
        const db = database([hostile]);

        await expect(readMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).resolves.toMatchObject({
            principal: null,
            graphStatus: 'MALFORMED',
            accountAccess: { state: 'SUSPENDED', mode: 'BLOCKED' },
        });
    });

    it('fails closed when revision metadata is missing or malformed', async () => {
        const malformed = principal();
        subscriptionOf(malformed).version = 0;

        await expect(readMobileAccountAuthority(database([malformed]), {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).resolves.toMatchObject({
            principal: null,
            graphStatus: 'MALFORMED',
            accountAccess: { mode: 'BLOCKED' },
        });
    });

    it('fails closed when the projected rank does not exactly match the principal assignment', async () => {
        const malformed = rankedPrincipal();
        rankOf(malformed).id = 'foreign-rank';

        await expect(readMobileAccountAuthority(database([malformed]), {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).resolves.toMatchObject({
            principal: null,
            graphStatus: 'MALFORMED',
            accountAccess: { mode: 'BLOCKED' },
        });
    });

    it('derives time-bound access only from clock_timestamp even when the application clock is hostile', async () => {
        const graph = principal();
        const subscription = subscriptionOf(graph);
        graph.company.status = 'past_due';
        graph.company.subscriptionStartDate = null;
        graph.company.subscriptionEndDate = new Date('2026-08-20T00:00:00.000Z');
        graph.company.trialEndsAt = null;
        subscription.status = 'PAST_DUE';
        subscription.source = 'ADMIN';
        subscription.trialStartedAt = null;
        subscription.trialEndsAt = null;
        subscription.currentPeriodEnd = new Date('2026-08-20T00:00:00.000Z');
        subscription.readOnlyEndsAt = new Date('2026-08-27T00:00:00.000Z');
        graph.company.selfServiceEnrollment = null as never;
        const db = database([graph], { databaseNow: DATABASE_NOW });

        const authority = await readMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        expect(authority.accountAccess).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
    });

    it('keeps a revision stable for an identical graph, changes it for row versions, and changes it across an access boundary', async () => {
        const graph = principal();
        const subscription = subscriptionOf(graph);
        graph.company.status = 'past_due';
        graph.company.subscriptionStartDate = null;
        graph.company.subscriptionEndDate = new Date('2026-08-20T00:00:00.000Z');
        graph.company.trialEndsAt = null;
        subscription.status = 'PAST_DUE';
        subscription.source = 'ADMIN';
        subscription.trialStartedAt = null;
        subscription.trialEndsAt = null;
        subscription.currentPeriodEnd = new Date('2026-08-20T00:00:00.000Z');
        subscription.readOnlyEndsAt = new Date('2026-08-27T00:00:00.000Z');
        graph.company.selfServiceEnrollment = null as never;
        const scope = { companyId: COMPANY_ID, principalId: PRINCIPAL_ID };

        const first = await readMobileAccountAuthority(database([graph]), scope);
        const identical = await readMobileAccountAuthority(database([structuredClone(graph)]), scope);
        const versionChangedGraph = structuredClone(graph);
        subscriptionOf(versionChangedGraph).version += 1;
        const versionChanged = await readMobileAccountAuthority(database([versionChangedGraph]), scope);
        const boundary = await readMobileAccountAuthority(database([structuredClone(graph)], {
            databaseNow: new Date('2026-08-27T00:00:00.000Z'),
        }), scope);

        expect(identical.accountAccessRevision).toBe(first.accountAccessRevision);
        expect(versionChanged.accountAccessRevision).not.toBe(first.accountAccessRevision);
        expect(boundary.accountAccess).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
        expect(boundary.accountAccessRevision).not.toBe(first.accountAccessRevision);
    });

    it('binds credential authority without materializing PII or support presentation in the revision preimage', async () => {
        const baselineGraph = principal();
        const scope = { companyId: COMPANY_ID, principalId: PRINCIPAL_ID };
        const baseline = await readMobileAccountAuthority(database([baselineGraph]), scope);
        const stableChanges = [
            { name: 'PII Sentinel Name' },
        ];
        for (const change of stableChanges) {
            const changed = structuredClone(baselineGraph);
            Object.assign(changed, change);
            const authority = await readMobileAccountAuthority(database([changed]), scope);
            expect(authority.accountAccessRevision).toBe(baseline.accountAccessRevision);
        }
        const supportChanged = structuredClone(baselineGraph);
        supportChanged.company.supportEmail = 'pii-support-sentinel@example.test';
        supportChanged.company.supportUrl = 'https://pii-support-sentinel.example.test/private';
        const supportAuthority = await readMobileAccountAuthority(database([supportChanged]), scope);
        expect(supportAuthority.accountAccessRevision).toBe(baseline.accountAccessRevision);

        const relevantChanges = [
            { email: 'pii-sentinel@example.test' },
            { passwordHash: 'another-non-empty-secret' },
            { role: 'VIEWER' },
            { invitedById: null },
            { createdAt: new Date('2026-07-31T23:59:59.000Z') },
            { passwordHash: '' },
        ];
        for (const change of relevantChanges) {
            const changed = structuredClone(baselineGraph);
            Object.assign(changed, change);
            const authority = await readMobileAccountAuthority(database([changed]), scope);
            expect(authority.accountAccessRevision).not.toBe(baseline.accountAccessRevision);
        }

        const preimageGraph = structuredClone(baselineGraph);
        preimageGraph.invitedById = 'private-inviter-id-sentinel';
        const preimage = buildMobileAccountAccessRevisionPreimage(preimageGraph, baseline.accountAccess);
        expect(preimage).not.toContain(preimageGraph.email);
        expect(preimage).not.toContain(preimageGraph.name);
        expect(preimage).not.toContain(preimageGraph.passwordHash);
        expect(preimage).not.toContain(preimageGraph.invitedById);
        expect(preimage).not.toContain(preimageGraph.company.supportEmail!);
        expect(preimage).not.toContain(preimageGraph.company.supportUrl!);
    });

    it('changes the canonical revision preimage for every classifier and authority semantic', async () => {
        const graph = rankedPrincipal();
        const access = (await readMobileAccountAuthority(database([graph]), {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).accountAccess;
        const baseline = buildMobileAccountAccessRevisionPreimage(graph, access);
        const changedAt = new Date('2026-08-02T00:00:00.000Z');
        const mutations: Array<[
            string,
            (candidate: MobileAccountAuthorityPrincipal) => void,
        ]> = [
            ['principal id', (candidate) => { candidate.id = 'principal-changed'; }],
            ['principal company scope', (candidate) => { candidate.companyId = 'company-changed'; }],
            ['principal status', (candidate) => { candidate.status = 'REJECTED'; }],
            ['principal email', (candidate) => { candidate.email = 'changed@example.test'; }],
            ['principal role', (candidate) => { candidate.role = 'VIEWER'; }],
            ['principal invited state', (candidate) => { candidate.invitedById = null; }],
            ['principal password presence', (candidate) => { candidate.passwordHash = ''; }],
            ['principal email verification', (candidate) => { candidate.emailVerified = false; }],
            ['principal creation time', (candidate) => { candidate.createdAt = changedAt; }],
            ['principal active state', (candidate) => { candidate.isActive = false; }],
            ['principal deletion time', (candidate) => { candidate.deletedAt = changedAt; }],
            ['principal mobile deletion time', (candidate) => { candidate.mobileDeletionRequestedAt = changedAt; }],
            ['principal security version', (candidate) => { candidate.securityVersion += 1; }],
            ['principal update version', (candidate) => { candidate.updatedAt = changedAt; }],
            ['rank assignment', (candidate) => { candidate.rankId = 'rank-changed'; }],
            ['rank id', (candidate) => { rankOf(candidate).id = 'rank-changed'; }],
            ['rank level', (candidate) => { rankOf(candidate).level += 1; }],
            ['rank maximum level', (candidate) => { rankOf(candidate).maxManageableLevel = 4; }],
            ['rank personnel policy', (candidate) => { rankOf(candidate).canManagePersonnel = false; }],
            ['rank permissions', (candidate) => { rankOf(candidate).permissions = ['WORK_ORDER_READ']; }],
            ['rank approval policy', (candidate) => { rankOf(candidate).canApprove = true; }],
            ['rank assignment policy', (candidate) => { rankOf(candidate).canAssignPermissions = true; }],
            ['rank creation policy', (candidate) => { rankOf(candidate).canCreateRanks = true; }],
            ['rank update version', (candidate) => { rankOf(candidate).updatedAt = changedAt; }],
            ['company id', (candidate) => { candidate.company.id = 'company-changed'; }],
            ['company active state', (candidate) => { candidate.company.isActive = false; }],
            ['company status', (candidate) => { candidate.company.status = 'suspended'; }],
            ['company suspension time', (candidate) => { candidate.company.suspendedAt = changedAt; }],
            ['company subscription start', (candidate) => { candidate.company.subscriptionStartDate = changedAt; }],
            ['company subscription end', (candidate) => { candidate.company.subscriptionEndDate = changedAt; }],
            ['company trial end', (candidate) => { candidate.company.trialEndsAt = changedAt; }],
            ['company update version', (candidate) => { candidate.company.updatedAt = changedAt; }],
            ['subscription id', (candidate) => { subscriptionOf(candidate).id = 'subscription-changed'; }],
            ['subscription company scope', (candidate) => { subscriptionOf(candidate).companyId = 'company-changed'; }],
            ['subscription status', (candidate) => { subscriptionOf(candidate).status = 'SUSPENDED'; }],
            ['subscription source', (candidate) => { subscriptionOf(candidate).source = 'ADMIN'; }],
            ['trial start', (candidate) => { subscriptionOf(candidate).trialStartedAt = changedAt; }],
            ['trial end', (candidate) => { subscriptionOf(candidate).trialEndsAt = changedAt; }],
            ['read-only end', (candidate) => { subscriptionOf(candidate).readOnlyEndsAt = changedAt; }],
            ['current period end', (candidate) => { subscriptionOf(candidate).currentPeriodEnd = changedAt; }],
            ['canceled time', (candidate) => { subscriptionOf(candidate).canceledAt = changedAt; }],
            ['ended time', (candidate) => { subscriptionOf(candidate).endedAt = changedAt; }],
            ['subscription version', (candidate) => { subscriptionOf(candidate).version += 1; }],
            ['subscription update version', (candidate) => { subscriptionOf(candidate).updatedAt = changedAt; }],
            ['enrollment id', (candidate) => { enrollmentOf(candidate).id = 'enrollment-changed'; }],
            ['enrollment company scope', (candidate) => { enrollmentOf(candidate).companyId = 'company-changed'; }],
            ['enrollment subscription scope', (candidate) => { enrollmentOf(candidate).subscriptionId = 'subscription-changed'; }],
            ['enrollment owner scope', (candidate) => { enrollmentOf(candidate).ownerUserId = candidate.id; }],
            ['enrollment status', (candidate) => { enrollmentOf(candidate).status = 'REJECTED'; }],
            ['enrollment verification', (candidate) => { enrollmentOf(candidate).verifiedAt = changedAt; }],
            ['enrollment review request', (candidate) => { enrollmentOf(candidate).reviewRequestedAt = changedAt; }],
            ['enrollment review time', (candidate) => { enrollmentOf(candidate).reviewedAt = changedAt; }],
            ['enrollment reviewer presence', (candidate) => { enrollmentOf(candidate).reviewedByAdminId = null; }],
            ['approved trial days', (candidate) => { enrollmentOf(candidate).approvedTrialDays = 29; }],
            ['enrollment update version', (candidate) => { enrollmentOf(candidate).updatedAt = changedAt; }],
            ['owner id', (candidate) => { enrollmentOf(candidate).ownerUser.id = 'owner-changed'; }],
            ['owner company scope', (candidate) => { enrollmentOf(candidate).ownerUser.companyId = 'company-changed'; }],
            ['owner security version', (candidate) => { enrollmentOf(candidate).ownerUser.securityVersion += 1; }],
            ['owner update version', (candidate) => { enrollmentOf(candidate).ownerUser.updatedAt = changedAt; }],
        ];

        for (const [label, mutate] of mutations) {
            const candidate = structuredClone(graph);
            mutate(candidate);
            expect(
                buildMobileAccountAccessRevisionPreimage(candidate, access),
                label,
            ).not.toBe(baseline);
        }

        const rawIdentityOnly = structuredClone(graph);
        enrollmentOf(rawIdentityOnly).reviewedByAdminId = 'another-private-reviewer-id';
        expect(buildMobileAccountAccessRevisionPreimage(rawIdentityOnly, access)).toBe(baseline);
    });

    it('keeps the full authorization fingerprint in the account revision when two fingerprints collide on the 31-bit wire value', async () => {
        const firstGraph = rankedPrincipal(5769);
        const secondGraph = rankedPrincipal(104949);
        const firstFingerprint = buildUserAuthorizationVersion(firstGraph);
        const secondFingerprint = buildUserAuthorizationVersion(secondGraph);
        const scope = { companyId: COMPANY_ID, principalId: PRINCIPAL_ID };

        expect(firstFingerprint).toBe('v2:105198eef5ccd8337d91ed022cc3bf85f94e0d634b649f0b853b3da45cabbb48');
        expect(secondFingerprint).toBe('v2:905198eeb3fba6b21fe21460e76dbb4f59d0fa9b35e9aa6a28b0d83edf44899b');
        expect(toMobileWireAuthzVersion(firstFingerprint)).toBe(273783022);
        expect(toMobileWireAuthzVersion(secondFingerprint)).toBe(273783022);

        const first = await readMobileAccountAuthority(database([firstGraph]), scope);
        const second = await readMobileAccountAuthority(database([secondGraph]), scope);
        expect(second.accountAccessRevision).not.toBe(first.accountAccessRevision);
    });

    it('changes the live account revision for role, security epoch, and every projected rank policy field', async () => {
        const graph = rankedPrincipal();
        const scope = { companyId: COMPANY_ID, principalId: PRINCIPAL_ID };
        const baseline = await readMobileAccountAuthority(database([graph]), scope);
        const changedAt = new Date('2026-08-02T00:00:00.000Z');
        const mutations: Array<(candidate: MobileAccountAuthorityPrincipal) => void> = [
            (candidate) => { candidate.role = 'VIEWER'; },
            (candidate) => { candidate.securityVersion += 1; },
            (candidate) => { rankOf(candidate).level += 1; },
            (candidate) => { rankOf(candidate).maxManageableLevel = 4; },
            (candidate) => { rankOf(candidate).canManagePersonnel = false; },
            (candidate) => { rankOf(candidate).permissions = ['WORK_ORDER_READ']; },
            (candidate) => { rankOf(candidate).canApprove = true; },
            (candidate) => { rankOf(candidate).canAssignPermissions = true; },
            (candidate) => { rankOf(candidate).canCreateRanks = true; },
            (candidate) => { rankOf(candidate).updatedAt = changedAt; },
        ];

        for (const mutate of mutations) {
            const candidate = structuredClone(graph);
            mutate(candidate);
            const authority = await readMobileAccountAuthority(database([candidate]), scope);
            expect(authority.accountAccessRevision).not.toBe(baseline.accountAccessRevision);
        }
    });

    it('locks enrollment, subscription, company, owner and principal in lifecycle order with exact tenant predicates', async () => {
        const db = database([principal(), principal()]);

        const authority = await lockMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        expect(authority.accountAccess.mode).toBe('FULL');
        const lockQuery = db.$queryRaw.mock.calls.find(([query]) => queryText(query).includes('FOR UPDATE'))?.[0];
        const sql = queryText(lockQuery);
        expect(sql).toMatch(/FROM "self_service_enrollments" AS enrollment[\s\S]*JOIN "subscriptions" AS subscription[\s\S]*JOIN "companies" AS company[\s\S]*JOIN "users" AS owner_user[\s\S]*JOIN "users" AS principal_user/);
        expect(sql).toContain('FOR UPDATE OF enrollment, subscription, company, owner_user, principal_user');
        expect(queryValues(lockQuery)).toStrictEqual([
            ENROLLMENT_ID, COMPANY_ID, SUBSCRIPTION_ID, OWNER_ID, PRINCIPAL_ID,
        ]);
    });

    it('locks the exact assigned rank after the principal topology before accepting its authorization semantics', async () => {
        const graph = rankedPrincipal();
        const db = database([graph, structuredClone(graph)]);

        await lockMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        const lockQueries = db.$queryRaw.mock.calls
            .map(([query]) => query)
            .filter((query) => queryText(query).includes('FOR UPDATE'));
        expect(lockQueries).toHaveLength(2);
        expect(queryText(lockQueries[0])).toContain('FOR UPDATE OF enrollment, subscription, company, owner_user, principal_user');
        expect(queryText(lockQueries[1])).toMatch(/FROM "ranks" AS rank[\s\S]*JOIN "users" AS principal_user/);
        expect(queryText(lockQueries[1])).toContain('FOR UPDATE OF rank');
        expect(queryValues(lockQueries[1])).toStrictEqual([RANK_ID, COMPANY_ID, PRINCIPAL_ID]);
    });

    it('uses the no-enrollment subscription-company-principal topology and detects none-to-enrollment races', async () => {
        const withoutEnrollment = principal();
        withoutEnrollment.company.status = 'active';
        withoutEnrollment.company.subscriptionStartDate = null;
        withoutEnrollment.company.subscriptionEndDate = null;
        withoutEnrollment.company.trialEndsAt = null;
        withoutEnrollment.company.subscription = {
            ...subscriptionOf(withoutEnrollment),
            status: 'ACTIVE',
            source: 'ADMIN',
            trialStartedAt: null,
            trialEndsAt: null,
            currentPeriodEnd: null,
        };
        withoutEnrollment.company.selfServiceEnrollment = null as never;
        const racedEnrollment = principal();
        const db = database(
            [withoutEnrollment, racedEnrollment, racedEnrollment],
            { lockRows: [[{ id: SUBSCRIPTION_ID }], [{ id: ENROLLMENT_ID }]] },
        );

        const authority = await lockMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        expect(authority.accountAccess.state).toBe('TRIAL');
        const lockQueries = db.$queryRaw.mock.calls
            .map(([query]) => query)
            .filter((query) => queryText(query).includes('FOR UPDATE'));
        expect(lockQueries).toHaveLength(2);
        expect(queryText(lockQueries[0])).toMatch(/FROM "subscriptions" AS subscription[\s\S]*JOIN "companies" AS company[\s\S]*JOIN "users" AS principal_user/);
        expect(queryText(lockQueries[0])).toContain('NOT EXISTS');
        expect(queryText(lockQueries[0])).toContain('FOR UPDATE OF subscription, company, principal_user');
        expect(queryText(lockQueries[0])).not.toContain('owner_user');
        expect(queryValues(lockQueries[0])).toStrictEqual([
            SUBSCRIPTION_ID, COMPANY_ID, PRINCIPAL_ID,
        ]);
        expect(queryText(lockQueries[1])).toContain('FOR UPDATE OF enrollment, subscription, company, owner_user, principal_user');
    });

    it('fails closed after two unstable topology attempts', async () => {
        const withEnrollment = principal();
        const withoutEnrollment = principal();
        withoutEnrollment.company.selfServiceEnrollment = null as never;
        const db = database(
            [withEnrollment, withoutEnrollment, withEnrollment],
            { lockRows: [[{ id: ENROLLMENT_ID }], [{ id: SUBSCRIPTION_ID }]] },
        );

        await expect(lockMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
        });
        const lockQueries = db.$queryRaw.mock.calls
            .filter(([query]) => queryText(query).includes('FOR UPDATE'));
        expect(lockQueries).toHaveLength(2);
    });

    it.each([
        ['READ_ONLY', 'MOBILE_ACCOUNT_READ_ONLY'],
        ['BLOCKED', 'MOBILE_ACCOUNT_ACCESS_RESTRICTED'],
    ] as const)('maps %s mutations to a safe authority error', async (mode, code) => {
        const graph = principal();
        const subscription = subscriptionOf(graph);
        if (mode === 'READ_ONLY') {
            graph.company.status = 'past_due';
            graph.company.subscriptionStartDate = null;
            graph.company.subscriptionEndDate = new Date('2026-08-20T00:00:00.000Z');
            graph.company.trialEndsAt = null;
            subscription.status = 'PAST_DUE';
            subscription.source = 'ADMIN';
            subscription.trialStartedAt = null;
            subscription.trialEndsAt = null;
            subscription.currentPeriodEnd = new Date('2026-08-20T00:00:00.000Z');
            subscription.readOnlyEndsAt = new Date('2026-08-27T00:00:00.000Z');
            graph.company.selfServiceEnrollment = null as never;
        } else {
            graph.company.status = 'suspended';
            subscription.status = 'SUSPENDED';
        }
        const db = database([graph, graph], {
            lockRows: [[{ id: mode === 'READ_ONLY' ? SUBSCRIPTION_ID : ENROLLMENT_ID }]],
        });

        await expect(assertMobileDomainMutationAllowed(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).rejects.toMatchObject({ statusCode: 403, code });
    });

    it('bubbles infrastructure errors instead of misclassifying them as account policy', async () => {
        const outage = new Error('database unavailable');
        const db = {
            $queryRaw: vi.fn().mockRejectedValue(outage),
        };

        await expect(assertMobileDomainMutationAllowed(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).rejects.toBe(outage);
        expect(outage).not.toBeInstanceOf(MobileApiError);
    });

    it.each([
        ['missing', null],
        ['malformed', { id: PRINCIPAL_ID, companyId: 'foreign-company' }],
    ])('maps a %s graph to the generic restricted mutation error', async (_label, graph) => {
        const db = database([graph as ReturnType<typeof principal> | null]);

        await expect(assertMobileDomainMutationAllowed(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        })).rejects.toMatchObject({
            statusCode: 403,
            code: 'MOBILE_ACCOUNT_ACCESS_RESTRICTED',
            message: 'Mobile account access is restricted',
        });
    });
});

if (false) {
    const rootClient = null as unknown as TenantPrismaClient;
    // @ts-expect-error lock authority accepts transaction clients only
    void lockMobileAccountAuthority(rootClient, {
        companyId: COMPANY_ID,
        principalId: PRINCIPAL_ID,
    });
}
