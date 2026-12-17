import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import {
    NotificationDeliveryStatus,
    Prisma,
    SelfServiceEnrollmentStatus,
    SubscriptionActorType,
    SubscriptionEventType,
    SubscriptionProvider,
    SubscriptionSource,
    SubscriptionStatus,
} from '@prisma/client';
import { prisma } from '../config/database';
import { PLAN_DEFINITIONS } from './planDefinitions';
import { normalizeTaxId, taxIdDigest } from '../utils/taxId';

const EVALUATION_PLAN_CODE = 'evaluation';
const FREE_PLAN_CODE = 'free';
export const OPEN_SIGNUP_DECISION_REASON = 'OPEN_SELF_REGISTRATION';
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

type SubscriptionDb = Prisma.TransactionClient | typeof prisma;

export interface SubscriptionTransaction {
    company: Pick<Prisma.TransactionClient['company'], 'findFirst' | 'updateMany'>;
    subscription: Pick<Prisma.TransactionClient['subscription'], 'findFirst' | 'create' | 'updateMany'>;
    subscriptionEvent: Pick<Prisma.TransactionClient['subscriptionEvent'], 'findFirst' | 'create'>;
    selfServiceEnrollment: Pick<
        Prisma.TransactionClient['selfServiceEnrollment'],
        'findFirst' | 'create' | 'updateMany'
    >;
}

export interface PasswordChoiceEvidenceReader {
    activityLog: Pick<Prisma.TransactionClient['activityLog'], 'findFirst'>;
    notificationOutbox: Pick<Prisma.TransactionClient['notificationOutbox'], 'findFirst'>;
}

export interface EvaluationLifecycleTransaction extends SubscriptionTransaction, PasswordChoiceEvidenceReader {
    $queryRaw: Prisma.TransactionClient['$queryRaw'];
    user: Pick<Prisma.TransactionClient['user'], 'findFirst' | 'updateMany'>;
}

// Type-checked against the outbox constant without loading the mail stack here.
const PASSWORD_RESET_NOTICE: typeof import('./securityEventOutboxService').SECURITY_PASSWORD_RESET = 'SECURITY_PASSWORD_RESET';

/** Which mailbox-backed step replaced a self-registered owner's sign-up password. */
export type PasswordChoiceProof = 'initial-setup' | 'reset' | 'reset-notice' | 'retired';

/**
 * AUTHN-16 (review Y-1): proof that a self-registered owner's password was chosen
 * by whoever controls the verified mailbox, not merely by someone who knows the
 * sign-up password. Only three things count:
 *   - PASSWORD_CHANGED with flow 'initial-setup': set-password, whose token comes
 *     from the emailed verification link;
 *   - PASSWORD_RESET: the emailed reset link (or this release's one-off rotation);
 *   - a confirmed reset notice, confirmed only by redeeming the emailed reset token.
 * A change made while signed in (change-password, also during impersonation) is
 * not proof: the sign-up password is enough to make it.
 */
export async function ownerPasswordChoiceProof(
    tx: PasswordChoiceEvidenceReader,
    owner: { companyId: string; userId: string },
): Promise<PasswordChoiceProof | null> {
    const ownerRows = { companyId: owner.companyId, entityType: 'User', entityId: owner.userId, outcome: 'SUCCESS' };
    const setup = await tx.activityLog.findFirst({
        where: { ...ownerRows, eventCode: 'PASSWORD_CHANGED', metadata: { path: ['flow'], equals: 'initial-setup' } },
        select: { id: true },
    });
    if (setup) return 'initial-setup';
    const reset = await tx.activityLog.findFirst({
        where: { ...ownerRows, eventCode: 'PASSWORD_RESET' },
        select: { metadata: true },
        orderBy: { createdAt: 'asc' },
    });
    if (reset) {
        const flow = reset.metadata && typeof reset.metadata === 'object' && !Array.isArray(reset.metadata)
            ? (reset.metadata as Record<string, unknown>).flow
            : undefined;
        return flow === 'sign-up-password-retired' ? 'retired' : 'reset';
    }
    const confirmedReset = await tx.notificationOutbox.findFirst({
        where: {
            companyId: owner.companyId,
            recipientId: owner.userId,
            eventType: PASSWORD_RESET_NOTICE,
            deliveryStatus: NotificationDeliveryStatus.CONFIRMED,
        },
        select: { id: true },
    });
    return confirmedReset ? 'reset-notice' : null;
}

/** A bcrypt hash of 32 random bytes: no one can sign in with it, and checking it costs what a real one does. */
export function unusablePasswordHash(): Promise<string> {
    return bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12);
}

export class SubscriptionLifecycleError extends Error {
    constructor(public readonly code: string) {
        super(code);
        this.name = 'SubscriptionLifecycleError';
    }
}

export interface CreatePendingEvaluationInput {
    companyId: string;
    ownerUserId: string;
    /** Mailbox digest (+tag and Gmail dots folded); stored on the enrollment. */
    emailHash: string;
    /** Digest of the exact address; also blocks rows stored before mailbox folding. */
    exactEmailHash?: string;
    termsVersion: string;
    privacyVersion: string;
    marketingConsent: boolean;
    now: Date;
    enrollmentExpiresAt: Date;
    /** Optional server-HMAC idempotency material; never a raw client key. */
    requestKeyHash?: string;
    requestFingerprint?: string;
    /** Backward-compatible explicit consent time; defaults to now. */
    consentedAt?: Date;
    /** Plan the tenant starts on; `free` is the permanent open-sign-up plan. */
    planCode?: typeof EVALUATION_PLAN_CODE | typeof FREE_PLAN_CODE;
}

function assertPendingInput(input: CreatePendingEvaluationInput): void {
    const optionalHashesValid = (
        input.requestKeyHash === undefined
        && input.requestFingerprint === undefined
    ) || (
        typeof input.requestKeyHash === 'string'
        && SHA256_HEX_PATTERN.test(input.requestKeyHash)
        && typeof input.requestFingerprint === 'string'
        && SHA256_HEX_PATTERN.test(input.requestFingerprint)
    );
    const consentedAt = input.consentedAt ?? input.now;
    if (
        !input.companyId
        || !input.ownerUserId
        || !SHA256_HEX_PATTERN.test(input.emailHash)
        || (input.exactEmailHash !== undefined && !SHA256_HEX_PATTERN.test(input.exactEmailHash))
        || !optionalHashesValid
        || !input.termsVersion.trim()
        || !input.privacyVersion.trim()
        || !(input.now instanceof Date)
        || !Number.isFinite(input.now.getTime())
        || !(consentedAt instanceof Date)
        || !Number.isFinite(consentedAt.getTime())
        || consentedAt > input.now
        || !(input.enrollmentExpiresAt instanceof Date)
        || !Number.isFinite(input.enrollmentExpiresAt.getTime())
        || input.enrollmentExpiresAt <= input.now
    ) {
        throw new SubscriptionLifecycleError('INVALID_ENROLLMENT_INPUT');
    }
}

/**
 * Adds the lifecycle rows to a company and first user that were created earlier
 * in the caller's registration transaction. The unique email HMAC is a global
 * anti-abuse claim; every subscription mutation remains company-scoped.
 */
