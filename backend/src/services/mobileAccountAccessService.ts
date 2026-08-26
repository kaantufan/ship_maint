import {
    MobileAccountAccessSchema,
    MobileAccountSupportSchema,
    type MobileAccountAccess,
    type MobileAccountAccessState,
} from '@neryth/shared/mobile';
import { isUserAuthenticationEligible } from '../utils/userAuthorizationVersion';

const CANONICAL_SUBSCRIPTION_STATUSES = new Set([
    'PENDING_EMAIL_VERIFICATION',
    'PENDING_ADMIN_APPROVAL',
    'TRIALING',
    'ACTIVE',
    'PAST_DUE',
    'SUSPENDED',
    'CANCELED',
    'EXPIRED',
]);
const CANONICAL_SUBSCRIPTION_SOURCES = new Set(['SELF_SERVICE', 'ADMIN', 'PADDLE', 'MIGRATION']);

export interface MobileAccountAccessSubscription {
    status: unknown;
    source: unknown;
    trialStartedAt: unknown;
    trialEndsAt: unknown;
    readOnlyEndsAt: unknown;
    currentPeriodEnd: unknown;
    endedAt: unknown;
}

export interface MobileAccountAccessEnrollment {
    status: unknown;
    ownerUserId: string;
    verifiedAt: unknown;
    reviewRequestedAt: unknown;
    reviewedAt: unknown;
    reviewedByAdminId: string | null;
    approvedTrialDays: number | null;
}

export interface MobileAccountAccessCompany {
    isActive: boolean;
    status: string;
    suspendedAt: Date | null;
    subscriptionStartDate: Date | null;
    subscriptionEndDate: Date | null;
    trialEndsAt: Date | null;
    supportEmail: string | null;
    supportUrl: string | null;
}

export interface MobileAccountAccessUser {
    id: string;
    status: string;
    role: string;
    invitedById: string | null;
    passwordHash: string;
    emailVerified: boolean;
    createdAt: Date;
    isActive: boolean;
    deletedAt: Date | null;
    mobileDeletionRequestedAt: Date | null;
}

export interface MobileAccountAccessInput {
    now: Date;
    subscription: MobileAccountAccessSubscription | null;
    enrollment: MobileAccountAccessEnrollment | null;
    company: MobileAccountAccessCompany | null;
    user: MobileAccountAccessUser | null;
}

function isDate(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
}

function isNullableDate(value: unknown): value is Date | null {
    return value === null || isDate(value);
}

function companyDatesAreValid(company: MobileAccountAccessCompany): boolean {
    return [
        company.suspendedAt,
        company.subscriptionStartDate,
        company.subscriptionEndDate,
        company.trialEndsAt,
    ].every(isNullableDate);
}

function sameInstant(left: Date | null, right: Date | null): boolean {
    return left === null ? right === null : right !== null && left.getTime() === right.getTime();
}

function canonicalDatesAreValid(
    subscription: MobileAccountAccessSubscription,
    now: Date,
): subscription is MobileAccountAccessSubscription & {
    trialStartedAt: Date | null;
    trialEndsAt: Date | null;
    readOnlyEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    endedAt: Date | null;
} {
    const values = [
        subscription.trialStartedAt,
        subscription.trialEndsAt,
        subscription.readOnlyEndsAt,
        subscription.currentPeriodEnd,
        subscription.endedAt,
    ];
    if (!values.every(isNullableDate)) return false;

    const trialStartedAt = subscription.trialStartedAt as Date | null;
    const trialEndsAt = subscription.trialEndsAt as Date | null;
    const readOnlyEndsAt = subscription.readOnlyEndsAt as Date | null;
    if ((trialStartedAt === null) !== (trialEndsAt === null)) return false;
    if (trialStartedAt && trialStartedAt.getTime() > now.getTime()) return false;
    if (trialStartedAt && trialEndsAt && trialEndsAt.getTime() <= trialStartedAt.getTime()) return false;
    if (trialEndsAt && readOnlyEndsAt && readOnlyEndsAt.getTime() < trialEndsAt.getTime()) return false;
    return true;
}

function normalizeSupportEmail(value: string | null): string | null {
    if (typeof value !== 'string') return null;
    const candidate = value.trim().toLowerCase();
    return MobileAccountSupportSchema.shape.email.safeParse(candidate).success ? candidate : null;
}

function normalizeSupportUrl(value: string | null): string | null {
    if (typeof value !== 'string') return null;
    try {
        const normalized = new URL(value.trim());
        if (!['http:', 'https:'].includes(normalized.protocol) || normalized.username || normalized.password) {
            return null;
        }
        const candidate = normalized.toString();
        return MobileAccountSupportSchema.shape.url.safeParse(candidate).success ? candidate : null;
    } catch {
        return null;
    }
}

function accessDates(subscription: MobileAccountAccessSubscription | null) {
    const serialize = (value: unknown) => isDate(value) ? value.toISOString() : null;
    return {
        trialStartedAt: serialize(subscription?.trialStartedAt),
        trialEndsAt: serialize(subscription?.trialEndsAt),
        readOnlyEndsAt: serialize(subscription?.readOnlyEndsAt),
    };
}

