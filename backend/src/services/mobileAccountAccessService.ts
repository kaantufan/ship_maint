import {
    MobileAccountAccessSchema,
    MobileAccountSupportSchema,
    type MobileAccountAccess,
    type MobileAccountAccessState,
} from '@neryth/shared/mobile';

const SUBSCRIPTION_STATUSES = [
    'PENDING_EMAIL_VERIFICATION',
    'PENDING_ADMIN_APPROVAL',
    'TRIALING',
    'ACTIVE',
    'PAST_DUE',
    'SUSPENDED',
    'CANCELED',
    'EXPIRED',
] as const;
const SUBSCRIPTION_SOURCES = ['SELF_SERVICE', 'ADMIN', 'PADDLE', 'MIGRATION'] as const;
const ENROLLMENT_STATUSES = [
    'PENDING_EMAIL_VERIFICATION',
    'PENDING_ADMIN_APPROVAL',
    'APPROVED',
    'REJECTED',
    'EXPIRED',
    'CANCELED',
] as const;
const USER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
const USER_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'] as const;
const SELF_SERVICE_TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

type SubscriptionStatus = typeof SUBSCRIPTION_STATUSES[number];
type SubscriptionSource = typeof SUBSCRIPTION_SOURCES[number];
type EnrollmentStatus = typeof ENROLLMENT_STATUSES[number];
type UserStatus = typeof USER_STATUSES[number];
type UserRole = typeof USER_ROLES[number];

/** Mirrors the exact cutoff owned by userAuthorizationVersion.ts. */
const LEGACY_OWNER_ADMIN_CUTOFF = new Date('2026-07-14T00:00:00.000Z');

export interface MobileAccountAccessSubscription {
    companyId: unknown;
    status: unknown;
    source: unknown;
    trialStartedAt: unknown;
    trialEndsAt: unknown;
    readOnlyEndsAt: unknown;
    currentPeriodEnd: unknown;
    canceledAt: unknown;
    endedAt: unknown;
}

export interface MobileAccountAccessEnrollment {
    companyId: unknown;
    status: unknown;
    ownerUserId: unknown;
    verifiedAt: unknown;
    reviewRequestedAt: unknown;
    reviewedAt: unknown;
    reviewedByAdminId: unknown;
    approvedTrialDays: unknown;
}

export interface MobileAccountAccessCompany {
    id: unknown;
    isActive: unknown;
    status: unknown;
    suspendedAt: unknown;
    subscriptionStartDate: unknown;
    subscriptionEndDate: unknown;
    trialEndsAt: unknown;
    supportEmail: unknown;
    supportUrl: unknown;
}

export interface MobileAccountAccessUser {
    id: unknown;
    companyId: unknown;
    status: unknown;
    role: unknown;
    invitedById: unknown;
    passwordHash: unknown;
    emailVerified: unknown;
    createdAt: unknown;
    isActive: unknown;
    deletedAt: unknown;
    mobileDeletionRequestedAt: unknown;
}

export interface MobileAccountAccessInput {
    now: unknown;
    subscription: MobileAccountAccessSubscription | null;
    enrollment: MobileAccountAccessEnrollment | null;
    company: MobileAccountAccessCompany | null;
    user: MobileAccountAccessUser | null;
}

interface CanonicalSubscription {
    companyId: string;
    status: SubscriptionStatus;
    source: SubscriptionSource;
    trialStartedAt: Date | null;
    trialEndsAt: Date | null;
    readOnlyEndsAt: Date | null;
    currentPeriodEnd: Date | null;
    canceledAt: Date | null;
    endedAt: Date | null;
}

interface CanonicalEnrollment {
    companyId: string;
    status: EnrollmentStatus;
    ownerUserId: string;
    verifiedAt: Date | null;
    reviewRequestedAt: Date | null;
    reviewedAt: Date | null;
    reviewedByAdminId: string | null;
    approvedTrialDays: number | null;
}

interface CanonicalCompany {
    id: string;
    isActive: boolean;
    status: string;
    suspendedAt: Date | null;
    subscriptionStartDate: Date | null;
    subscriptionEndDate: Date | null;
    trialEndsAt: Date | null;
    supportEmail: unknown;
    supportUrl: unknown;
}

