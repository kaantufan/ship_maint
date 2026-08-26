import { describe, expect, it } from 'vitest';
import { MobileAccountAccessSchema } from '@neryth/shared/mobile';
import {
    classifyMobileAccountAccess,
    type MobileAccountAccessInput,
} from './mobileAccountAccessService';

const NOW = new Date('2026-08-26T12:00:00.000Z');
const TRIAL_STARTED_AT = new Date('2026-08-01T00:00:00.000Z');
const TRIAL_ENDS_AT = new Date('2026-08-31T00:00:00.000Z');

function input(overrides: Partial<MobileAccountAccessInput> = {}): MobileAccountAccessInput {
    return {
        now: NOW,
        subscription: {
            status: 'ACTIVE',
            source: 'ADMIN',
            trialStartedAt: null,
            trialEndsAt: null,
            readOnlyEndsAt: null,
            currentPeriodEnd: null,
            endedAt: null,
        },
        enrollment: null,
        company: {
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
        status: 'TRIALING',
        source: 'SELF_SERVICE',
        trialStartedAt: TRIAL_STARTED_AT,
        trialEndsAt: TRIAL_ENDS_AT,
        readOnlyEndsAt: null,
        currentPeriodEnd: TRIAL_ENDS_AT,
        endedAt: null,
        ...overrides,
    };
}

function approvedEnrollment(overrides: Record<string, unknown> = {}) {
    return {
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

    it('uses explicit grace only before its exclusive end boundary', () => {
        const trialEndedAt = new Date('2026-08-20T00:00:00.000Z');
        const readOnlyEndsAt = new Date('2026-08-27T12:00:00.000Z');
        const base = input({
            subscription: subscription({
                trialEndsAt: trialEndedAt,
                currentPeriodEnd: trialEndedAt,
                readOnlyEndsAt,
            }),
            enrollment: approvedEnrollment(),
            company: {
                ...input().company!,
                status: 'trial',
                subscriptionStartDate: TRIAL_STARTED_AT,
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
        const readOnlyEndsAt = new Date('2026-08-27T12:00:00.000Z');
        expect(classifyMobileAccountAccess(input({
            subscription: subscription({
                status: 'EXPIRED',
                trialEndsAt: trialEndedAt,
                currentPeriodEnd: trialEndedAt,
                readOnlyEndsAt,
                endedAt: NOW,
            }),
            enrollment: approvedEnrollment(),
            company: {
                ...input().company!,
                isActive: false,
                status: 'expired',
                suspendedAt: NOW,
                subscriptionStartDate: TRIAL_STARTED_AT,
                subscriptionEndDate: NOW,
                trialEndsAt: trialEndedAt,
            },
        }))).toMatchObject({ state: 'READ_ONLY_GRACE', mode: 'READ_ONLY' });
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

    it('preserves only the existing narrow active legacy owner-admin eligibility', () => {
        const legacy = {
            ...input().user!,
            status: 'PENDING' as const,
            role: 'ADMIN' as const,
            invitedById: null,
            passwordHash: 'legacy-hash',
            emailVerified: true,
            isActive: true,
        };
        expect(classifyMobileAccountAccess(input({ user: legacy }))).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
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
        expect(classifyMobileAccountAccess(input({
            subscription: {
                ...input().subscription!,
                status,
                readOnlyEndsAt,
                endedAt: status === 'CANCELED' ? NOW : null,
            },
            company: {
                ...input().company!,
                isActive: companyActive,
                status: companyStatus,
                suspendedAt: companyActive ? null : NOW,
                subscriptionEndDate: companyActive ? null : NOW,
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
});