export async function createPendingEvaluation(
    tx: SubscriptionTransaction,
    input: CreatePendingEvaluationInput,
) {
    assertPendingInput(input);
    const existingEnrollment = await tx.selfServiceEnrollment.findFirst({
        where: {
            OR: [
                { emailHash: { in: [...new Set([input.emailHash, input.exactEmailHash ?? input.emailHash])] } },
                ...(input.requestKeyHash ? [{ requestKeyHash: input.requestKeyHash }] : []),
            ],
        },
        select: {
            id: true,
            companyId: true,
            ownerUserId: true,
            subscriptionId: true,
            emailHash: true,
            requestKeyHash: true,
            requestFingerprint: true,
            termsVersion: true,
            privacyVersion: true,
            status: true,
        },
    });
    if (existingEnrollment) {
        const sameRequest = existingEnrollment.companyId === input.companyId
            && existingEnrollment.ownerUserId === input.ownerUserId
            && existingEnrollment.emailHash === input.emailHash
            && (!input.requestKeyHash || (
                existingEnrollment.requestKeyHash === input.requestKeyHash
                && existingEnrollment.requestFingerprint === input.requestFingerprint
            ));
        if (!sameRequest) {
            throw new SubscriptionLifecycleError('EVALUATION_ALREADY_CLAIMED');
        }
        const subscription = await tx.subscription.findFirst({
            where: {
                id: existingEnrollment.subscriptionId,
                companyId: input.companyId,
            },
        });
        if (!subscription) {
            throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
        }
        return { created: false, subscription, enrollment: existingEnrollment };
    }

    const company = await tx.company.findFirst({
        where: { id: input.companyId },
        select: { id: true },
    });
    if (!company) throw new SubscriptionLifecycleError('COMPANY_NOT_FOUND');

    const planCode = input.planCode ?? EVALUATION_PLAN_CODE;
    const bounded = await tx.company.updateMany({
        where: { id: input.companyId },
        data: {
            plan: planCode,
            maxUsers: PLAN_DEFINITIONS[planCode].maxUsers,
            maxFacilities: PLAN_DEFINITIONS[planCode].maxFacilities,
        },
    });
    if (bounded.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');

    const subscription = await tx.subscription.create({
        data: {
            companyId: input.companyId,
            planCode,
            status: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            source: SubscriptionSource.SELF_SERVICE,
            provider: SubscriptionProvider.NONE,
            version: 1,
        },
    });
    const consentedAt = input.consentedAt ?? input.now;
    const enrollment = await tx.selfServiceEnrollment.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            ownerUserId: input.ownerUserId,
            emailHash: input.emailHash,
            requestKeyHash: input.requestKeyHash,
            requestFingerprint: input.requestFingerprint,
            status: SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION,
            termsVersion: input.termsVersion.trim(),
            privacyVersion: input.privacyVersion.trim(),
            consentedAt,
            marketingConsent: input.marketingConsent,
            marketingConsentedAt: input.marketingConsent ? consentedAt : null,
            expiresAt: input.enrollmentExpiresAt,
        },
    });
    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            type: SubscriptionEventType.CREATED,
            fromStatus: null,
            toStatus: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            actorType: SubscriptionActorType.SYSTEM,
            actorId: null,
            reasonCode: 'SELF_SERVICE_ENROLLMENT_CREATED',
            metadata: {
                termsVersion: input.termsVersion.trim(),
                privacyVersion: input.privacyVersion.trim(),
                marketingConsent: input.marketingConsent,
            },
            dedupeKey: `enrollment-created:${input.ownerUserId}`,
            occurredAt: input.now,
        },
    });
    return { created: true, subscription, enrollment };
}

export interface MarkEvaluationEmailVerifiedInput {
    companyId: string;
    ownerUserId: string;
    now: Date;
    eventDedupeKey?: string;
}

function assertValidTimestamp(now: Date): void {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
        throw new SubscriptionLifecycleError('INVALID_EVALUATION_INPUT');
    }
}

export async function markEvaluationEmailVerified(
    tx: EvaluationLifecycleTransaction,
    input: MarkEvaluationEmailVerifiedInput,
) {
    assertValidTimestamp(input.now);
    if (!input.companyId || !input.ownerUserId) {
        throw new SubscriptionLifecycleError('INVALID_EVALUATION_INPUT');
    }
    const enrollment = await tx.selfServiceEnrollment.findFirst({
        where: { companyId: input.companyId, ownerUserId: input.ownerUserId },
        select: {
            id: true,
            companyId: true,
            subscriptionId: true,
            ownerUserId: true,
            status: true,
            expiresAt: true,
            verifiedAt: true,
            reviewRequestedAt: true,
        },
    });
    if (!enrollment) throw new SubscriptionLifecycleError('ENROLLMENT_NOT_FOUND');
    if (
        enrollment.status === SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION
        && enrollment.expiresAt <= input.now
    ) {
        throw new SubscriptionLifecycleError('ENROLLMENT_EXPIRED');
    }

    const subscription = await tx.subscription.findFirst({
        where: { id: enrollment.subscriptionId, companyId: input.companyId },
    });
    if (!subscription) throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
    if (
        enrollment.status === SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL
        && subscription.status === SubscriptionStatus.PENDING_ADMIN_APPROVAL
    ) {
        return { transitioned: false, subscription, enrollment };
    }
    if (
        enrollment.status !== SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION
        || subscription.status !== SubscriptionStatus.PENDING_EMAIL_VERIFICATION
    ) {
        throw new SubscriptionLifecycleError('INVALID_ENROLLMENT_STATE');
    }

    const [owner, company] = await Promise.all([
        tx.user.findFirst({
            where: { id: input.ownerUserId, companyId: input.companyId },
            select: {
                id: true,
                companyId: true,
                status: true,
                isActive: true,
                emailVerified: true,
            },
        }),
        tx.company.findFirst({
            where: { id: input.companyId },
            select: {
                id: true,
                plan: true,
                status: true,
                isActive: true,
                subscriptionStartDate: true,
                subscriptionEndDate: true,
                trialEndsAt: true,
            },
        }),
    ]);
    if (
        !owner
        || owner.companyId !== input.companyId
        || owner.status !== 'PENDING'
        || owner.isActive
        || !owner.emailVerified
    ) {
        throw new SubscriptionLifecycleError('EVALUATION_OWNER_NOT_VERIFIED');
    }
    if (
        !company
        || company.plan !== EVALUATION_PLAN_CODE
        || company.status !== 'pending'
        || company.isActive
        || company.subscriptionStartDate !== null
        || company.subscriptionEndDate !== null
        || company.trialEndsAt !== null
    ) {
        throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');
    }

    const transitioned = await tx.subscription.updateMany({
        where: {
            id: subscription.id,
            companyId: input.companyId,
            status: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            version: subscription.version,
        },
        data: {
            status: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            version: { increment: 1 },
        },
    });
    if (transitioned.count !== 1) throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');

    const enrollmentUpdated = await tx.selfServiceEnrollment.updateMany({
        where: {
            id: enrollment.id,
            companyId: input.companyId,
            subscriptionId: subscription.id,
            status: SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION,
        },
        data: {
            status: SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL,
            verifiedAt: input.now,
            reviewRequestedAt: input.now,
        },
    });
    if (enrollmentUpdated.count !== 1) throw new SubscriptionLifecycleError('ENROLLMENT_CONFLICT');

    const dedupeBase = input.eventDedupeKey ?? `email-verified:${input.ownerUserId}`;
    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            type: SubscriptionEventType.EMAIL_VERIFIED,
            fromStatus: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            toStatus: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            actorType: SubscriptionActorType.USER,
            actorId: input.ownerUserId,
            reasonCode: 'EMAIL_VERIFIED',
            dedupeKey: dedupeBase,
            occurredAt: input.now,
        },
    });
    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            type: SubscriptionEventType.APPROVAL_REQUESTED,
            fromStatus: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            toStatus: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            actorType: SubscriptionActorType.SYSTEM,
            actorId: null,
            reasonCode: 'MANUAL_EVALUATION_APPROVAL_REQUIRED',
            dedupeKey: `${dedupeBase}:approval-requested`,
            occurredAt: input.now,
        },
    });

    return {
        transitioned: true,
        subscription: {
            ...subscription,
            status: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            version: subscription.version + 1,
        },
        enrollment: {
            ...enrollment,
            status: SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL,
            verifiedAt: input.now,
            reviewRequestedAt: input.now,
        },
    };
}

