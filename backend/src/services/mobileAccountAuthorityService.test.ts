import { describe, expect, it, vi } from 'vitest';
import { MobileApiError } from './mobileApiError';
import {
    assertMobileDomainMutationAllowed,
    lockMobileAccountAuthority,
    readMobileAccountAuthority,
    type MobileAccountAuthorityPrincipal,
} from './mobileAccountAuthorityService';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const PRINCIPAL_ID = '00000000-0000-4000-8000-000000000002';
const OWNER_ID = '00000000-0000-4000-8000-000000000003';
const SUBSCRIPTION_ID = '00000000-0000-4000-8000-000000000004';
const ENROLLMENT_ID = '00000000-0000-4000-8000-000000000005';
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

function queryText(query: unknown): string {
    const sql = query as { strings?: string[] };
    return sql.strings?.join(' ') ?? '';
}

function queryValues(query: unknown): unknown[] {
    const sql = query as { values?: unknown[] };
    return sql.values ?? [];
}

function database(
    rows: Array<ReturnType<typeof principal> | null>,
    options: { databaseNow?: Date; lockRows?: Array<Array<{ id: string }>> } = {},
) {
    const findFirst = vi.fn();
    for (const row of rows) findFirst.mockResolvedValueOnce(row);
    if (rows.length > 0) findFirst.mockResolvedValue(rows.at(-1));
    const lockRows = [...(options.lockRows ?? [])];
    const $queryRaw = vi.fn(async (query: unknown) => {
        if (queryText(query).includes('clock_timestamp()')) {
            return [{ databaseNow: options.databaseNow ?? DATABASE_NOW }];
        }
        return lockRows.shift() ?? [{ id: ENROLLMENT_ID }];
    });
    return { user: { findFirst }, $queryRaw };
}

describe('mobile account authority', () => {
    it('reads one explicitly scoped graph, classifies the invited principal and uses database time after the snapshot', async () => {
        const graph = principal();
        const db = database([graph]);

        const authority = await readMobileAccountAuthority(db, {
            companyId: COMPANY_ID,
            principalId: PRINCIPAL_ID,
        });

        expect(db.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: PRINCIPAL_ID, companyId: COMPANY_ID },
            select: expect.objectContaining({
                id: true,
                company: expect.objectContaining({ select: expect.objectContaining({ id: true }) }),
            }),
        }));
        expect(authority.principal?.id).toBe(PRINCIPAL_ID);
        expect(authority.accountAccess).toMatchObject({ state: 'TRIAL', mode: 'FULL' });
        expect(authority.databaseNow).toEqual(DATABASE_NOW);
        expect(authority.accountAccessRevision).toMatch(/^[a-f0-9]{64}$/);
        expect(queryText(db.$queryRaw.mock.calls[0]?.[0])).toContain('clock_timestamp()');
        expect(queryValues(db.$queryRaw.mock.calls[0]?.[0])).toStrictEqual([COMPANY_ID]);
        expect(db.user.findFirst.mock.invocationCallOrder[0]).toBeLessThan(
            db.$queryRaw.mock.invocationCallOrder[0]!,
        );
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
            user: { findFirst: vi.fn().mockRejectedValue(outage) },
            $queryRaw: vi.fn(),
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