interface CanonicalUser {
    id: string;
    companyId: string;
    status: UserStatus;
    role: UserRole;
    invitedById: string | null;
    passwordHash: string;
    emailVerified: boolean;
    createdAt: Date;
    isActive: boolean;
    deletedAt: Date | null;
    mobileDeletionRequestedAt: Date | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDate(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
}

function isNullableDate(value: unknown): value is Date | null {
    return value === null || isDate(value);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

function isNullableNonEmptyString(value: unknown): value is string | null {
    return value === null || isNonEmptyString(value);
}

function isOneOf<const T extends readonly string[]>(value: unknown, values: T): value is T[number] {
    return typeof value === 'string' && values.includes(value);
}

function parseSubscription(value: unknown): CanonicalSubscription | null {
    if (!isRecord(value)
        || !isNonEmptyString(value.companyId)
        || !isOneOf(value.status, SUBSCRIPTION_STATUSES)
        || !isOneOf(value.source, SUBSCRIPTION_SOURCES)
        || !isNullableDate(value.trialStartedAt)
        || !isNullableDate(value.trialEndsAt)
        || !isNullableDate(value.readOnlyEndsAt)
        || !isNullableDate(value.currentPeriodEnd)
        || !isNullableDate(value.canceledAt)
        || !isNullableDate(value.endedAt)) {
        return null;
    }
    return {
        companyId: value.companyId,
        status: value.status,
        source: value.source,
        trialStartedAt: value.trialStartedAt,
        trialEndsAt: value.trialEndsAt,
        readOnlyEndsAt: value.readOnlyEndsAt,
        currentPeriodEnd: value.currentPeriodEnd,
        canceledAt: value.canceledAt,
        endedAt: value.endedAt,
    };
}

function parseEnrollment(value: unknown): CanonicalEnrollment | null {
    if (!isRecord(value)
        || !isNonEmptyString(value.companyId)
        || !isOneOf(value.status, ENROLLMENT_STATUSES)
        || !isNonEmptyString(value.ownerUserId)
        || !isNullableDate(value.verifiedAt)
        || !isNullableDate(value.reviewRequestedAt)
        || !isNullableDate(value.reviewedAt)
        || !isNullableNonEmptyString(value.reviewedByAdminId)
        || !(value.approvedTrialDays === null
            || (Number.isSafeInteger(value.approvedTrialDays) && (value.approvedTrialDays as number) > 0))) {
        return null;
    }
    return {
        companyId: value.companyId,
        status: value.status,
        ownerUserId: value.ownerUserId,
        verifiedAt: value.verifiedAt,
        reviewRequestedAt: value.reviewRequestedAt,
        reviewedAt: value.reviewedAt,
        reviewedByAdminId: value.reviewedByAdminId,
        approvedTrialDays: value.approvedTrialDays as number | null,
    };
}

function parseCompany(value: unknown): CanonicalCompany | null {
    if (!isRecord(value)
        || !isNonEmptyString(value.id)
        || typeof value.isActive !== 'boolean'
        || !isNonEmptyString(value.status)
        || !isNullableDate(value.suspendedAt)
        || !isNullableDate(value.subscriptionStartDate)
        || !isNullableDate(value.subscriptionEndDate)
        || !isNullableDate(value.trialEndsAt)) {
        return null;
    }
    return {
        id: value.id,
        isActive: value.isActive,
        status: value.status,
        suspendedAt: value.suspendedAt,
        subscriptionStartDate: value.subscriptionStartDate,
        subscriptionEndDate: value.subscriptionEndDate,
        trialEndsAt: value.trialEndsAt,
        supportEmail: value.supportEmail,
        supportUrl: value.supportUrl,
    };
}

function parseUser(value: unknown): CanonicalUser | null {
    if (!isRecord(value)
        || !isNonEmptyString(value.id)
        || !isNonEmptyString(value.companyId)
        || !isOneOf(value.status, USER_STATUSES)
        || !isOneOf(value.role, USER_ROLES)
        || !isNullableNonEmptyString(value.invitedById)
        || typeof value.passwordHash !== 'string'
        || typeof value.emailVerified !== 'boolean'
        || !isDate(value.createdAt)
        || typeof value.isActive !== 'boolean'
        || !isNullableDate(value.deletedAt)
        || !isNullableDate(value.mobileDeletionRequestedAt)) {
        return null;
    }
    return {
        id: value.id,
        companyId: value.companyId,
        status: value.status,
        role: value.role,
        invitedById: value.invitedById,
        passwordHash: value.passwordHash,
        emailVerified: value.emailVerified,
        createdAt: value.createdAt,
        isActive: value.isActive,
        deletedAt: value.deletedAt,
        mobileDeletionRequestedAt: value.mobileDeletionRequestedAt,
    };
}

function sameInstant(left: Date | null, right: Date | null): boolean {
    return left === null ? right === null : right !== null && left.getTime() === right.getTime();
}

function atOrBefore(value: Date, boundary: Date): boolean {
    return value.getTime() <= boundary.getTime();
}

function subscriptionDatesAreValid(subscription: CanonicalSubscription, now: Date): boolean {
    const { trialStartedAt, trialEndsAt, readOnlyEndsAt, currentPeriodEnd } = subscription;
    if ((trialStartedAt === null) !== (trialEndsAt === null)) return false;
    if (trialStartedAt && !atOrBefore(trialStartedAt, now)) return false;
    if (trialStartedAt && trialEndsAt && trialEndsAt.getTime() <= trialStartedAt.getTime()) return false;
    if (trialEndsAt && readOnlyEndsAt && readOnlyEndsAt.getTime() < trialEndsAt.getTime()) return false;
    if (currentPeriodEnd && readOnlyEndsAt && readOnlyEndsAt.getTime() < currentPeriodEnd.getTime()) return false;
    return true;
}

function normalizeSupportEmail(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const candidate = value.trim().toLowerCase();
    return MobileAccountSupportSchema.shape.email.safeParse(candidate).success ? candidate : null;
}

function normalizeSupportUrl(value: unknown): string | null {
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

function accessDates(subscription: CanonicalSubscription | null) {
    return {
        trialStartedAt: subscription?.trialStartedAt?.toISOString() ?? null,
        trialEndsAt: subscription?.trialEndsAt?.toISOString() ?? null,
        readOnlyEndsAt: subscription?.readOnlyEndsAt?.toISOString() ?? null,
    };
}

function outcome(
    state: MobileAccountAccessState,
    subscription: CanonicalSubscription | null,
    company: CanonicalCompany | null,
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
            email: normalizeSupportEmail(company?.supportEmail),
            url: normalizeSupportUrl(company?.supportUrl),
        },
        checkoutEnabled: false,
    });
}