/**
 * Open sign-up: e-mail verification activates the permanent Free plan in one
 * step, with no admin approval and no expiry (all period/trial dates stay null).
 * Idempotent: an already-activated graph returns `transitioned: false`.
 */
export async function activateFreeSelfRegistration(
    tx: EvaluationLifecycleTransaction,
    input: MarkEvaluationEmailVerifiedInput,
) {
    assertValidTimestamp(input.now);
    if (!input.companyId || !input.ownerUserId) {
        throw new SubscriptionLifecycleError('INVALID_EVALUATION_INPUT');
    }
    const enrollment = await tx.selfServiceEnrollment.findFirst({
        where: { companyId: input.companyId, ownerUserId: input.ownerUserId },
        select: {
            id: true,
            companyId: true,
            subscriptionId: true,
            ownerUserId: true,
            status: true,
            expiresAt: true,
            verifiedAt: true,
            reviewRequestedAt: true,
        },
    });
    if (!enrollment) throw new SubscriptionLifecycleError('ENROLLMENT_NOT_FOUND');
    const subscription = await tx.subscription.findFirst({
        where: { id: enrollment.subscriptionId, companyId: input.companyId },
    });
    if (!subscription) throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
    if (
        enrollment.status === SelfServiceEnrollmentStatus.APPROVED
        && subscription.status === SubscriptionStatus.ACTIVE
    ) {
        return { transitioned: false, subscription, enrollment };
    }
    if (
        enrollment.status !== SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION
        || subscription.status !== SubscriptionStatus.PENDING_EMAIL_VERIFICATION
    ) {
        throw new SubscriptionLifecycleError('INVALID_ENROLLMENT_STATE');
    }
    if (enrollment.expiresAt <= input.now) throw new SubscriptionLifecycleError('ENROLLMENT_EXPIRED');

    const [owner, company] = await Promise.all([
        tx.user.findFirst({
            where: { id: input.ownerUserId, companyId: input.companyId },
            select: { id: true, companyId: true, status: true, isActive: true, emailVerified: true },
        }),
        tx.company.findFirst({
            where: { id: input.companyId },
            select: {
                id: true,
                plan: true,
                status: true,
                isActive: true,
                subscriptionStartDate: true,
                subscriptionEndDate: true,
                trialEndsAt: true,
            },
        }),
    ]);
    if (
        !owner
        || owner.companyId !== input.companyId
        || owner.status !== 'PENDING'
        || owner.isActive
        || !owner.emailVerified
    ) {
        throw new SubscriptionLifecycleError('EVALUATION_OWNER_NOT_VERIFIED');
    }
    if (
        !company
        || company.plan !== FREE_PLAN_CODE
        || company.status !== 'pending'
        || company.isActive
        || company.subscriptionStartDate !== null
        || company.subscriptionEndDate !== null
        || company.trialEndsAt !== null
    ) {
        throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');
    }

    const activated = await tx.subscription.updateMany({
        where: {
            id: subscription.id,
            companyId: input.companyId,
            status: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            version: subscription.version,
        },
        data: {
            status: SubscriptionStatus.ACTIVE,
            startedAt: input.now,
            trialStartedAt: null,
            trialEndsAt: null,
            currentPeriodStart: null,
            currentPeriodEnd: null,
            version: { increment: 1 },
        },
    });
    if (activated.count !== 1) throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');

    const enrollmentUpdated = await tx.selfServiceEnrollment.updateMany({
        where: {
            id: enrollment.id,
            companyId: input.companyId,
            subscriptionId: subscription.id,
            status: SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION,
        },
        data: {
            status: SelfServiceEnrollmentStatus.APPROVED,
            verifiedAt: input.now,
            reviewRequestedAt: input.now,
            reviewedAt: input.now,
            reviewedByAdminId: null,
            decisionReason: OPEN_SIGNUP_DECISION_REASON,
            approvedTrialDays: null,
            completedAt: input.now,
        },
    });
    if (enrollmentUpdated.count !== 1) throw new SubscriptionLifecycleError('ENROLLMENT_CONFLICT');

    const ownerUpdated = await tx.user.updateMany({
        where: {
            id: input.ownerUserId,
            companyId: input.companyId,
            status: 'PENDING',
            isActive: false,
            emailVerified: true,
        },
        data: { status: 'APPROVED', isActive: true },
    });
    if (ownerUpdated.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');

    const companyUpdated = await tx.company.updateMany({
        where: { id: input.companyId, plan: FREE_PLAN_CODE, status: 'pending', isActive: false },
        data: {
            status: 'active',
            isActive: true,
            subscriptionStartDate: input.now,
            subscriptionEndDate: null,
            trialEndsAt: null,
            suspendedAt: null,
            suspendedReason: null,
        },
    });
    if (companyUpdated.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');

    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            type: SubscriptionEventType.ACTIVATED,
            fromStatus: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            toStatus: SubscriptionStatus.ACTIVE,
            actorType: SubscriptionActorType.USER,
            actorId: input.ownerUserId,
            reasonCode: OPEN_SIGNUP_DECISION_REASON,
            metadata: { planCode: FREE_PLAN_CODE },
            dedupeKey: input.eventDedupeKey ?? `email-verified:${input.ownerUserId}`,
            occurredAt: input.now,
        },
    });

    return {
        transitioned: true,
        subscription: {
            ...subscription,
            status: SubscriptionStatus.ACTIVE,
            startedAt: input.now,
            version: subscription.version + 1,
        },
        enrollment: {
            ...enrollment,
            status: SelfServiceEnrollmentStatus.APPROVED,
            verifiedAt: input.now,
            reviewRequestedAt: input.now,
        },
    };
}

interface LockedEvaluationGraph {
    enrollment: Awaited<ReturnType<SubscriptionTransaction['selfServiceEnrollment']['findFirst']>> & {
        id: string;
        companyId: string;
        subscriptionId: string;
        ownerUserId: string;
    };
    subscription: NonNullable<Awaited<ReturnType<SubscriptionTransaction['subscription']['findFirst']>>>;
    company: NonNullable<Awaited<ReturnType<SubscriptionTransaction['company']['findFirst']>>>;
    owner: NonNullable<Awaited<ReturnType<EvaluationLifecycleTransaction['user']['findFirst']>>>;
}

async function lockEvaluationGraph(
    tx: EvaluationLifecycleTransaction,
    enrollmentId: string,
): Promise<LockedEvaluationGraph> {
    if (!enrollmentId) throw new SubscriptionLifecycleError('INVALID_EVALUATION_INPUT');
    if (typeof tx.$queryRaw !== 'function') {
        throw new SubscriptionLifecycleError('EVALUATION_LOCK_UNAVAILABLE');
    }
    await tx.$queryRaw(Prisma.sql`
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
        WHERE enrollment."id" = ${enrollmentId}
        FOR UPDATE OF enrollment, subscription, company, owner_user
    `);

    const enrollment = await tx.selfServiceEnrollment.findFirst({
        where: { id: enrollmentId },
        select: {
            id: true,
            companyId: true,
            subscriptionId: true,
            ownerUserId: true,
            status: true,
            expiresAt: true,
            verifiedAt: true,
            reviewRequestedAt: true,
            reviewedAt: true,
            reviewedByAdminId: true,
            approvedTrialDays: true,
        },
    });
    if (!enrollment) throw new SubscriptionLifecycleError('EVALUATION_NOT_FOUND');

    const [subscription, company, owner] = await Promise.all([
        tx.subscription.findFirst({
            where: { id: enrollment.subscriptionId, companyId: enrollment.companyId },
        }),
        tx.company.findFirst({
            where: { id: enrollment.companyId },
            select: {
                id: true,
                plan: true,
                status: true,
                isActive: true,
                subscriptionStartDate: true,
                subscriptionEndDate: true,
                trialEndsAt: true,
            },
        }),
        tx.user.findFirst({
            where: { id: enrollment.ownerUserId, companyId: enrollment.companyId },
            select: {
                id: true,
                companyId: true,
                status: true,
                isActive: true,
                emailVerified: true,
            },
        }),
    ]);
    if (
        !subscription
        || !company
        || !owner
        || subscription.companyId !== enrollment.companyId
        || owner.companyId !== enrollment.companyId
    ) {
        throw new SubscriptionLifecycleError('EVALUATION_TENANT_MISMATCH');
    }
    return { enrollment, subscription, company, owner } as LockedEvaluationGraph;
}

