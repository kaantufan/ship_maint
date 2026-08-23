import {
    Prisma,
    SelfServiceEnrollmentStatus,
    SubscriptionActorType,
    SubscriptionEventType,
    SubscriptionProvider,
    SubscriptionSource,
    SubscriptionStatus,
} from '@prisma/client';
import { prisma } from '../config/database';

const EVALUATION_PLAN_CODE = 'evaluation';
const EVALUATION_MAX_USERS = 2;
const EVALUATION_MAX_FACILITIES = 1;
const EVALUATION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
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

export class SubscriptionLifecycleError extends Error {
    constructor(public readonly code: string) {
        super(code);
        this.name = 'SubscriptionLifecycleError';
    }
}

export interface CreatePendingEvaluationInput {
    companyId: string;
    ownerUserId: string;
    emailHash: string;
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
                { emailHash: input.emailHash },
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

    const bounded = await tx.company.updateMany({
        where: { id: input.companyId },
        data: {
            plan: EVALUATION_PLAN_CODE,
            maxUsers: EVALUATION_MAX_USERS,
            maxFacilities: EVALUATION_MAX_FACILITIES,
        },
    });
    if (bounded.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');

    const subscription = await tx.subscription.create({
        data: {
            companyId: input.companyId,
            planCode: EVALUATION_PLAN_CODE,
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

export interface ActivateVerifiedEvaluationInput {
    companyId: string;
    ownerUserId: string;
    now: Date;
    eventDedupeKey?: string;
}

export async function activateVerifiedEvaluation(
    tx: SubscriptionTransaction,
    input: ActivateVerifiedEvaluationInput,
) {
    const enrollment = await tx.selfServiceEnrollment.findFirst({
        where: { companyId: input.companyId, ownerUserId: input.ownerUserId },
        select: {
            id: true,
            companyId: true,
            subscriptionId: true,
            ownerUserId: true,
            status: true,
            expiresAt: true,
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
        enrollment.status === SelfServiceEnrollmentStatus.VERIFIED
        && subscription.status === SubscriptionStatus.TRIALING
    ) {
        return { activated: false, subscription };
    }
    if (
        enrollment.status !== SelfServiceEnrollmentStatus.PENDING_EMAIL_VERIFICATION
        || subscription.status !== SubscriptionStatus.PENDING_EMAIL_VERIFICATION
    ) {
        throw new SubscriptionLifecycleError('INVALID_ENROLLMENT_STATE');
    }

    const trialEndsAt = new Date(input.now.getTime() + EVALUATION_DURATION_MS);
    const activationFields = {
        status: SubscriptionStatus.TRIALING,
        startedAt: input.now,
        trialStartedAt: input.now,
        trialEndsAt,
        currentPeriodStart: input.now,
        currentPeriodEnd: trialEndsAt,
    };
    const transitioned = await tx.subscription.updateMany({
        where: {
            id: subscription.id,
            companyId: input.companyId,
            status: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            version: subscription.version,
        },
        data: {
            ...activationFields,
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
            status: SelfServiceEnrollmentStatus.VERIFIED,
            verifiedAt: input.now,
            completedAt: input.now,
        },
    });
    if (enrollmentUpdated.count !== 1) throw new SubscriptionLifecycleError('ENROLLMENT_CONFLICT');

    const companyUpdated = await tx.company.updateMany({
        where: {
            id: input.companyId,
            plan: EVALUATION_PLAN_CODE,
            status: 'pending',
            isActive: true,
        },
        data: {
            status: 'trial',
            isActive: true,
            subscriptionStartDate: input.now,
            subscriptionEndDate: trialEndsAt,
            trialEndsAt,
        },
    });
    if (companyUpdated.count !== 1) throw new SubscriptionLifecycleError('COMPANY_STATE_CHANGED');

    await tx.subscriptionEvent.create({
        data: {
            companyId: input.companyId,
            subscriptionId: subscription.id,
            type: SubscriptionEventType.ACTIVATED,
            fromStatus: SubscriptionStatus.PENDING_EMAIL_VERIFICATION,
            toStatus: SubscriptionStatus.TRIALING,
            actorType: SubscriptionActorType.USER,
            actorId: input.ownerUserId,
            reasonCode: 'EMAIL_VERIFIED',
            dedupeKey: input.eventDedupeKey ?? `email-verified:${input.ownerUserId}`,
            occurredAt: input.now,
        },
    });

    return {
        activated: true,
        subscription: {
            ...subscription,
            ...activationFields,
            version: subscription.version + 1,
        },
    };
}

const VALID_TRANSITIONS: Readonly<Record<SubscriptionStatus, ReadonlySet<SubscriptionStatus>>> = {
    [SubscriptionStatus.PENDING_EMAIL_VERIFICATION]: new Set([
        SubscriptionStatus.TRIALING,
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
    return { status: 'pending', isActive: true };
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

    const companyUpdated = await tx.company.updateMany({
        where: { id: input.companyId },
        data: legacyCompanyTransition(input.toStatus, input.occurredAt, input.reasonCode),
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
                    where: { id: enrollment.companyId, plan: EVALUATION_PLAN_CODE },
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