function userHasExplicitHardStop(user: CanonicalUser): boolean {
    return user.status === 'REJECTED'
        || user.deletedAt !== null
        || user.mobileDeletionRequestedAt !== null;
}

function userIsEligible(user: CanonicalUser): boolean {
    if (!user.isActive || !user.emailVerified || user.passwordHash.length === 0) return false;
    if (user.status === 'APPROVED') return true;
    return user.status === 'PENDING'
        && user.role === 'ADMIN'
        && user.invitedById === null
        && user.createdAt.getTime() < LEGACY_OWNER_ADMIN_CUTOFF.getTime();
}

function lifecycleDatesAreEmpty(subscription: CanonicalSubscription): boolean {
    return subscription.trialStartedAt === null
        && subscription.trialEndsAt === null
        && subscription.readOnlyEndsAt === null
        && subscription.currentPeriodEnd === null
        && subscription.canceledAt === null
        && subscription.endedAt === null;
}

function pendingCompanyMirrorIsEmpty(company: CanonicalCompany): boolean {
    return !company.isActive
        && company.status === 'pending'
        && company.suspendedAt === null
        && company.subscriptionStartDate === null
        && company.subscriptionEndDate === null
        && company.trialEndsAt === null;
}

function isCoherentPendingEmailGraph(
    subscription: CanonicalSubscription,
    enrollment: CanonicalEnrollment | null,
    company: CanonicalCompany,
    user: CanonicalUser,
): boolean {
    return subscription.status === 'PENDING_EMAIL_VERIFICATION'
        && subscription.source === 'SELF_SERVICE'
        && lifecycleDatesAreEmpty(subscription)
        && enrollment?.status === 'PENDING_EMAIL_VERIFICATION'
        && enrollment.ownerUserId === user.id
        && enrollment.verifiedAt === null
        && enrollment.reviewRequestedAt === null
        && enrollment.reviewedAt === null
        && enrollment.reviewedByAdminId === null
        && enrollment.approvedTrialDays === null
        && pendingCompanyMirrorIsEmpty(company)
        && user.status === 'PENDING'
        && !user.isActive
        && !user.emailVerified
        && user.invitedById === null
        && user.passwordHash.length > 0;
}