function assertPendingApprovalGraph(graph: LockedEvaluationGraph): void {
    if (
        graph.enrollment.status !== SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL
        || graph.subscription.status !== SubscriptionStatus.PENDING_ADMIN_APPROVAL
        || graph.company.plan !== EVALUATION_PLAN_CODE
        || graph.company.status !== 'pending'
        || graph.company.isActive
        || graph.owner.status !== 'PENDING'
        || graph.owner.isActive
        || !graph.owner.emailVerified
        || !graph.enrollment.verifiedAt
        || !graph.enrollment.reviewRequestedAt
    ) {
        throw new SubscriptionLifecycleError('EVALUATION_NOT_READY');
    }
}

function isApprovedEvaluationGraph(graph: LockedEvaluationGraph): boolean {
    const trialStartedAt = graph.subscription.trialStartedAt;
    const trialEndsAt = graph.subscription.trialEndsAt;
    return graph.enrollment.status === SelfServiceEnrollmentStatus.APPROVED
        && graph.enrollment.approvedTrialDays === 30
        && Boolean(graph.enrollment.reviewedAt)
        && Boolean(graph.enrollment.reviewedByAdminId)
        && graph.subscription.status === SubscriptionStatus.TRIALING
        && trialStartedAt instanceof Date
        && trialEndsAt instanceof Date
        && graph.subscription.currentPeriodStart instanceof Date
        && graph.subscription.currentPeriodEnd instanceof Date
        && graph.subscription.currentPeriodStart.getTime() === trialStartedAt.getTime()
        && graph.subscription.currentPeriodEnd.getTime() === trialEndsAt.getTime()
        && graph.company.plan === EVALUATION_PLAN_CODE
        && graph.company.status === 'trial'
        && graph.company.isActive
        && graph.company.subscriptionStartDate instanceof Date
        && graph.company.subscriptionStartDate.getTime() === trialStartedAt.getTime()
        && graph.company.subscriptionEndDate instanceof Date
        && graph.company.subscriptionEndDate.getTime() === trialEndsAt.getTime()
        && graph.company.trialEndsAt instanceof Date
        && graph.company.trialEndsAt.getTime() === trialEndsAt.getTime()
        && graph.owner.status === 'APPROVED'
        && graph.owner.isActive
        && graph.owner.emailVerified;
}

export interface ApproveEvaluationRequestInput {
    enrollmentId: string;
    adminId: string;
    now: Date;
    trialDays: number;
}

