import { describe, expect, it } from 'vitest';
import { MobileAccountAccessSchema } from '@neryth/shared/mobile';
import {
    classifyMobileAccountAccess,
    type MobileAccountAccessInput,
} from './mobileAccountAccessService';

const NOW = new Date('2026-08-26T12:00:00.000Z');
const COMPANY_ID = 'company-1';
const TRIAL_STARTED_AT = new Date('2026-08-01T00:00:00.000Z');
const TRIAL_ENDS_AT = new Date('2026-08-31T00:00:00.000Z');
const HISTORICAL_TRIAL_STARTED_AT = new Date('2026-06-01T00:00:00.000Z');
const HISTORICAL_TRIAL_ENDS_AT = new Date('2026-07-01T00:00:00.000Z');

function input(overrides: Partial<MobileAccountAccessInput> = {}): MobileAccountAccessInput {
    return {
        now: NOW,
        subscription: {
            companyId: COMPANY_ID,
            status: 'ACTIVE',
            source: 'ADMIN',
            trialStartedAt: null,
            trialEndsAt: null,
            readOnlyEndsAt: null,
            currentPeriodEnd: null,
            canceledAt: null,
            endedAt: null,
        },
        enrollment: null,
        company: {
            id: COMPANY_ID,
            isActive: true,
            status: 'active',
            suspendedAt: null,
            subscriptionStartDate: null,
            subscriptionEndDate: null,
            trialEndsAt: null,
            supportEmail: ' Support@Neryth.com ',
            supportUrl: ' https://app.neryth.com/support ',
        },
        user: {
            id: 'user-1',
            companyId: COMPANY_ID,
            status: 'APPROVED',
            role: 'TECHNICIAN',
            invitedById: null,
            passwordHash: 'hash',
            emailVerified: true,
            createdAt: new Date('2026-08-01T00:00:00.000Z'),
            isActive: true,
            deletedAt: null,
            mobileDeletionRequestedAt: null,
        },
        ...overrides,
    };
}

function subscription(overrides: Record<string, unknown> = {}) {
    return {
        companyId: COMPANY_ID,
        status: 'TRIALING',
        source: 'SELF_SERVICE',
        trialStartedAt: TRIAL_STARTED_AT,
        trialEndsAt: TRIAL_ENDS_AT,
        readOnlyEndsAt: null,
        currentPeriodEnd: TRIAL_ENDS_AT,
        canceledAt: null,
        endedAt: null,
        ...overrides,
    };
}

function approvedEnrollment(overrides: Record<string, unknown> = {}) {
    return {
        companyId: COMPANY_ID,
        status: 'APPROVED',
        ownerUserId: 'user-1',
        verifiedAt: TRIAL_STARTED_AT,
        reviewRequestedAt: TRIAL_STARTED_AT,
        reviewedAt: TRIAL_STARTED_AT,
        reviewedByAdminId: 'admin-1',
        approvedTrialDays: 30,
        ...overrides,
    };
}

const SCOPE_SOURCES = ['company', 'subscription', 'enrollment', 'user'] as const;
type ScopeSource = typeof SCOPE_SOURCES[number];

function scopedPresentationInput(): MobileAccountAccessInput {
    const readOnlyEndsAt = new Date('2026-08-27T12:00:00.000Z');
    return input({
        subscription: {
            ...input().subscription!,
            trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
            trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            readOnlyEndsAt,
        },
        company: {
            ...input().company!,
            subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
            trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
        },
    });
}

function withScopeId(scope: ScopeSource, value: unknown): MobileAccountAccessInput {
    const candidate = scopedPresentationInput();
    if (scope === 'company') candidate.company = { ...candidate.company!, id: value };
    if (scope === 'subscription') candidate.subscription = { ...candidate.subscription!, companyId: value };
    if (scope === 'enrollment') candidate.enrollment = approvedEnrollment({ companyId: value });
    if (scope === 'user') candidate.user = { ...candidate.user!, companyId: value };
    return candidate;
}

const SANITIZED_SCOPE_BLOCK = {
    state: 'SUSPENDED',
    mode: 'BLOCKED',
    dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
    support: { email: null, url: null },
    checkoutEnabled: false,
} as const;