function isCoherentPendingAdminGraph(
    subscription: CanonicalSubscription,
    enrollment: CanonicalEnrollment | null,
    company: CanonicalCompany,
    user: CanonicalUser,
    now: Date,
): boolean {
    return subscription.status === 'PENDING_ADMIN_APPROVAL'
        && subscription.source === 'SELF_SERVICE'
        && lifecycleDatesAreEmpty(subscription)
        && enrollment?.status === 'PENDING_ADMIN_APPROVAL'
        && enrollment.ownerUserId === user.id
        && enrollment.verifiedAt !== null
        && enrollment.reviewRequestedAt !== null
        && atOrBefore(enrollment.verifiedAt, now)
        && atOrBefore(enrollment.reviewRequestedAt, now)
        && sameInstant(enrollment.verifiedAt, enrollment.reviewRequestedAt)
        && enrollment.reviewedAt === null
        && enrollment.reviewedByAdminId === null
        && enrollment.approvedTrialDays === null
        && pendingCompanyMirrorIsEmpty(company)
        && user.status === 'PENDING'
        && !user.isActive
        && user.emailVerified
        && user.invitedById === null
        && user.passwordHash.length > 0;
}

/**
 * Open sign-up Free graph: verification activated the tenant directly, so there
 * is no admin reviewer, no trial window and no period end — it never expires.
 */
function isOpenFreeEnrollmentCoherent(
    subscription: CanonicalSubscription,
    enrollment: CanonicalEnrollment,
    now: Date,
): boolean {
    return subscription.status === 'ACTIVE'
        && subscription.source === 'SELF_SERVICE'
        && subscription.trialStartedAt === null
        && subscription.trialEndsAt === null
        && subscription.currentPeriodEnd === null
        && isOpenSignupEnrollment(enrollment, now);
}

/** Enrollment activated by e-mail verification alone (open sign-up), with no admin reviewer. */
function isOpenSignupEnrollment(enrollment: CanonicalEnrollment, now: Date): boolean {
    return enrollment.status === 'APPROVED'
        && enrollment.reviewedByAdminId === null
        && enrollment.approvedTrialDays === null
        && enrollment.verifiedAt !== null
        && enrollment.reviewRequestedAt !== null
        && enrollment.reviewedAt !== null
        && atOrBefore(enrollment.verifiedAt, now)
        && sameInstant(enrollment.verifiedAt, enrollment.reviewRequestedAt)
        && sameInstant(enrollment.verifiedAt, enrollment.reviewedAt);
}

function approvedEnrollmentIsCoherent(
    subscription: CanonicalSubscription,
    enrollment: CanonicalEnrollment | null,
    now: Date,
): boolean {
    if (!enrollment) return subscription.source !== 'SELF_SERVICE';
    if (isOpenFreeEnrollmentCoherent(subscription, enrollment, now)) return true;
    // An operator took over an open sign-up (Fleet Pilot, plan change after it): the
    // subscription mirrors are checked per status below.
    if (subscription.source === 'ADMIN' && isOpenSignupEnrollment(enrollment, now)) return true;
    if (enrollment.status !== 'APPROVED'
        || !enrollment.verifiedAt
        || !enrollment.reviewRequestedAt
        || !enrollment.reviewedAt
        || !enrollment.reviewedByAdminId
        || enrollment.approvedTrialDays === null
        || !atOrBefore(enrollment.verifiedAt, now)
        || !atOrBefore(enrollment.reviewRequestedAt, now)
        || !atOrBefore(enrollment.reviewedAt, now)) {
        return false;
    }
    if (subscription.source !== 'SELF_SERVICE') return true;
    if (subscription.trialStartedAt === null
        || subscription.trialEndsAt === null
        || enrollment.approvedTrialDays !== 30
        || !sameInstant(enrollment.verifiedAt, enrollment.reviewRequestedAt)
        || enrollment.verifiedAt.getTime() > enrollment.reviewedAt.getTime()
        || !sameInstant(enrollment.reviewedAt, subscription.trialStartedAt)) {
        return false;
    }
    return subscription.trialEndsAt.getTime() - subscription.trialStartedAt.getTime()
        === SELF_SERVICE_TRIAL_DURATION_MS;
}