export async function approveEvaluationRequest(
    tx: EvaluationLifecycleTransaction,
    input: ApproveEvaluationRequestInput,
) {
    assertValidTimestamp(input.now);
    if (!input.adminId || input.trialDays !== 30) {
        throw new SubscriptionLifecycleError('INVALID_EVALUATION_DURATION');
    }
    const graph = await lockEvaluationGraph(tx, input.enrollmentId);
    if (isApprovedEvaluationGraph(graph)) {
        return {
            subscription: graph.subscription,
            enrollment: graph.enrollment,
            replayed: true,
        };
    }
    assertPendingApprovalGraph(graph);

    const trialEndsAt = new Date(input.now.getTime() + input.trialDays * 24 * 60 * 60 * 1000);
    const subscriptionFields = {
        status: SubscriptionStatus.TRIALING,
        startedAt: input.now,
        trialStartedAt: input.now,
        trialEndsAt,
        currentPeriodStart: input.now,
        currentPeriodEnd: trialEndsAt,
    };
    const transitioned = await tx.subscription.updateMany({
        where: {
            id: graph.subscription.id,
            companyId: graph.enrollment.companyId,
            status: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            version: graph.subscription.version,
        },
        data: {
            ...subscriptionFields,
            version: { increment: 1 },
        },
    });
    if (transitioned.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }

    const enrollmentUpdated = await tx.selfServiceEnrollment.updateMany({
        where: {
            id: graph.enrollment.id,
            companyId: graph.enrollment.companyId,
            subscriptionId: graph.subscription.id,
            ownerUserId: graph.enrollment.ownerUserId,
            status: SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL,
        },
        data: {
            status: SelfServiceEnrollmentStatus.APPROVED,
            reviewedAt: input.now,
            reviewedByAdminId: input.adminId,
            decisionReason: null,
            approvedTrialDays: input.trialDays,
            completedAt: input.now,
        },
    });
    if (enrollmentUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    // AUTHN-16: an owner who verified before the sign-up password stopped counting still
    // holds it. Approval must not make it usable; the owner then signs in via forgot-password.
    const retireSignUpPassword = null === await ownerPasswordChoiceProof(tx, {
        companyId: graph.enrollment.companyId,
        userId: graph.enrollment.ownerUserId,
    });
    const ownerUpdated = await tx.user.updateMany({
        where: {
            id: graph.enrollment.ownerUserId,
            companyId: graph.enrollment.companyId,
            status: 'PENDING',
            isActive: false,
            emailVerified: true,
        },
        data: {
            status: 'APPROVED',
            isActive: true,
            ...(retireSignUpPassword ? { passwordHash: await unusablePasswordHash() } : {}),
        },
    });
    if (ownerUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    const companyUpdated = await tx.company.updateMany({
        where: {
            id: graph.enrollment.companyId,
            plan: EVALUATION_PLAN_CODE,
            status: 'pending',
            isActive: false,
        },
        data: {
            status: 'trial',
            isActive: true,
            subscriptionStartDate: input.now,
            subscriptionEndDate: trialEndsAt,
            trialEndsAt,
        },
    });
    if (companyUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    await tx.subscriptionEvent.create({
        data: {
            companyId: graph.enrollment.companyId,
            subscriptionId: graph.subscription.id,
            type: SubscriptionEventType.APPROVED,
            fromStatus: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            toStatus: SubscriptionStatus.TRIALING,
            actorType: SubscriptionActorType.ADMIN,
            actorId: input.adminId,
            reasonCode: 'MANUAL_EVALUATION_APPROVED',
            metadata: { trialDays: input.trialDays },
            dedupeKey: `evaluation-approved:${graph.enrollment.id}`,
            occurredAt: input.now,
        },
    });

    return {
        subscription: {
            ...graph.subscription,
            ...subscriptionFields,
            version: graph.subscription.version + 1,
        },
        enrollment: {
            ...graph.enrollment,
            status: SelfServiceEnrollmentStatus.APPROVED,
            reviewedAt: input.now,
            reviewedByAdminId: input.adminId,
            decisionReason: null,
            approvedTrialDays: input.trialDays,
            completedAt: input.now,
        },
    };
}

export interface RejectEvaluationRequestInput {
    enrollmentId: string;
    adminId: string;
    now: Date;
    reason: string;
}

export async function rejectEvaluationRequest(
    tx: EvaluationLifecycleTransaction,
    input: RejectEvaluationRequestInput,
) {
    assertValidTimestamp(input.now);
    const reason = input.reason?.trim();
    if (!input.adminId || !reason || reason.length < 3 || reason.length > 500) {
        throw new SubscriptionLifecycleError('INVALID_EVALUATION_INPUT');
    }
    const graph = await lockEvaluationGraph(tx, input.enrollmentId);
    assertPendingApprovalGraph(graph);

    const transitioned = await tx.subscription.updateMany({
        where: {
            id: graph.subscription.id,
            companyId: graph.enrollment.companyId,
            status: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            version: graph.subscription.version,
        },
        data: {
            status: SubscriptionStatus.CANCELED,
            canceledAt: input.now,
            endedAt: input.now,
            version: { increment: 1 },
        },
    });
    if (transitioned.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    const enrollmentUpdated = await tx.selfServiceEnrollment.updateMany({
        where: {
            id: graph.enrollment.id,
            companyId: graph.enrollment.companyId,
            subscriptionId: graph.subscription.id,
            ownerUserId: graph.enrollment.ownerUserId,
            status: SelfServiceEnrollmentStatus.PENDING_ADMIN_APPROVAL,
        },
        data: {
            status: SelfServiceEnrollmentStatus.REJECTED,
            reviewedAt: input.now,
            reviewedByAdminId: input.adminId,
            decisionReason: reason,
            approvedTrialDays: null,
            completedAt: input.now,
        },
    });
    if (enrollmentUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    const ownerUpdated = await tx.user.updateMany({
        where: {
            id: graph.enrollment.ownerUserId,
            companyId: graph.enrollment.companyId,
            status: 'PENDING',
            isActive: false,
            emailVerified: true,
        },
        data: { status: 'REJECTED', isActive: false },
    });
    if (ownerUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    const companyUpdated = await tx.company.updateMany({
        where: {
            id: graph.enrollment.companyId,
            plan: EVALUATION_PLAN_CODE,
            status: 'pending',
            isActive: false,
        },
        data: {
            status: 'rejected',
            isActive: false,
            subscriptionEndDate: input.now,
            suspendedAt: input.now,
            suspendedReason: 'MANUAL_EVALUATION_REJECTED',
        },
    });
    if (companyUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    await tx.subscriptionEvent.create({
        data: {
            companyId: graph.enrollment.companyId,
            subscriptionId: graph.subscription.id,
            type: SubscriptionEventType.REJECTED,
            fromStatus: SubscriptionStatus.PENDING_ADMIN_APPROVAL,
            toStatus: SubscriptionStatus.CANCELED,
            actorType: SubscriptionActorType.ADMIN,
            actorId: input.adminId,
            reasonCode: 'MANUAL_EVALUATION_REJECTED',
            metadata: { reason },
            dedupeKey: `evaluation-rejected:${graph.enrollment.id}`,
            occurredAt: input.now,
        },
    });
    return {
        subscription: {
            ...graph.subscription,
            status: SubscriptionStatus.CANCELED,
            canceledAt: input.now,
            endedAt: input.now,
            version: graph.subscription.version + 1,
        },
        enrollment: {
            ...graph.enrollment,
            status: SelfServiceEnrollmentStatus.REJECTED,
            reviewedAt: input.now,
            reviewedByAdminId: input.adminId,
            decisionReason: reason,
            completedAt: input.now,
        },
    };
}

export interface SetEvaluationRemainingDaysInput {
    enrollmentId: string;
    adminId: string;
    now: Date;
    daysRemaining: number;
}

export async function setEvaluationRemainingDays(
    tx: EvaluationLifecycleTransaction,
    input: SetEvaluationRemainingDaysInput,
) {
    assertValidTimestamp(input.now);
    if (
        !input.adminId
        || !Number.isInteger(input.daysRemaining)
        || input.daysRemaining < 1
        || input.daysRemaining > 365
    ) {
        throw new SubscriptionLifecycleError('INVALID_EVALUATION_DURATION');
    }
    const graph = await lockEvaluationGraph(tx, input.enrollmentId);
    if (
        graph.enrollment.status !== SelfServiceEnrollmentStatus.APPROVED
        // An open sign-up enrollment carries no review; its running trial is a fixed-length Fleet Pilot.
        || graph.enrollment.reviewedByAdminId === null
        || graph.enrollment.approvedTrialDays === null
        || graph.subscription.status !== SubscriptionStatus.TRIALING
        || graph.company.plan !== EVALUATION_PLAN_CODE
        || graph.company.status !== 'trial'
        || !graph.company.isActive
        || graph.owner.status !== 'APPROVED'
        || !graph.owner.isActive
        || !graph.owner.emailVerified
    ) {
        throw new SubscriptionLifecycleError('EVALUATION_NOT_ACTIVE');
    }

    const previousEnd = graph.subscription.trialEndsAt;
    const trialEndsAt = new Date(input.now.getTime() + input.daysRemaining * 24 * 60 * 60 * 1000);
    const transitioned = await tx.subscription.updateMany({
        where: {
            id: graph.subscription.id,
            companyId: graph.enrollment.companyId,
            status: SubscriptionStatus.TRIALING,
            version: graph.subscription.version,
        },
        data: {
            trialEndsAt,
            currentPeriodEnd: trialEndsAt,
            version: { increment: 1 },
        },
    });
    if (transitioned.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    const companyUpdated = await tx.company.updateMany({
        where: {
            id: graph.enrollment.companyId,
            plan: EVALUATION_PLAN_CODE,
            status: 'trial',
            isActive: true,
        },
        data: { trialEndsAt, subscriptionEndDate: trialEndsAt },
    });
    if (companyUpdated.count !== 1) {
        throw new SubscriptionLifecycleError('EVALUATION_STATE_CONFLICT');
    }
    await tx.subscriptionEvent.create({
        data: {
            companyId: graph.enrollment.companyId,
            subscriptionId: graph.subscription.id,
            type: SubscriptionEventType.TRIAL_END_CHANGED,
            fromStatus: SubscriptionStatus.TRIALING,
            toStatus: SubscriptionStatus.TRIALING,
            actorType: SubscriptionActorType.ADMIN,
            actorId: input.adminId,
            reasonCode: 'MANUAL_EVALUATION_REMAINING_DAYS_CHANGED',
            metadata: {
                daysRemaining: input.daysRemaining,
                previousTrialEndsAt: previousEnd?.toISOString() ?? null,
                trialEndsAt: trialEndsAt.toISOString(),
            },
            dedupeKey: `evaluation-trial-end:${graph.enrollment.id}:${input.now.toISOString()}`,
            occurredAt: input.now,
        },
    });
    return {
        subscription: {
            ...graph.subscription,
            trialEndsAt,
            currentPeriodEnd: trialEndsAt,
            version: graph.subscription.version + 1,
        },
        enrollment: graph.enrollment,
    };
}

const VALID_TRANSITIONS: Readonly<Record<SubscriptionStatus, ReadonlySet<SubscriptionStatus>>> = {
    [SubscriptionStatus.PENDING_EMAIL_VERIFICATION]: new Set([
        SubscriptionStatus.PENDING_ADMIN_APPROVAL,
        SubscriptionStatus.CANCELED,
        SubscriptionStatus.EXPIRED,
    ]),
    [SubscriptionStatus.PENDING_ADMIN_APPROVAL]: new Set([
        SubscriptionStatus.CANCELED,
        SubscriptionStatus.EXPIRED,
    ]),
    [SubscriptionStatus.TRIALING]: new Set([
        SubscriptionStatus.ACTIVE,
        SubscriptionStatus.SUSPENDED,
        SubscriptionStatus.CANCELED,
        SubscriptionStatus.EXPIRED,
    ]),
    [SubscriptionStatus.ACTIVE]: new Set([
        SubscriptionStatus.PAST_DUE,
        SubscriptionStatus.SUSPENDED,
        SubscriptionStatus.CANCELED,
    ]),
    [SubscriptionStatus.PAST_DUE]: new Set([
        SubscriptionStatus.ACTIVE,
        SubscriptionStatus.SUSPENDED,
        SubscriptionStatus.CANCELED,
    ]),
    [SubscriptionStatus.SUSPENDED]: new Set([
        SubscriptionStatus.ACTIVE,
        SubscriptionStatus.CANCELED,
        SubscriptionStatus.EXPIRED,
    ]),
    [SubscriptionStatus.CANCELED]: new Set([SubscriptionStatus.ACTIVE]),
    [SubscriptionStatus.EXPIRED]: new Set([SubscriptionStatus.ACTIVE]),
};

export interface TransitionSubscriptionInput {
    companyId: string;
    subscriptionId: string;
    expectedVersion: number;
    toStatus: SubscriptionStatus;
    actorType: SubscriptionActorType;
    actorId?: string;
    reasonCode: string;
    eventDedupeKey: string;
    occurredAt: Date;
    metadata?: Prisma.InputJsonValue;
}

function legacyCompanyTransition(status: SubscriptionStatus, now: Date, reasonCode: string) {
    if (
        status === SubscriptionStatus.PENDING_EMAIL_VERIFICATION
        || status === SubscriptionStatus.PENDING_ADMIN_APPROVAL
    ) {
        return { status: 'pending', isActive: false };
    }
    if (status === SubscriptionStatus.ACTIVE) {
        return { status: 'active', isActive: true, suspendedAt: null, suspendedReason: null };
    }
    if (status === SubscriptionStatus.TRIALING) {
        return { status: 'trial', isActive: true, suspendedAt: null, suspendedReason: null };
    }
    if (status === SubscriptionStatus.PAST_DUE) {
        return { status: 'past_due', isActive: true };
    }
    if (status === SubscriptionStatus.SUSPENDED) {
        return { status: 'suspended', isActive: false, suspendedAt: now, suspendedReason: reasonCode };
    }
    if (status === SubscriptionStatus.CANCELED || status === SubscriptionStatus.EXPIRED) {
        return {
            status: status === SubscriptionStatus.CANCELED ? 'canceled' : 'expired',
            isActive: false,
            subscriptionEndDate: now,
            suspendedAt: now,
            suspendedReason: reasonCode,
        };
    }
    return { status: 'pending', isActive: false };
}

/** Compare-and-set is mandatory: callers must transition the version they read. */
export async function transitionSubscription(
    tx: SubscriptionTransaction,
    input: TransitionSubscriptionInput,
) {
    const priorEvent = await tx.subscriptionEvent.findFirst({
        where: { companyId: input.companyId, dedupeKey: input.eventDedupeKey },
        select: { subscriptionId: true, toStatus: true },
    });
    if (priorEvent) {
        if (priorEvent.subscriptionId !== input.subscriptionId || priorEvent.toStatus !== input.toStatus) {
            throw new SubscriptionLifecycleError('SUBSCRIPTION_EVENT_CONFLICT');
        }
        const idempotent = await tx.subscription.findFirst({
            where: { id: input.subscriptionId, companyId: input.companyId },
        });
        if (!idempotent || idempotent.status !== input.toStatus) {
            throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');
        }
        return idempotent;
    }

    const current = await tx.subscription.findFirst({
        where: { id: input.subscriptionId, companyId: input.companyId },
    });
    if (!current) throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
    if (current.version !== input.expectedVersion) {
        throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');
    }
    if (!VALID_TRANSITIONS[current.status].has(input.toStatus)) {
        throw new SubscriptionLifecycleError('INVALID_SUBSCRIPTION_TRANSITION');
    }

    const terminal = input.toStatus === SubscriptionStatus.CANCELED
        || input.toStatus === SubscriptionStatus.EXPIRED;
    const updated = await tx.subscription.updateMany({
        where: {
            id: current.id,
            companyId: input.companyId,
            status: current.status,
            version: input.expectedVersion,
        },
        data: {
            status: input.toStatus,
            ...(input.toStatus === SubscriptionStatus.CANCELED ? { canceledAt: input.occurredAt } : {}),
            ...(terminal ? { endedAt: input.occurredAt } : {}),
            ...(input.toStatus === SubscriptionStatus.ACTIVE && !current.startedAt
                ? { startedAt: input.occurredAt }
                : {}),
            version: { increment: 1 },
        },
    });
    if (updated.count !== 1) throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');

    // An operator suspension outlives the subscription end: only the end date is recorded,
    // so the workspace stays closed until the operator activates it.
    const keepSuspension = terminal && (await tx.company.findFirst({
        where: { id: input.companyId },
        select: { status: true },
    }))?.status === 'suspended';
    const companyUpdated = await tx.company.updateMany({
        where: { id: input.companyId },
        data: keepSuspension
            ? { subscriptionEndDate: input.occurredAt }
            : legacyCompanyTransition(input.toStatus, input.occurredAt, input.reasonCode),
    });
    if (companyUpdated.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');

    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: current.id,
            type: SubscriptionEventType.STATUS_CHANGED,
            fromStatus: current.status,
            toStatus: input.toStatus,
            actorType: input.actorType,
            actorId: input.actorId ?? null,
            reasonCode: input.reasonCode,
            metadata: input.metadata,
            dedupeKey: input.eventDedupeKey,
            occurredAt: input.occurredAt,
        },
    });

    return {
        ...current,
        status: input.toStatus,
        ...(input.toStatus === SubscriptionStatus.CANCELED ? { canceledAt: input.occurredAt } : {}),
        ...(terminal ? { endedAt: input.occurredAt } : {}),
        version: input.expectedVersion + 1,
    };
}

export interface AdminPlanChangeInput {
    companyId: string;
    adminId: string;
    fromPlan: string;
    toPlan: string;
    now: Date;
}

/**
 * Platform admin moves a tenant to another plan (no payment flow). Keeps the
 * subscription row and the company mirror coherent for the hourly job,
 * tenantResolver, userAuthorization and mobileAccountAccessService:
 * a TRIALING tenant becomes ACTIVE through transitionSubscription, and so does
 * an EXPIRED tenant whose trial window ran out (an ended Fleet Pilot or
 * evaluation reopens on the chosen plan; an EXPIRED graph without trial dates,
 * such as an unverified e-mail sign-up, stays closed; a suspended trial tenant
 * is refused with TENANT_SUSPENDED until the operator activates it); a tenant that has trial
 * lineage (or moves to `free`) loses every expiry date; trial lineage also
 * flips the source to ADMIN (SELF_SERVICE without a trial window is only
 * coherent for the open-sign-up Free graph, so that source is kept).
 * Callers apply explicit company fields after this, so explicit values win.
 * Returns null when the tenant has no subscription row (nothing to align).
 */
export async function applyAdminPlanChange(
    tx: SubscriptionTransaction,
    input: AdminPlanChangeInput,
): Promise<{ subscriptionId: string; leftTrial: boolean } | null> {
    const subscription = await tx.subscription.findFirst({ where: { companyId: input.companyId } });
    if (!subscription) return null;

    const hadTrial = subscription.status === SubscriptionStatus.TRIALING
        || subscription.trialStartedAt !== null
        || subscription.trialEndsAt !== null;
    const trialExpired = subscription.status === SubscriptionStatus.EXPIRED && hadTrial;
    const leftTrial = subscription.status === SubscriptionStatus.TRIALING || trialExpired;
    const clearDates = hadTrial || input.toPlan === FREE_PLAN_CODE;
    let expectedVersion = subscription.version;
    if (leftTrial) {
        // Leaving a trial reopens the workspace; that must not lift an operator suspension.
        const company = await tx.company.findFirst({ where: { id: input.companyId }, select: { status: true } });
        if (company?.status === 'suspended') throw new SubscriptionLifecycleError('TENANT_SUSPENDED');
        await transitionSubscription(tx, {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            expectedVersion,
            toStatus: SubscriptionStatus.ACTIVE,
            actorType: SubscriptionActorType.ADMIN,
            actorId: input.adminId,
            reasonCode: 'ADMIN_PLAN_CHANGE',
            eventDedupeKey: `admin-plan:${subscription.id}:${expectedVersion}`,
            occurredAt: input.now,
            metadata: { fromPlan: input.fromPlan, toPlan: input.toPlan },
        });
        expectedVersion += 1;
    }

    const updated = await tx.subscription.updateMany({
        where: { id: subscription.id, companyId: input.companyId, version: expectedVersion },
        data: {
            planCode: input.toPlan,
            ...(hadTrial ? {
                source: SubscriptionSource.ADMIN,
                trialStartedAt: null,
                trialEndsAt: null,
            } : {}),
            ...(clearDates ? { currentPeriodStart: null, currentPeriodEnd: null } : {}),
            ...(trialExpired ? { endedAt: null } : {}),
            version: { increment: 1 },
        },
    });
    if (updated.count !== 1) throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');

    if (clearDates) {
        const companyUpdated = await tx.company.updateMany({
            where: { id: input.companyId },
            data: { trialEndsAt: null, subscriptionEndDate: null },
        });
        if (companyUpdated.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');
    }
    return { subscriptionId: subscription.id, leftTrial };
}

export const FLEET_PILOT_DAYS = 30;
// Fixed per company (events are unique on companyId + dedupeKey) and never
// cleared, unlike trialStartedAt, so a workspace gets the pilot once, ever.
export const FLEET_PILOT_MARKER_DEDUPE_KEY = 'fleet-pilot-started';

export interface StartFleetPilotInput {
    companyId: string;
    adminId: string;
    /** Company tax number; normalized here, one pilot per tax number. */
    taxId: string;
    now: Date;
}

/**
 * Operator starts the 30-day Fleet Pilot (plan code `evaluation`, Professional
 * limits) on an active open-sign-up Free workspace, once per workspace and once
 * per company tax number. The hourly reconciliation closes it at
 * trialEndsAt like any trial; applyAdminPlanChange reopens it on a chosen plan.
 * Source becomes ADMIN: a SELF_SERVICE trial is only coherent with an
 * admin-approved 30-day evaluation enrollment, which this graph does not have.
 */
export async function startFleetPilot(
    tx: EvaluationLifecycleTransaction,
    input: StartFleetPilotInput,
) {
    assertValidTimestamp(input.now);
    const taxId = normalizeTaxId(input.taxId);
    if (!input.companyId || !input.adminId || !taxId) {
        throw new SubscriptionLifecycleError('INVALID_FLEET_PILOT_INPUT');
    }
    if (typeof tx.$queryRaw !== 'function') {
        throw new SubscriptionLifecycleError('FLEET_PILOT_LOCK_UNAVAILABLE');
    }
    // The event log cannot be erased, so it keeps a keyed digest, never the number itself.
    const taxIdHash = taxIdDigest(taxId);
    // Serialize concurrent starts on the tenant's company and subscription rows.
    await tx.$queryRaw(Prisma.sql`
        SELECT company."id"
        FROM "companies" AS company
        JOIN "subscriptions" AS subscription
          ON subscription."companyId" = company."id"
        WHERE company."id" = ${input.companyId}
        FOR UPDATE OF company, subscription
    `);
    // Serialize starts for the same tax number across workspaces.
    await tx.$queryRaw(Prisma.sql`
        SELECT pg_advisory_xact_lock(hashtext(${`fleet-pilot-tax:${taxIdHash}`}))::text AS "locked"
    `);

    const [company, subscription, marker, approvedEvaluation, taxIdMarker] = await Promise.all([
        tx.company.findFirst({
            where: { id: input.companyId },
            select: { id: true, plan: true, status: true, isActive: true, taxId: true },
        }),
        tx.subscription.findFirst({ where: { companyId: input.companyId } }),
        tx.subscriptionEvent.findFirst({
            where: { companyId: input.companyId, dedupeKey: FLEET_PILOT_MARKER_DEDUPE_KEY },
            select: { id: true },
        }),
        // A manually approved evaluation was this workspace's free pilot already.
        tx.subscriptionEvent.findFirst({
            where: { companyId: input.companyId, reasonCode: 'MANUAL_EVALUATION_APPROVED' },
            select: { id: true },
        }),
        // Cross-tenant on purpose: the tax number gets one pilot across all workspaces.
        tx.subscriptionEvent.findFirst({
            where: { dedupeKey: FLEET_PILOT_MARKER_DEDUPE_KEY, metadata: { path: ['taxIdDigest'], equals: taxIdHash } },
            select: { id: true },
        }),
    ]);
    if (!company) throw new SubscriptionLifecycleError('COMPANY_NOT_FOUND');
    if (marker || approvedEvaluation) throw new SubscriptionLifecycleError('FLEET_PILOT_ALREADY_USED');
    if (taxIdMarker) throw new SubscriptionLifecycleError('FLEET_PILOT_TAX_ID_USED');
    if (company.taxId && normalizeTaxId(company.taxId) !== taxId) {
        throw new SubscriptionLifecycleError('FLEET_PILOT_TAX_ID_MISMATCH');
    }
    if (!subscription || subscription.companyId !== input.companyId) {
        throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
    }
    if (
        company.plan !== FREE_PLAN_CODE
        || company.status !== 'active'
        || !company.isActive
        || subscription.planCode !== FREE_PLAN_CODE
        || subscription.status !== SubscriptionStatus.ACTIVE
    ) {
        throw new SubscriptionLifecycleError('FLEET_PILOT_NOT_ELIGIBLE');
    }

    const trialEndsAt = new Date(input.now.getTime() + FLEET_PILOT_DAYS * 24 * 60 * 60 * 1000);
    const subscriptionFields = {
        planCode: EVALUATION_PLAN_CODE,
        status: SubscriptionStatus.TRIALING,
        source: SubscriptionSource.ADMIN,
        trialStartedAt: input.now,
        trialEndsAt,
        currentPeriodStart: input.now,
        currentPeriodEnd: trialEndsAt,
    };
    const transitioned = await tx.subscription.updateMany({
        where: {
            id: subscription.id,
            companyId: input.companyId,
            planCode: FREE_PLAN_CODE,
            status: SubscriptionStatus.ACTIVE,
            version: subscription.version,
        },
        data: { ...subscriptionFields, version: { increment: 1 } },
    });
    if (transitioned.count !== 1) throw new SubscriptionLifecycleError('FLEET_PILOT_STATE_CONFLICT');

    const { maxFacilities, maxUsers } = PLAN_DEFINITIONS[EVALUATION_PLAN_CODE];
    const companyUpdated = await tx.company.updateMany({
        where: { id: input.companyId, plan: FREE_PLAN_CODE, status: 'active', isActive: true },
        data: {
            plan: EVALUATION_PLAN_CODE,
            status: 'trial',
            isActive: true,
            subscriptionStartDate: input.now,
            subscriptionEndDate: trialEndsAt,
            trialEndsAt,
            suspendedAt: null,
            suspendedReason: null,
            maxFacilities,
            maxUsers,
            maxEquipment: null,
            maxStorageMB: null,
            taxId,
        },
    });
    if (companyUpdated.count !== 1) throw new SubscriptionLifecycleError('FLEET_PILOT_STATE_CONFLICT');

    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            type: SubscriptionEventType.STATUS_CHANGED,
            fromStatus: SubscriptionStatus.ACTIVE,
            toStatus: SubscriptionStatus.TRIALING,
            actorType: SubscriptionActorType.ADMIN,
            actorId: input.adminId,
            reasonCode: 'FLEET_PILOT_STARTED',
            metadata: { taxIdDigest: taxIdHash, maxUsers, maxFacilities, trialDays: FLEET_PILOT_DAYS },
            dedupeKey: FLEET_PILOT_MARKER_DEDUPE_KEY,
            occurredAt: input.now,
        },
    });

    return {
        subscription: {
            ...subscription,
            ...subscriptionFields,
            version: subscription.version + 1,
        },
        company: {
            id: input.companyId,
            plan: EVALUATION_PLAN_CODE,
            status: 'trial',
            maxFacilities,
            maxUsers,
            maxEquipment: null,
            maxStorageMB: null,
            taxId,
        },
    };
}

export async function getSubscriptionSummary(companyId: string, db: SubscriptionDb = prisma) {
    const subscription = await db.subscription.findFirst({
        where: { companyId },
        select: {
            id: true,
            companyId: true,
            planCode: true,
            status: true,
            source: true,
            provider: true,
            startedAt: true,
            trialStartedAt: true,
            trialEndsAt: true,
            readOnlyEndsAt: true,
            currentPeriodStart: true,
            currentPeriodEnd: true,
            cancelAtPeriodEnd: true,
            canceledAt: true,
            endedAt: true,
            version: true,
            createdAt: true,
            updatedAt: true,
        },
    });
    if (!subscription) throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
    const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
    return {
        ...subscription,
        startedAt: iso(subscription.startedAt),
        trialStartedAt: iso(subscription.trialStartedAt),
        trialEndsAt: iso(subscription.trialEndsAt),
        readOnlyEndsAt: iso(subscription.readOnlyEndsAt),
        currentPeriodStart: iso(subscription.currentPeriodStart),
        currentPeriodEnd: iso(subscription.currentPeriodEnd),
        canceledAt: iso(subscription.canceledAt),
        endedAt: iso(subscription.endedAt),
        createdAt: iso(subscription.createdAt),
        updatedAt: iso(subscription.updatedAt),
    };
}

export interface SubscriptionReconciliationResult {
    expiredTrials: number;
    expiredEnrollments: number;
    conflicts: number;
}

/**
 * Platform-owned hourly reconciliation. Candidate discovery is cross-tenant by
 * design, but every mutation is re-read and compare-and-set with companyId in
 * its own transaction. Competing workers therefore produce no duplicate event.
 */
export async function reconcileSubscriptionLifecycles(
    now = new Date(),
    db: typeof prisma = prisma,
): Promise<SubscriptionReconciliationResult> {
    const [trialCandidates, enrollmentCandidates] = await Promise.all([
        db.subscription.findMany({
            where: {
                status: SubscriptionStatus.TRIALING,
                trialEndsAt: { lte: now },
            },
            select: { id: true, companyId: true, version: true, trialEndsAt: true },
            orderBy: [{ trialEndsAt: 'asc' }, { id: 'asc' }],
            take: 500,
        }),
        db.selfServiceEnrollment.findMany({
            where: {
                status: SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION,
                expiresAt: { lte: now },
            },
            select: {
                id: true,
                companyId: true,
                subscriptionId: true,
                ownerUserId: true,
                expiresAt: true,
            },
            orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
            take: 500,
        }),
    ]);

    const result: SubscriptionReconciliationResult = {
        expiredTrials: 0,
        expiredEnrollments: 0,
        conflicts: 0,
    };

    for (const candidate of trialCandidates) {
        try {
            await db.$transaction(async (tx) => {
                await transitionSubscription(tx, {
                    companyId: candidate.companyId,
                    subscriptionId: candidate.id,
                    expectedVersion: candidate.version,
                    toStatus: SubscriptionStatus.EXPIRED,
                    actorType: SubscriptionActorType.SYSTEM,
                    reasonCode: 'TRIAL_ENDED',
                    eventDedupeKey: `trial-ended:${candidate.id}:${candidate.trialEndsAt?.toISOString() ?? 'unknown'}`,
                    occurredAt: now,
                });
            });
            result.expiredTrials += 1;
        } catch (error) {
            if (error instanceof SubscriptionLifecycleError && error.code === 'SUBSCRIPTION_CONFLICT') {
                result.conflicts += 1;
                continue;
            }
            throw error;
        }
    }

    for (const candidate of enrollmentCandidates) {
        try {
            const expired = await db.$transaction(async (tx) => {
                const enrollment = await tx.selfServiceEnrollment.findFirst({
                    where: {
                        id: candidate.id,
                        companyId: candidate.companyId,
                        subscriptionId: candidate.subscriptionId,
                    },
                    select: {
                        id: true,
                        companyId: true,
                        subscriptionId: true,
                        ownerUserId: true,
                        status: true,
                        expiresAt: true,
                    },
                });
                if (
                    !enrollment
                    || enrollment.status !== SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION
                    || enrollment.expiresAt > now
                ) return false;

                const subscription = await tx.subscription.findFirst({
                    where: { id: enrollment.subscriptionId, companyId: enrollment.companyId },
                });
                if (!subscription) throw new SubscriptionLifecycleError('SUBSCRIPTION_NOT_FOUND');
                if (subscription.status !== SubscriptionStatus.PENDING_EMAIL_VERIFICATION) return false;

                const transitioned = await tx.subscription.updateMany({
                    where: {
                        id: subscription.id,
                        companyId: enrollment.companyId,
                        status: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
                        version: subscription.version,
                    },
                    data: {
                        status: SubscriptionStatus.EXPIRED,
                        endedAt: now,
                        version: { increment: 1 },
                    },
                });
                if (transitioned.count !== 1) {
                    throw new SubscriptionLifecycleError('SUBSCRIPTION_CONFLICT');
                }
                const enrollmentUpdated = await tx.selfServiceEnrollment.updateMany({
                    where: {
                        id: enrollment.id,
                        companyId: enrollment.companyId,
                        subscriptionId: subscription.id,
                        status: SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION,
                        expiresAt: enrollment.expiresAt,
                    },
                    data: {
                        status: SelfServiceEnrollmentStatus.EXPIRED,
                        completedAt: now,
                    },
                });
                if (enrollmentUpdated.count !== 1) {
                    throw new SubscriptionLifecycleError('ENROLLMENT_CONFLICT');
                }
                const companyUpdated = await tx.company.updateMany({
                    where: {
                        id: enrollment.companyId,
                        plan: { in: [EVALUATION_PLAN_CODE, FREE_PLAN_CODE] },
                    },
                    data: {
                        status: 'expired',
                        isActive: false,
                        subscriptionEndDate: now,
                        suspendedAt: now,
                        suspendedReason: 'EMAIL_VERIFICATION_EXPIRED',
                    },
                });
                if (companyUpdated.count !== 1) {
                    throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');
                }
                await tx.subscriptionEvent.create({
                    data: {
                        companyId: enrollment.companyId,
                        subscriptionId: subscription.id,
                        type: SubscriptionEventType.ENROLLMENT_EXPIRED,
                        fromStatus: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
                        toStatus: SubscriptionStatus.EXPIRED,
                        actorType: SubscriptionActorType.SYSTEM,
                        actorId: null,
                        reasonCode: 'EMAIL_VERIFICATION_EXPIRED',
                        dedupeKey: `enrollment-expired:${enrollment.id}:${enrollment.expiresAt.toISOString()}`,
                        occurredAt: now,
                    },
                });
                return true;
            });
            if (expired) result.expiredEnrollments += 1;
        } catch (error) {
            if (
                error instanceof SubscriptionLifecycleError
                && (error.code === 'SUBSCRIPTION_CONFLICT' || error.code === 'ENROLLMENT_CONFLICT')
            ) {
                result.conflicts += 1;
                continue;
            }
            throw error;
        }
    }

    return result;
}