function outcome(
    state: MobileAccountAccessState,
    subscription: MobileAccountAccessSubscription | null,
    company: MobileAccountAccessCompany | null,
): MobileAccountAccess {
    const mode = state === 'ACTIVE' || state === 'TRIAL'
        ? 'FULL'
        : state === 'READ_ONLY_GRACE'
            ? 'READ_ONLY'
            : 'BLOCKED';
    return MobileAccountAccessSchema.parse({
        state,
        mode,
        dates: accessDates(subscription),
        support: {
            email: normalizeSupportEmail(company?.supportEmail ?? null),
            url: normalizeSupportUrl(company?.supportUrl ?? null),
        },
        checkoutEnabled: false,
    });
}

function explicitUserHardStop(user: MobileAccountAccessUser): boolean {
    return user.status === 'REJECTED'
        || user.deletedAt !== null
        || user.mobileDeletionRequestedAt !== null;
}

function validPastOrPresentDate(value: unknown, now: Date): value is Date {
    return isDate(value) && value.getTime() <= now.getTime();
}

function isCoherentPendingEmailGraph(input: MobileAccountAccessInput): boolean {
    const { subscription, enrollment, company, user, now } = input;
    return subscription?.status === 'PENDING_EMAIL_VERIFICATION'
        && subscription.source === 'SELF_SERVICE'
        && enrollment?.status === 'PENDING_EMAIL_VERIFICATION'
        && Boolean(user)
        && enrollment.ownerUserId === user?.id
        && enrollment.verifiedAt === null
        && enrollment.reviewRequestedAt === null
        && enrollment.reviewedAt === null
        && enrollment.reviewedByAdminId === null
        && enrollment.approvedTrialDays === null
        && company?.status === 'pending'
        && company.isActive === false
        && user?.status === 'PENDING'
        && user.isActive === false
        && user.emailVerified === false
        && user.invitedById === null
        && user.passwordHash.length > 0
        && validPastOrPresentDate(user.createdAt, now);
}

function isCoherentPendingAdminGraph(input: MobileAccountAccessInput): boolean {
    const { subscription, enrollment, company, user, now } = input;
    return subscription?.status === 'PENDING_ADMIN_APPROVAL'
        && subscription.source === 'SELF_SERVICE'
        && enrollment?.status === 'PENDING_ADMIN_APPROVAL'
        && Boolean(user)
        && enrollment.ownerUserId === user?.id
        && validPastOrPresentDate(enrollment.verifiedAt, now)
        && validPastOrPresentDate(enrollment.reviewRequestedAt, now)
        && (enrollment.verifiedAt as Date).getTime() === (enrollment.reviewRequestedAt as Date).getTime()
        && enrollment.reviewedAt === null
        && enrollment.reviewedByAdminId === null
        && enrollment.approvedTrialDays === null
        && company?.status === 'pending'
        && company.isActive === false
        && user?.status === 'PENDING'
        && user.isActive === false
        && user.emailVerified === true
        && user.invitedById === null
        && user.passwordHash.length > 0
        && validPastOrPresentDate(user.createdAt, now);
}

function approvedEnrollmentIsCoherent(
    enrollment: MobileAccountAccessEnrollment | null,
    user: MobileAccountAccessUser,
    now: Date,
): boolean {
    if (!enrollment) return true;
    return enrollment.status === 'APPROVED'
        && enrollment.ownerUserId === user.id
        && validPastOrPresentDate(enrollment.verifiedAt, now)
        && validPastOrPresentDate(enrollment.reviewRequestedAt, now)
        && validPastOrPresentDate(enrollment.reviewedAt, now)
        && typeof enrollment.reviewedByAdminId === 'string'
        && enrollment.reviewedByAdminId.length > 0
        && typeof enrollment.approvedTrialDays === 'number'
        && Number.isSafeInteger(enrollment.approvedTrialDays)
        && enrollment.approvedTrialDays > 0;
}

function companyTrialMirrorIsCoherent(
    company: MobileAccountAccessCompany,
    subscription: MobileAccountAccessSubscription & { trialStartedAt: Date; trialEndsAt: Date },
): boolean {
    return company.isActive
        && company.status === 'trial'
        && sameInstant(company.subscriptionStartDate, subscription.trialStartedAt)
        && sameInstant(company.subscriptionEndDate, subscription.trialEndsAt)
        && sameInstant(company.trialEndsAt, subscription.trialEndsAt);
}

function companyActiveMirrorIsCoherent(
    company: MobileAccountAccessCompany,
    subscription: MobileAccountAccessSubscription & { currentPeriodEnd: Date | null },
    now: Date,
): boolean {
    if (!company.isActive || company.status !== 'active') return false;
    if (company.subscriptionEndDate && company.subscriptionEndDate.getTime() <= now.getTime()) return false;
    return subscription.currentPeriodEnd === null
        || company.subscriptionEndDate === null
        || sameInstant(company.subscriptionEndDate, subscription.currentPeriodEnd);
}