function trialMirrorIsCoherent(
    subscription: CanonicalSubscription,
    company: CanonicalCompany,
): boolean {
    return subscription.trialStartedAt !== null
        && subscription.trialEndsAt !== null
        && subscription.canceledAt === null
        && subscription.endedAt === null
        && sameInstant(subscription.currentPeriodEnd, subscription.trialEndsAt)
        && company.isActive
        && company.status === 'trial'
        && company.suspendedAt === null
        && sameInstant(company.subscriptionStartDate, subscription.trialStartedAt)
        && sameInstant(company.subscriptionEndDate, subscription.trialEndsAt)
        && sameInstant(company.trialEndsAt, subscription.trialEndsAt);
}

function activeMirrorIsCoherent(
    subscription: CanonicalSubscription,
    company: CanonicalCompany,
): boolean {
    return subscription.canceledAt === null
        && subscription.endedAt === null
        && company.isActive
        && company.status === 'active'
        && company.suspendedAt === null
        && sameInstant(company.subscriptionEndDate, subscription.currentPeriodEnd)
        && sameInstant(company.trialEndsAt, subscription.trialEndsAt);
}

function pastDueMirrorIsCoherent(
    subscription: CanonicalSubscription,
    company: CanonicalCompany,
    now: Date,
): boolean {
    return subscription.currentPeriodEnd !== null
        && atOrBefore(subscription.currentPeriodEnd, now)
        && subscription.canceledAt === null
        && subscription.endedAt === null
        && company.isActive
        && company.status === 'past_due'
        && company.suspendedAt === null
        && sameInstant(company.subscriptionEndDate, subscription.currentPeriodEnd)
        && sameInstant(company.trialEndsAt, subscription.trialEndsAt);
}

function terminalStartMirrorIsCoherent(
    subscription: CanonicalSubscription,
    company: CanonicalCompany,
    endedAt: Date,
): boolean {
    if (subscription.trialStartedAt !== null) {
        return atOrBefore(subscription.trialStartedAt, endedAt)
            && sameInstant(company.subscriptionStartDate, subscription.trialStartedAt)
            && sameInstant(company.trialEndsAt, subscription.trialEndsAt);
    }
    return company.trialEndsAt === null
        && (company.subscriptionStartDate === null || atOrBefore(company.subscriptionStartDate, endedAt));
}

function canceledMirrorIsCoherent(
    subscription: CanonicalSubscription,
    company: CanonicalCompany,
    now: Date,
): boolean {
    const { canceledAt, endedAt } = subscription;
    return canceledAt !== null
        && endedAt !== null
        && atOrBefore(canceledAt, now)
        && sameInstant(canceledAt, endedAt)
        && !company.isActive
        && company.status === 'canceled'
        && sameInstant(company.suspendedAt, endedAt)
        && sameInstant(company.subscriptionEndDate, endedAt)
        && terminalStartMirrorIsCoherent(subscription, company, endedAt);
}

function expiredMirrorIsCoherent(
    subscription: CanonicalSubscription,
    company: CanonicalCompany,
    now: Date,
): boolean {
    const { endedAt } = subscription;
    if (subscription.canceledAt !== null
        || endedAt === null
        || !atOrBefore(endedAt, now)
        || company.isActive
        || company.status !== 'expired'
        || !sameInstant(company.suspendedAt, endedAt)
        || !sameInstant(company.subscriptionEndDate, endedAt)
        || !terminalStartMirrorIsCoherent(subscription, company, endedAt)
        || (subscription.currentPeriodEnd !== null && !atOrBefore(subscription.currentPeriodEnd, endedAt))
        || (subscription.trialEndsAt !== null
            && !atOrBefore(subscription.trialEndsAt, endedAt))) {
        return false;
    }
    return subscription.trialEndsAt === null
        || sameInstant(subscription.currentPeriodEnd, subscription.trialEndsAt);
}

function graceIsCurrent(subscription: CanonicalSubscription, now: Date): boolean {
    return subscription.readOnlyEndsAt !== null
        && now.getTime() < subscription.readOnlyEndsAt.getTime();
}

function readScopeId(value: unknown, field: string): string | null {
    try {
        if (!isRecord(value)) return null;
        const candidate = value[field];
        return isNonEmptyString(candidate) ? candidate : null;
    } catch {
        return null;
    }
}

function inputScopeIsCoherent(
    input: MobileAccountAccessInput,
): boolean {
    const companyId = readScopeId(input.company, 'id');
    const subscriptionCompanyId = readScopeId(input.subscription, 'companyId');
    const userCompanyId = readScopeId(input.user, 'companyId');
    const enrollmentCompanyId = input.enrollment === null
        ? companyId
        : readScopeId(input.enrollment, 'companyId');
    return companyId !== null
        && subscriptionCompanyId === companyId
        && userCompanyId === companyId
        && enrollmentCompanyId === companyId;
}