describe('classifyMobileAccountAccess', () => {
    it('returns a strict full-access active outcome with normalized support and no checkout', () => {
        const result = classifyMobileAccountAccess(input());

        expect(result).toEqual({
            state: 'ACTIVE',
            mode: 'FULL',
            dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            support: { email: 'support@neryth.com', url: 'https://app.neryth.com/support' },
            checkoutEnabled: false,
        });
        expect(MobileAccountAccessSchema.safeParse(result).success).toBe(true);
    });

    it('starts a coherent self-service trial only at admin approval', () => {
        const result = classifyMobileAccountAccess(input({
            subscription: subscription(),
            enrollment: approvedEnrollment(),
            company: {
                ...input().company!,
                status: 'trial',
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: TRIAL_ENDS_AT,
                trialEndsAt: TRIAL_ENDS_AT,
            },
        }));

        expect(result).toMatchObject({
            state: 'TRIAL',
            mode: 'FULL',
            dates: {
                trialStartedAt: TRIAL_STARTED_AT.toISOString(),
                trialEndsAt: TRIAL_ENDS_AT.toISOString(),
                readOnlyEndsAt: null,
            },
        });
    });

    it('fails closed when the self-service trial clock differs from the admin approval clock', () => {
        expect(classifyMobileAccountAccess(input({
            subscription: subscription(),
            enrollment: approvedEnrollment({ reviewedAt: new Date('2026-08-01T00:00:01.000Z') }),
            company: {
                ...input().company!,
                status: 'trial',
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: TRIAL_ENDS_AT,
                trialEndsAt: TRIAL_ENDS_AT,
            },
        }))).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it.each([
        ['TRIAL', {
            subscription: subscription(),
            company: {
                ...input().company!,
                status: 'trial',
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: TRIAL_ENDS_AT,
                trialEndsAt: TRIAL_ENDS_AT,
            },
        }],
        ['ACTIVE', {
            subscription: {
                ...input().subscription!,
                source: 'SELF_SERVICE',
                trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
            company: {
                ...input().company!,
                subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
        }],
        ['ACTIVE_PERIOD_GRACE', {
            subscription: {
                ...input().subscription!,
                source: 'SELF_SERVICE',
                trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
                currentPeriodEnd: new Date('2026-08-25T12:00:00.000Z'),
                readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
            },
            company: {
                ...input().company!,
                subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                subscriptionEndDate: new Date('2026-08-25T12:00:00.000Z'),
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
        }],
        ['TERMINAL_GRACE', {
            subscription: {
                ...input().subscription!,
                status: 'CANCELED',
                source: 'SELF_SERVICE',
                trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
                readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
                canceledAt: NOW,
                endedAt: NOW,
            },
            company: {
                ...input().company!,
                isActive: false,
                status: 'canceled',
                suspendedAt: NOW,
                subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                subscriptionEndDate: NOW,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
        }],
    ] as const)('requires a non-null approved self-service enrollment for %s', (_label, graph) => {
        expect(classifyMobileAccountAccess(input({
            ...graph,
            enrollment: null,
        }))).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it('allows approved self-service active access and explicit active-period grace', () => {
        const verifiedAt = new Date('2026-05-31T12:00:00.000Z');
        const active = input({
            subscription: {
                ...input().subscription!,
                source: 'SELF_SERVICE',
                trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
            enrollment: approvedEnrollment({
                verifiedAt,
                reviewRequestedAt: verifiedAt,
                reviewedAt: HISTORICAL_TRIAL_STARTED_AT,
            }),
            company: {
                ...input().company!,
                subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
        });
        expect(classifyMobileAccountAccess(active)).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });

        const periodEnd = new Date('2026-08-25T12:00:00.000Z');
        expect(classifyMobileAccountAccess({
            ...active,
            subscription: {
                ...active.subscription!,
                currentPeriodEnd: periodEnd,
                readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
            },
            company: { ...active.company!, subscriptionEndDate: periodEnd },
        })).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
    });

    it.each(['TECHNICIAN', 'MANAGER'] as const)(
        'grants an invited approved %s the company approved self-service lifecycle',
        (role) => {
            const tenantOwnerId = 'tenant-owner-1';
            const invitedUser = {
                ...input().user!,
                id: `invited-${role.toLowerCase()}`,
                role,
                invitedById: tenantOwnerId,
            };

            expect(classifyMobileAccountAccess(input({
                subscription: subscription(),
                enrollment: approvedEnrollment({ ownerUserId: tenantOwnerId }),
                company: {
                    ...input().company!,
                    status: 'trial',
                    subscriptionStartDate: TRIAL_STARTED_AT,
                    subscriptionEndDate: TRIAL_ENDS_AT,
                    trialEndsAt: TRIAL_ENDS_AT,
                },
                user: invitedUser,
            }))).toMatchObject({ state: 'TRIAL', mode: 'FULL' });

            const verifiedAt = new Date('2026-05-31T12:00:00.000Z');
            const active = input({
                subscription: {
                    ...input().subscription!,
                    source: 'SELF_SERVICE',
                    trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                    trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
                },
                enrollment: approvedEnrollment({
                    ownerUserId: tenantOwnerId,
                    verifiedAt,
                    reviewRequestedAt: verifiedAt,
                    reviewedAt: HISTORICAL_TRIAL_STARTED_AT,
                }),
                company: {
                    ...input().company!,
                    subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                    trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
                },
                user: invitedUser,
            });
            expect(classifyMobileAccountAccess(active)).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });

            const periodEnd = new Date('2026-08-25T12:00:00.000Z');
            expect(classifyMobileAccountAccess({
                ...active,
                subscription: {
                    ...active.subscription!,
                    currentPeriodEnd: periodEnd,
                    readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
                },
                company: { ...active.company!, subscriptionEndDate: periodEnd },
            })).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
        },
    );

    it.each([
        ['PENDING_EMAIL_VERIFICATION', false],
        ['PENDING_ADMIN_APPROVAL', true],
    ] as const)('keeps %s self-service access owner-only', (status, emailVerified) => {
        const timestamp = emailVerified ? TRIAL_STARTED_AT : null;
        expect(classifyMobileAccountAccess(input({
            subscription: subscription({
                status,
                trialStartedAt: null,
                trialEndsAt: null,
                currentPeriodEnd: null,
            }),
            enrollment: approvedEnrollment({
                status,
                ownerUserId: 'tenant-owner-1',
                verifiedAt: timestamp,
                reviewRequestedAt: timestamp,
                reviewedAt: null,
                reviewedByAdminId: null,
                approvedTrialDays: null,
            }),
            company: { ...input().company!, isActive: false, status: 'pending' },
            user: {
                ...input().user!,
                id: 'invited-user-1',
                status: 'PENDING',
                isActive: false,
                emailVerified,
                invitedById: 'tenant-owner-1',
            },
        }))).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it.each(SCOPE_SOURCES)('sanitizes a cross-company %s scope mismatch', (scope) => {
        expect(classifyMobileAccountAccess(withScopeId(scope, 'company-2'))).toEqual(SANITIZED_SCOPE_BLOCK);
    });

    it.each(SCOPE_SOURCES)('sanitizes missing, non-string, and hostile %s scope IDs', (scope) => {
        const hostileId = {
            toString: () => { throw new Error('must not coerce hostile scope ID'); },
        };
        for (const invalidId of [undefined, 7, hostileId]) {
            let result: ReturnType<typeof classifyMobileAccountAccess> | undefined;
            expect(() => {
                result = classifyMobileAccountAccess(withScopeId(scope, invalidId));
            }).not.toThrow();
            expect(result).toEqual(SANITIZED_SCOPE_BLOCK);
        }
    });

    it.each([
        ['TRIAL approved duration', input({
            subscription: subscription(),
            enrollment: approvedEnrollment({ approvedTrialDays: 29 }),
            company: {
                ...input().company!, status: 'trial',
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: TRIAL_ENDS_AT,
                trialEndsAt: TRIAL_ENDS_AT,
            },
        })],
        ['ACTIVE missing trial history', input({
            subscription: { ...input().subscription!, source: 'SELF_SERVICE' },
            enrollment: approvedEnrollment(),
        })],
        ['ACTIVE grace trial duration', input({
            subscription: {
                ...input().subscription!, source: 'SELF_SERVICE',
                trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: new Date(HISTORICAL_TRIAL_ENDS_AT.getTime() + 1),
                currentPeriodEnd: new Date('2026-08-25T12:00:00.000Z'),
                readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
            },
            enrollment: approvedEnrollment({
                verifiedAt: HISTORICAL_TRIAL_STARTED_AT,
                reviewRequestedAt: HISTORICAL_TRIAL_STARTED_AT,
                reviewedAt: HISTORICAL_TRIAL_STARTED_AT,
            }),
            company: {
                ...input().company!,
                subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                subscriptionEndDate: new Date('2026-08-25T12:00:00.000Z'),
                trialEndsAt: new Date(HISTORICAL_TRIAL_ENDS_AT.getTime() + 1),
            },
        })],
        ['TERMINAL grace approval ordering', input({
            subscription: {
                ...input().subscription!, status: 'CANCELED', source: 'SELF_SERVICE',
                trialStartedAt: HISTORICAL_TRIAL_STARTED_AT,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
                readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
                canceledAt: NOW,
                endedAt: NOW,
            },
            enrollment: approvedEnrollment({
                verifiedAt: HISTORICAL_TRIAL_STARTED_AT,
                reviewRequestedAt: new Date(HISTORICAL_TRIAL_STARTED_AT.getTime() + 1),
                reviewedAt: HISTORICAL_TRIAL_STARTED_AT,
            }),
            company: {
                ...input().company!, isActive: false, status: 'canceled', suspendedAt: NOW,
                subscriptionStartDate: HISTORICAL_TRIAL_STARTED_AT,
                subscriptionEndDate: NOW,
                trialEndsAt: HISTORICAL_TRIAL_ENDS_AT,
            },
        })],
    ] as const)('fails incoherent self-service lifecycle clocks closed: %s', (_label, candidate) => {
        expect(classifyMobileAccountAccess(candidate)).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it.each([
        ['PENDING_EMAIL_VERIFICATION', 'PENDING_EMAIL_VERIFICATION', false, 'EMAIL_UNVERIFIED'],
        ['PENDING_ADMIN_APPROVAL', 'PENDING_ADMIN_APPROVAL', true, 'PENDING_ADMIN_APPROVAL'],
    ] as const)('recognizes a coherent %s lifecycle before inactive-user fallback', (
        subscriptionStatus,
        enrollmentStatus,
        emailVerified,
        expectedState,
    ) => {
        const timestamp = emailVerified ? TRIAL_STARTED_AT : null;
        const result = classifyMobileAccountAccess(input({
            subscription: subscription({
                status: subscriptionStatus,
                trialStartedAt: null,
                trialEndsAt: null,
                currentPeriodEnd: null,
            }),
            enrollment: {
                ...approvedEnrollment({
                    status: enrollmentStatus,
                    verifiedAt: timestamp,
                    reviewRequestedAt: timestamp,
                    reviewedAt: null,
                    reviewedByAdminId: null,
                    approvedTrialDays: null,
                }),
            },
            company: { ...input().company!, isActive: false, status: 'pending' },
            user: {
                ...input().user!,
                status: 'PENDING',
                isActive: false,
                emailVerified,
            },
        }));

        expect(result).toMatchObject({ state: expectedState, mode: 'BLOCKED' });
    });

    it.each([
        ['company suspension marker', {
            company: { ...input().company!, isActive: false, status: 'pending', suspendedAt: NOW },
        }],
        ['company lifecycle dates', {
            company: {
                ...input().company!,
                isActive: false,
                status: 'pending',
                subscriptionStartDate: TRIAL_STARTED_AT,
            },
        }],
        ['subscription lifecycle dates', {
            subscription: subscription({
                status: 'PENDING_EMAIL_VERIFICATION',
                trialStartedAt: TRIAL_STARTED_AT,
                trialEndsAt: TRIAL_ENDS_AT,
                currentPeriodEnd: null,
            }),
        }],
    ] as const)('fails malformed pending graphs closed: %s', (_label, override) => {
        const pendingOverride = override as {
            subscription?: Record<string, unknown>;
            company?: Record<string, unknown>;
        };
        expect(classifyMobileAccountAccess(input({
            subscription: subscription({
                status: 'PENDING_EMAIL_VERIFICATION',
                trialStartedAt: null,
                trialEndsAt: null,
                currentPeriodEnd: null,
                ...pendingOverride.subscription,
            }),
            enrollment: {
                ...approvedEnrollment({
                    status: 'PENDING_EMAIL_VERIFICATION',
                    verifiedAt: null,
                    reviewRequestedAt: null,
                    reviewedAt: null,
                    reviewedByAdminId: null,
                    approvedTrialDays: null,
                }),
            },
            company: {
                ...input().company!,
                isActive: false,
                status: 'pending',
                ...pendingOverride.company,
            },
            user: {
                ...input().user!,
                status: 'PENDING',
                isActive: false,
                emailVerified: false,
            },
        }))).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it('uses explicit grace only before its exclusive end boundary', () => {
        const trialEndedAt = new Date('2026-08-20T00:00:00.000Z');
        const trialStartedAt = new Date('2026-07-21T00:00:00.000Z');
        const readOnlyEndsAt = new Date('2026-08-27T12:00:00.000Z');
        const base = input({
            subscription: subscription({
                trialStartedAt,
                trialEndsAt: trialEndedAt,
                currentPeriodEnd: trialEndedAt,
                readOnlyEndsAt,
            }),
            enrollment: approvedEnrollment({
                verifiedAt: trialStartedAt,
                reviewRequestedAt: trialStartedAt,
                reviewedAt: trialStartedAt,
            }),
            company: {
                ...input().company!,
                status: 'trial',
                subscriptionStartDate: trialStartedAt,
                subscriptionEndDate: trialEndedAt,
                trialEndsAt: trialEndedAt,
            },
        });

        expect(classifyMobileAccountAccess(base)).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
        expect(classifyMobileAccountAccess({
            ...base,
            now: readOnlyEndsAt,
        })).toMatchObject({ state: 'TRIAL_ENDED', mode: 'BLOCKED' });
        expect(classifyMobileAccountAccess({
            ...base,
            subscription: { ...base.subscription!, readOnlyEndsAt: null },
        })).toMatchObject({ state: 'TRIAL_ENDED', mode: 'BLOCKED' });
    });

    it('preserves explicit read-only grace after trial reconciliation reaches EXPIRED', () => {
        const trialEndedAt = new Date('2026-08-20T00:00:00.000Z');
        const trialStartedAt = new Date('2026-07-21T00:00:00.000Z');
        const readOnlyEndsAt = new Date('2026-08-27T12:00:00.000Z');
        expect(classifyMobileAccountAccess(input({
            subscription: subscription({
                status: 'EXPIRED',
                trialStartedAt,
                trialEndsAt: trialEndedAt,
                currentPeriodEnd: trialEndedAt,
                readOnlyEndsAt,
                endedAt: NOW,
            }),
            enrollment: approvedEnrollment({
                verifiedAt: trialStartedAt,
                reviewRequestedAt: trialStartedAt,
                reviewedAt: trialStartedAt,
            }),
            company: {
                ...input().company!,
                isActive: false,
                status: 'expired',
                suspendedAt: NOW,
                subscriptionStartDate: trialStartedAt,
                subscriptionEndDate: NOW,
                trialEndsAt: trialEndedAt,
            },
        }))).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
    });

    it.each([
        ['before', new Date('2026-08-26T11:59:59.999Z'), 'ACTIVE', 'FULL'],
        ['exact', NOW, 'READ_ONLY_GRACE', 'READ_ONLY'],
        ['after', new Date('2026-08-26T12:00:00.001Z'), 'READ_ONLY_GRACE', 'READ_ONLY'],
    ] as const)('separates active mirror equality from the %s period boundary', (
        _label,
        now,
        expectedState,
        expectedMode,
    ) => {
        const periodEnd = new Date('2026-08-26T15:00:00.000+03:00');
        expect(classifyMobileAccountAccess(input({
            now,
            subscription: {
                ...input().subscription!,
                currentPeriodEnd: periodEnd,
                readOnlyEndsAt: new Date('2026-08-27T12:00:00.000Z'),
            },
            company: {
                ...input().company!,
                subscriptionEndDate: new Date('2026-08-26T12:00:00.000Z'),
            },
        }))).toMatchObject({ state: expectedState, mode: expectedMode });
    });

    it.each([
        ['ACTIVE_FULL', input({ company: { ...input().company!, suspendedAt: NOW } })],
        ['PAST_DUE_GRACE', input({
            subscription: {
                ...input().subscription!,
                status: 'PAST_DUE',
                currentPeriodEnd: new Date('2026-08-25T00:00:00.000Z'),
                readOnlyEndsAt: new Date('2026-08-27T00:00:00.000Z'),
            },
            company: {
                ...input().company!,
                status: 'past_due',
                suspendedAt: NOW,
                subscriptionEndDate: new Date('2026-08-25T00:00:00.000Z'),
            },
        })],
    ] as const)('treats a company suspension marker as a %s hard stop', (_label, candidate) => {
        expect(classifyMobileAccountAccess(candidate)).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it('treats exact trial end as ended rather than trialing', () => {
        expect(classifyMobileAccountAccess(input({
            now: TRIAL_ENDS_AT,
            subscription: subscription(),
            enrollment: approvedEnrollment(),
            company: {
                ...input().company!,
                status: 'trial',
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: TRIAL_ENDS_AT,
                trialEndsAt: TRIAL_ENDS_AT,
            },
        }))).toMatchObject({ state: 'TRIAL_ENDED', mode: 'BLOCKED' });
    });

    it.each([
        { status: 'REJECTED' },
        { deletedAt: NOW },
        { mobileDeletionRequestedAt: NOW },
        { status: 'PENDING', invitedById: 'inviter-1' },
    ])('fails inactive users closed before granting access: %j', (userOverride) => {
        expect(classifyMobileAccountAccess(input({
            user: { ...input().user!, ...userOverride },
        }))).toMatchObject({ state: 'USER_INACTIVE', mode: 'BLOCKED' });
    });

    it('preserves only verified, uninvited, pre-cutoff legacy owner-admin eligibility', () => {
        const legacy = {
            ...input().user!,
            status: 'PENDING' as const,
            role: 'ADMIN' as const,
            invitedById: null,
            passwordHash: 'legacy-hash',
            emailVerified: true,
            isActive: true,
            createdAt: new Date('2026-07-13T23:59:59.999Z'),
        };
        expect(classifyMobileAccountAccess(input({ user: legacy }))).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
        expect(classifyMobileAccountAccess(input({
            user: { ...legacy, createdAt: new Date('2026-07-14T00:00:00.000Z') },
        }))).toMatchObject({ state: 'USER_INACTIVE', mode: 'BLOCKED' });
        expect(classifyMobileAccountAccess(input({
            user: { ...legacy, emailVerified: false },
        }))).toMatchObject({ state: 'USER_INACTIVE', mode: 'BLOCKED' });
        expect(classifyMobileAccountAccess(input({
            user: { ...legacy, invitedById: 'inviter-1' },
        }))).toMatchObject({ state: 'USER_INACTIVE', mode: 'BLOCKED' });
    });

    it.each([
        { company: { ...input().company!, status: 'suspended' } },
        { company: { ...input().company!, isActive: false } },
        { subscription: subscription({ status: 'SUSPENDED' }) },
    ])('honors company and subscription suspension as hard stops: %j', (override) => {
        expect(classifyMobileAccountAccess(input(override))).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it('fails closed when a terminal subscription and company mirror disagree', () => {
        expect(classifyMobileAccountAccess(input({
            subscription: subscription({ status: 'EXPIRED', endedAt: TRIAL_ENDS_AT }),
            enrollment: approvedEnrollment(),
        }))).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
    });

    it.each([
        ['expired without endedAt', {
            subscription: subscription({
                status: 'EXPIRED',
                trialEndsAt: new Date('2026-08-20T00:00:00.000Z'),
                currentPeriodEnd: new Date('2026-08-20T00:00:00.000Z'),
                endedAt: null,
            }),
            company: {
                ...input().company!, isActive: false, status: 'expired', suspendedAt: NOW,
                subscriptionEndDate: NOW, trialEndsAt: new Date('2026-08-20T00:00:00.000Z'),
            },
        }],
        ['expired with future trial end', {
            subscription: subscription({ status: 'EXPIRED', endedAt: NOW }),
            company: {
                ...input().company!, isActive: false, status: 'expired', suspendedAt: NOW,
                subscriptionEndDate: NOW, trialEndsAt: TRIAL_ENDS_AT,
            },
        }],
        ['expired with mismatched company end', {
            subscription: subscription({
                status: 'EXPIRED',
                trialEndsAt: new Date('2026-08-20T00:00:00.000Z'),
                currentPeriodEnd: new Date('2026-08-20T00:00:00.000Z'),
                endedAt: NOW,
            }),
            company: {
                ...input().company!, isActive: false, status: 'expired', suspendedAt: NOW,
                subscriptionEndDate: new Date('2026-08-26T11:59:59.000Z'),
                trialEndsAt: new Date('2026-08-20T00:00:00.000Z'),
            },
        }],
        ['canceled without matching canceledAt', {
            subscription: {
                ...input().subscription!, status: 'CANCELED', canceledAt: null, endedAt: NOW,
                readOnlyEndsAt: new Date('2026-08-27T00:00:00.000Z'),
            },
            company: {
                ...input().company!, isActive: false, status: 'canceled', suspendedAt: NOW,
                subscriptionEndDate: NOW,
            },
        }],
        ['past due with terminal marker', {
            subscription: {
                ...input().subscription!, status: 'PAST_DUE', endedAt: NOW,
                currentPeriodEnd: new Date('2026-08-25T00:00:00.000Z'),
                readOnlyEndsAt: new Date('2026-08-27T00:00:00.000Z'),
            },
            company: {
                ...input().company!, status: 'past_due',
                subscriptionEndDate: new Date('2026-08-25T00:00:00.000Z'),
            },
        }],
        ['canceled before its trial began', {
            subscription: subscription({
                status: 'CANCELED',
                readOnlyEndsAt: new Date('2026-09-01T00:00:00.000Z'),
                canceledAt: new Date('2026-07-31T00:00:00.000Z'),
                endedAt: new Date('2026-07-31T00:00:00.000Z'),
            }),
            company: {
                ...input().company!, isActive: false, status: 'canceled',
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: new Date('2026-07-31T00:00:00.000Z'),
                suspendedAt: new Date('2026-07-31T00:00:00.000Z'),
                trialEndsAt: TRIAL_ENDS_AT,
            },
        }],
        ['expired before its paid period ended', {
            subscription: {
                ...input().subscription!, status: 'EXPIRED',
                currentPeriodEnd: new Date('2026-08-27T00:00:00.000Z'),
                readOnlyEndsAt: new Date('2026-08-28T00:00:00.000Z'),
                endedAt: NOW,
            },
            company: {
                ...input().company!, isActive: false, status: 'expired', suspendedAt: NOW,
                subscriptionEndDate: NOW,
            },
        }],
        ['expired trial with mismatched company start', {
            subscription: subscription({
                status: 'EXPIRED',
                trialEndsAt: new Date('2026-08-20T00:00:00.000Z'),
                currentPeriodEnd: new Date('2026-08-20T00:00:00.000Z'),
                endedAt: NOW,
            }),
            company: {
                ...input().company!, isActive: false, status: 'expired', suspendedAt: NOW,
                subscriptionStartDate: new Date('2026-08-01T00:00:01.000Z'),
                subscriptionEndDate: NOW,
                trialEndsAt: new Date('2026-08-20T00:00:00.000Z'),
            },
        }],
    ] as const)('fails malformed terminal graphs closed: %s', (_label, graph) => {
        const candidate = input(graph);
        candidate.subscription = { ...candidate.subscription!, source: 'ADMIN' };
        expect(classifyMobileAccountAccess(candidate)).toMatchObject({
            state: 'SUSPENDED',
            mode: 'BLOCKED',
        });
    });

    it.each([
        ['PAST_DUE', 'past_due', true, null, 'SUSPENDED', 'BLOCKED'],
        ['PAST_DUE', 'past_due', true, new Date('2026-08-27T00:00:00.000Z'), 'READ_ONLY_GRACE', 'READ_ONLY'],
        ['CANCELED', 'canceled', false, null, 'SUSPENDED', 'BLOCKED'],
        ['CANCELED', 'canceled', false, new Date('2026-08-27T00:00:00.000Z'), 'READ_ONLY_GRACE', 'READ_ONLY'],
    ] as const)('maps canonical %s without inventing grace', (
        status,
        companyStatus,
        companyActive,
        readOnlyEndsAt,
        expectedState,
        expectedMode,
    ) => {
        const periodEnd = new Date('2026-08-25T00:00:00.000Z');
        expect(classifyMobileAccountAccess(input({
            subscription: {
                ...input().subscription!,
                status,
                currentPeriodEnd: status === 'PAST_DUE' ? periodEnd : null,
                readOnlyEndsAt,
                canceledAt: status === 'CANCELED' ? NOW : null,
                endedAt: status === 'CANCELED' ? NOW : null,
            },
            company: {
                ...input().company!,
                isActive: companyActive,
                status: companyStatus,
                suspendedAt: status === 'CANCELED' ? NOW : null,
                subscriptionEndDate: status === 'PAST_DUE' ? periodEnd : NOW,
            },
        }))).toMatchObject({ state: expectedState, mode: expectedMode });
    });

    it.each([
        null,
        subscription({ status: 'FUTURE_UNKNOWN' }),
        subscription({ trialStartedAt: new Date('2026-08-27T00:00:00.000Z') }),
        subscription({ trialEndsAt: TRIAL_STARTED_AT }),
        subscription({ readOnlyEndsAt: new Date('2026-07-31T00:00:00.000Z') }),
    ])('fails malformed, unknown, or absent canonical subscription closed: %j', (candidate) => {
        expect(classifyMobileAccountAccess(input({ subscription: candidate }))).toMatchObject({
            state: 'SUSPENDED',
            mode: 'BLOCKED',
        });
    });

    it('requires an approved self-service enrollment for full or grace access when present', () => {
        const endedAt = new Date('2026-08-20T00:00:00.000Z');
        const cases = [
            input({
                subscription: subscription(),
                enrollment: approvedEnrollment({ status: 'PENDING_ADMIN_APPROVAL' }),
                company: {
                    ...input().company!,
                    status: 'trial',
                    subscriptionStartDate: TRIAL_STARTED_AT,
                    subscriptionEndDate: TRIAL_ENDS_AT,
                    trialEndsAt: TRIAL_ENDS_AT,
                },
            }),
            input({
                subscription: subscription({
                    trialEndsAt: endedAt,
                    currentPeriodEnd: endedAt,
                    readOnlyEndsAt: new Date('2026-08-27T00:00:00.000Z'),
                }),
                enrollment: approvedEnrollment({ status: 'PENDING_ADMIN_APPROVAL' }),
                company: {
                    ...input().company!,
                    status: 'trial',
                    subscriptionStartDate: TRIAL_STARTED_AT,
                    subscriptionEndDate: endedAt,
                    trialEndsAt: endedAt,
                },
            }),
        ];

        for (const candidate of cases) {
            expect(classifyMobileAccountAccess(candidate)).toMatchObject({
                state: 'SUSPENDED',
                mode: 'BLOCKED',
            });
        }
    });

    describe('open sign-up Free graph', () => {
        const ACTIVATED_AT = new Date('2026-08-20T09:00:00.000Z');

        function freeInput(overrides: Partial<MobileAccountAccessInput> = {}): MobileAccountAccessInput {
            return input({
                subscription: {
                    ...input().subscription!,
                    source: 'SELF_SERVICE',
                },
                enrollment: approvedEnrollment({
                    verifiedAt: ACTIVATED_AT,
                    reviewRequestedAt: ACTIVATED_AT,
                    reviewedAt: ACTIVATED_AT,
                    reviewedByAdminId: null,
                    approvedTrialDays: null,
                }),
                company: { ...input().company!, subscriptionStartDate: ACTIVATED_AT },
                user: { ...input().user!, id: 'user-1', role: 'ADMIN' },
                ...overrides,
            });
        }

        it('is full ACTIVE access with no trial, no period end and no grace', () => {
            expect(classifyMobileAccountAccess(freeInput())).toMatchObject({
                state: 'ACTIVE',
                mode: 'FULL',
                dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
            });
        });

        it('never expires, however far the clock moves', () => {
            for (const years of [1, 5, 25]) {
                const later = new Date(NOW.getTime() + years * 365 * 24 * 60 * 60 * 1000);
                expect(classifyMobileAccountAccess(freeInput({ now: later }))).toMatchObject({
                    state: 'ACTIVE',
                    mode: 'FULL',
                });
            }
        });

        it.each([
            ['an admin reviewer is recorded without a trial', { reviewedByAdminId: 'admin-1' }],
            ['trial days are recorded without a trial window', { approvedTrialDays: 30 }],
            ['verification and review clocks differ', { reviewedAt: new Date(ACTIVATED_AT.getTime() + 1000) }],
            ['review is missing', { reviewedAt: null }],
            ['verification is in the future', {
                verifiedAt: new Date(NOW.getTime() + 1000),
                reviewRequestedAt: new Date(NOW.getTime() + 1000),
                reviewedAt: new Date(NOW.getTime() + 1000),
            }],
            ['the enrollment is not approved', { status: 'PENDING_ADMIN_APPROVAL' }],
        ])('fails closed when %s', (_label, enrollmentOverrides) => {
            const candidate = freeInput();
            candidate.enrollment = { ...candidate.enrollment!, ...enrollmentOverrides };
            expect(classifyMobileAccountAccess(candidate)).toMatchObject({ state: 'SUSPENDED', mode: 'BLOCKED' });
        });

        it('fails closed when a trial window or period end appears on the Free subscription', () => {
            const withPeriodEnd = freeInput();
            withPeriodEnd.subscription = {
                ...withPeriodEnd.subscription!,
                currentPeriodEnd: new Date('2026-08-25T12:00:00.000Z'),
            };
            withPeriodEnd.company = {
                ...withPeriodEnd.company!,
                subscriptionEndDate: new Date('2026-08-25T12:00:00.000Z'),
            };
            // A period end in the past is not the Free graph: it must not stay FULL.
            expect(classifyMobileAccountAccess(withPeriodEnd)).toMatchObject({ state: 'SUSPENDED' });
        });
    });

    it('drops unsafe support fields without changing the access decision or mutating input', () => {
        const candidate = input({
            company: {
                ...input().company!,
                supportEmail: 'not-an-email',
                supportUrl: 'javascript:alert(1)',
            },
        });
        const snapshot = structuredClone(candidate);

        expect(classifyMobileAccountAccess(candidate)).toMatchObject({
            state: 'ACTIVE',
            support: { email: null, url: null },
        });
        expect(candidate).toEqual(snapshot);
    });

    it.each([
        ['null password hash', {
            user: {
                ...input().user!,
                status: 'PENDING',
                role: 'ADMIN',
                createdAt: new Date('2026-07-13T00:00:00.000Z'),
                passwordHash: null,
            },
        }, 'USER_INACTIVE'],
        ['non-string role', { user: { ...input().user!, role: 7 } }, 'USER_INACTIVE'],
        ['non-string invitedById', { user: { ...input().user!, invitedById: 7 } }, 'USER_INACTIVE'],
        ['non-boolean company activity', { company: { ...input().company!, isActive: 'true' } }, 'SUSPENDED'],
        ['null company status', { company: { ...input().company!, status: null } }, 'SUSPENDED'],
        ['hostile subscription status', {
            subscription: {
                ...input().subscription!,
                status: { toString: () => { throw new Error('must not coerce hostile status'); } },
            },
        }, 'SUSPENDED'],
    ] as const)('blocks hostile scalar input without throwing: %s', (_label, override, expectedState) => {
        let result: ReturnType<typeof classifyMobileAccountAccess> | undefined;
        expect(() => {
            result = classifyMobileAccountAccess(input(override as unknown as Partial<MobileAccountAccessInput>));
        }).not.toThrow();
        expect(result).toMatchObject({ state: expectedState, mode: 'BLOCKED' });
    });
});