function companyTerminalMirrorIsCoherent(
    company: MobileAccountAccessCompany,
    subscriptionStatus: 'PAST_DUE' | 'CANCELED' | 'EXPIRED',
): boolean {
    if (subscriptionStatus === 'PAST_DUE') {
        return company.isActive && company.status === 'past_due';
    }
    return !company.isActive
        && company.status === (subscriptionStatus === 'CANCELED' ? 'canceled' : 'expired');
}

function trialApprovalClockIsCoherent(
    subscription: MobileAccountAccessSubscription & { trialStartedAt: Date },
    enrollment: MobileAccountAccessEnrollment | null,
): boolean {
    return subscription.source !== 'SELF_SERVICE'
        || enrollment === null
        || (isDate(enrollment.reviewedAt)
            && enrollment.reviewedAt.getTime() === subscription.trialStartedAt.getTime());
}

function explicitGraceIsCurrent(
    subscription: MobileAccountAccessSubscription & { readOnlyEndsAt: Date | null },
    now: Date,
): boolean {
    return subscription.readOnlyEndsAt !== null
        && now.getTime() < subscription.readOnlyEndsAt.getTime();
}

/**
 * Classify the canonical commercial/user graph without mutating it. The
 * Subscription row owns lifecycle decisions; Company fields are only hard
 * stops, legacy mirrors, and support presentation data.
 */
export function classifyMobileAccountAccess(input: MobileAccountAccessInput): MobileAccountAccess {
    const { subscription, enrollment, company, user, now } = input;
    if (!isDate(now)
        || !subscription
        || !company
        || !companyDatesAreValid(company)
        || !CANONICAL_SUBSCRIPTION_STATUSES.has(String(subscription.status))
        || !CANONICAL_SUBSCRIPTION_SOURCES.has(String(subscription.source))
        || !canonicalDatesAreValid(subscription, now)) {
        return outcome('SUSPENDED', subscription, company);
    }
    if (!user || explicitUserHardStop(user) || enrollment?.status === 'REJECTED') {
        return outcome('USER_INACTIVE', subscription, company);
    }
    if (subscription.status === 'SUSPENDED' || company.status === 'suspended') {
        return outcome('SUSPENDED', subscription, company);
    }
    if (isCoherentPendingEmailGraph(input)) {
        return outcome('EMAIL_UNVERIFIED', subscription, company);
    }
    if (isCoherentPendingAdminGraph(input)) {
        return outcome('PENDING_ADMIN_APPROVAL', subscription, company);
    }
    if (subscription.status === 'PENDING_EMAIL_VERIFICATION'
        || subscription.status === 'PENDING_ADMIN_APPROVAL') {
        return outcome('SUSPENDED', subscription, company);
    }
    if (!isDate(user.createdAt) || !isUserAuthenticationEligible(user)) {
        return outcome('USER_INACTIVE', subscription, company);
    }
    if (!approvedEnrollmentIsCoherent(enrollment, user, now)) {
        return outcome('SUSPENDED', subscription, company);
    }

    const graceIsCurrent = explicitGraceIsCurrent(subscription, now);
    if (subscription.status === 'TRIALING') {
        const trialStartedAt = subscription.trialStartedAt;
        const trialEndsAt = subscription.trialEndsAt;
        if (!trialStartedAt || !trialEndsAt) {
            return outcome('SUSPENDED', subscription, company);
        }
        const trialSubscription = { ...subscription, trialStartedAt, trialEndsAt };
        if (!companyTrialMirrorIsCoherent(company, trialSubscription)
            || !trialApprovalClockIsCoherent(trialSubscription, enrollment)
            || (subscription.currentPeriodEnd !== null
                && !sameInstant(subscription.currentPeriodEnd, trialEndsAt))) {
            return outcome('SUSPENDED', subscription, company);
        }
        if (now.getTime() < trialEndsAt.getTime()) {
            return outcome('TRIAL', subscription, company);
        }
        return outcome(graceIsCurrent ? 'READ_ONLY_GRACE' : 'TRIAL_ENDED', subscription, company);
    }

    if (subscription.status === 'ACTIVE') {
        if (subscription.endedAt !== null || !companyActiveMirrorIsCoherent(company, subscription, now)) {
            return outcome('SUSPENDED', subscription, company);
        }
        if (subscription.currentPeriodEnd !== null
            && now.getTime() >= subscription.currentPeriodEnd.getTime()) {
            return outcome(graceIsCurrent ? 'READ_ONLY_GRACE' : 'SUSPENDED', subscription, company);
        }
        return outcome('ACTIVE', subscription, company);
    }

    if (subscription.status === 'EXPIRED'
        && subscription.trialEndsAt !== null
        && companyTerminalMirrorIsCoherent(company, 'EXPIRED')) {
        return outcome(graceIsCurrent ? 'READ_ONLY_GRACE' : 'TRIAL_ENDED', subscription, company);
    }
    if ((subscription.status === 'PAST_DUE'
        || subscription.status === 'CANCELED'
        || subscription.status === 'EXPIRED')
        && companyTerminalMirrorIsCoherent(company, subscription.status)
        && graceIsCurrent) {
        return outcome('READ_ONLY_GRACE', subscription, company);
    }
    return outcome('SUSPENDED', subscription, company);
}