/**
 * Pure account policy. Subscription owns lifecycle state; company contributes
 * only fail-closed mirrors, suspension markers, and normalized support data.
 */
export function classifyMobileAccountAccess(input: MobileAccountAccessInput): MobileAccountAccess {
    if (!inputScopeIsCoherent(input)) {
        return outcome('SUSPENDED', null, null);
    }

    const now = isDate(input.now) ? input.now : null;
    const subscription = parseSubscription(input.subscription);
    const company = parseCompany(input.company);
    if (!now || !subscription || !company) {
        return outcome('SUSPENDED', null, company);
    }
    if (!subscriptionDatesAreValid(subscription, now)) {
        return outcome('SUSPENDED', null, company);
    }

    const user = parseUser(input.user);
    const enrollment = input.enrollment === null ? null : parseEnrollment(input.enrollment);
    if (!user) return outcome('USER_INACTIVE', subscription, company);
    if (input.enrollment !== null && !enrollment) return outcome('SUSPENDED', subscription, company);
    if (userHasExplicitHardStop(user) || enrollment?.status === 'REJECTED') {
        return outcome('USER_INACTIVE', subscription, company);
    }
    if (subscription.status === 'SUSPENDED' || company.status === 'suspended') {
        return outcome('SUSPENDED', subscription, company);
    }

    if (isCoherentPendingEmailGraph(subscription, enrollment, company, user)) {
        return outcome('EMAIL_UNVERIFIED', subscription, company);
    }
    if (isCoherentPendingAdminGraph(subscription, enrollment, company, user, now)) {
        return outcome('PENDING_ADMIN_APPROVAL', subscription, company);
    }
    if (subscription.status === 'PENDING_EMAIL_VERIFICATION'
        || subscription.status === 'PENDING_ADMIN_APPROVAL') {
        return outcome('SUSPENDED', subscription, company);
    }

    if (!userIsEligible(user)) return outcome('USER_INACTIVE', subscription, company);
    if (!approvedEnrollmentIsCoherent(subscription, enrollment, now)) {
        return outcome('SUSPENDED', subscription, company);
    }

    const hasGrace = graceIsCurrent(subscription, now);
    if (subscription.status === 'TRIALING') {
        if (!trialMirrorIsCoherent(subscription, company)) return outcome('SUSPENDED', subscription, company);
        if (now.getTime() < subscription.trialEndsAt!.getTime()) {
            return outcome('TRIAL', subscription, company);
        }
        return outcome(hasGrace ? 'READ_ONLY_GRACE' : 'TRIAL_ENDED', subscription, company);
    }

    if (subscription.status === 'ACTIVE') {
        if (!activeMirrorIsCoherent(subscription, company)) return outcome('SUSPENDED', subscription, company);
        if (subscription.currentPeriodEnd
            && now.getTime() >= subscription.currentPeriodEnd.getTime()) {
            return outcome(hasGrace ? 'READ_ONLY_GRACE' : 'SUSPENDED', subscription, company);
        }
        return outcome('ACTIVE', subscription, company);
    }

    if (subscription.status === 'PAST_DUE') {
        if (!pastDueMirrorIsCoherent(subscription, company, now)) {
            return outcome('SUSPENDED', subscription, company);
        }
        return outcome(hasGrace ? 'READ_ONLY_GRACE' : 'SUSPENDED', subscription, company);
    }

    if (subscription.status === 'CANCELED') {
        if (!canceledMirrorIsCoherent(subscription, company, now)) {
            return outcome('SUSPENDED', subscription, company);
        }
        return outcome(hasGrace ? 'READ_ONLY_GRACE' : 'SUSPENDED', subscription, company);
    }

    if (subscription.status === 'EXPIRED') {
        if (!expiredMirrorIsCoherent(subscription, company, now)) {
            return outcome('SUSPENDED', subscription, company);
        }
        if (subscription.trialEndsAt !== null) {
            return outcome(hasGrace ? 'READ_ONLY_GRACE' : 'TRIAL_ENDED', subscription, company);
        }
        return outcome(hasGrace ? 'READ_ONLY_GRACE' : 'SUSPENDED', subscription, company);
    }

    return outcome('SUSPENDED', subscription, company);
}
