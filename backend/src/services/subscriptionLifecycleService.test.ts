import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Prisma, PrismaClient } from '@prisma/client';
import {
    activateFreeSelfRegistration,
    approveEvaluationRequest,
    createPendingEvaluation,
    getSubscriptionSummary,
    markEvaluationEmailVerified,
    reconcileSubscriptionLifecycles,
    rejectEvaluationRequest,
    setEvaluationRemainingDays,
    transitionSubscription,
} from './subscriptionLifecycleService';

const COMPANY_ID = 'company-1';
const SUBSCRIPTION_ID = 'subscription-1';
const ENROLLMENT_ID = 'enrollment-1';
const OWNER_USER_ID = 'user-1';
const EMAIL_HASH = 'a'.repeat(64);
const REQUEST_KEY_HASH = 'b'.repeat(64);
const REQUEST_FINGERPRINT = 'c'.repeat(64);
const DAY_MS = 24 * 60 * 60 * 1000;

function createTx() {
    return Object.assign(new PrismaClient(), {
        company: {
            findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        subscription: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                planCode: 'evaluation',
                status: 'PENDING_EMAIL_VERIFICATION',
                version: 1,
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        subscriptionEvent: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'event-1' }),
        },
        selfServiceEnrollment: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({
                id: ENROLLMENT_ID,
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({
                id: OWNER_USER_ID,
                companyId: COMPANY_ID,
                status: 'PENDING',
                isActive: false,
                emailVerified: true,
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        $queryRaw: vi.fn().mockResolvedValue([{ id: ENROLLMENT_ID }]),
    });
}

function pendingInput(overrides: Record<string, unknown> = {}) {
    const now = new Date('2026-08-23T10:00:00.000Z');
    return {
        companyId: COMPANY_ID,
        ownerUserId: OWNER_USER_ID,
        emailHash: EMAIL_HASH,
        requestKeyHash: REQUEST_KEY_HASH,
        requestFingerprint: REQUEST_FINGERPRINT,
        termsVersion: 'terms-2026-08-23',
        privacyVersion: 'privacy-2026-08-23',
        marketingConsent: false,
        consentedAt: now,
        enrollmentExpiresAt: new Date('2026-08-24T10:00:00.000Z'),
        now,
        ...overrides,
    };
}

describe('subscription schema contract', () => {
    const schema = readFileSync('prisma/schema.prisma', 'utf8');
    const approvalMigration = readFileSync(
        'prisma/migrations/20260824160000_manual_evaluation_approval/migration.sql',
        'utf8',
    );

    it('locks the lifecycle, source, provider, actor, and enrollment states', () => {
        for (const value of [
            'PENDING_EMAIL_VERIFICATION',
            'PENDING_ADMIN_APPROVAL',
            'TRIALING',
            'ACTIVE',
            'PAST_DUE',
            'SUSPENDED',
            'CANCELED',
            'EXPIRED',
        ]) {
            expect(schema).toContain(value);
        }
        for (const value of ['SELF_SERVICE', 'ADMIN', 'PADDLE', 'MIGRATION']) {
            expect(schema).toContain(value);
        }
        for (const value of ['NONE', 'PADDLE', 'MANUAL']) {
            expect(schema).toContain(value);
        }
        for (const value of ['SYSTEM', 'USER', 'ADMIN', 'PROVIDER']) {
            expect(schema).toContain(value);
        }
        expect(schema).toMatch(/enum SelfServiceEnrollmentStatus \{[\s\S]*PENDING_ADMIN_APPROVAL[\s\S]*APPROVED[\s\S]*REJECTED/);
        expect(schema).not.toMatch(/enum SelfServiceEnrollmentStatus \{[\s\S]*\bVERIFIED\b/);
    });

    it('requires one subscription and usage day per company and one evaluation per email hash', () => {
        expect(schema).toMatch(/model Subscription \{[\s\S]*companyId\s+String\s+@unique/);
        expect(schema).toMatch(/model SubscriptionUsageSnapshot \{[\s\S]*@@unique\(\[companyId, day\]\)/);
        expect(schema).toMatch(/model SelfServiceEnrollment \{[\s\S]*emailHash\s+String\s+@unique/);
        expect(schema).toMatch(/model SubscriptionEvent \{[\s\S]*companyId\s+String/);
        expect(schema).toMatch(/model SubscriptionEvent \{[\s\S]*actorType\s+SubscriptionActorType/);
    });

    it('renames the legacy VERIFIED label and preserves active trial rows', () => {
        expect(approvalMigration).toContain(
            'ALTER TYPE "SelfServiceEnrollmentStatus" RENAME VALUE \'VERIFIED\' TO \'APPROVED\'',
        );
        expect(approvalMigration).toContain("ADD VALUE IF NOT EXISTS 'PENDING_ADMIN_APPROVAL'");
        expect(approvalMigration).toContain("ADD VALUE IF NOT EXISTS 'REJECTED'");
        expect(approvalMigration).not.toMatch(/UPDATE\s+"subscriptions"/i);
        expect(approvalMigration).toMatch(
            /UPDATE\s+"companies"[\s\S]*enrollment\."status" = 'PENDING_EMAIL_VERIFICATION'[\s\S]*subscription\."status" = 'PENDING_EMAIL_VERIFICATION'/i,
        );
        expect(approvalMigration).toMatch(
            /UPDATE\s+"users"[\s\S]*owner_user\."status" = 'PENDING'[\s\S]*subscription\."status" = 'PENDING_EMAIL_VERIFICATION'/i,
        );
    });
});

describe('createPendingEvaluation', () => {
    it('creates a bounded pending evaluation with exact legal consent and an append-only event', async () => {
        const tx = createTx();

        const result = await createPendingEvaluation(tx, pendingInput());

        expect(tx.company.findFirst).toHaveBeenCalledWith({
            where: { id: COMPANY_ID },
            select: { id: true },
        });
        expect(tx.company.updateMany).toHaveBeenCalledWith({
            where: { id: COMPANY_ID },
            data: { plan: 'evaluation', maxUsers: 2, maxFacilities: 1 },
        });
        expect(tx.subscription.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                planCode: 'evaluation',
                status: 'PENDING_EMAIL_VERIFICATION',
                source: 'SELF_SERVICE',
                provider: 'NONE',
                version: 1,
            }),
        });
        expect(tx.selfServiceEnrollment.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                ownerUserId: OWNER_USER_ID,
                emailHash: EMAIL_HASH,
                requestKeyHash: REQUEST_KEY_HASH,
                requestFingerprint: REQUEST_FINGERPRINT,
                termsVersion: 'terms-2026-08-23',
                privacyVersion: 'privacy-2026-08-23',
                consentedAt: new Date('2026-08-23T10:00:00.000Z'),
            }),
        });
        expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                type: 'CREATED',
                toStatus: 'PENDING_EMAIL_VERIFICATION',
                actorType: 'SYSTEM',
            }),
        });
        expect(result).toMatchObject({ created: true, subscription: { id: SUBSCRIPTION_ID } });
    });

    it('is idempotent only for the same tenant, request key, and fingerprint', async () => {
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            emailHash: EMAIL_HASH,
            requestKeyHash: REQUEST_KEY_HASH,
            requestFingerprint: REQUEST_FINGERPRINT,
            termsVersion: 'terms-2026-08-23',
            privacyVersion: 'privacy-2026-08-23',
            status: 'PENDING_EMAIL_VERIFICATION',
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            version: 1,
        });

        const result = await createPendingEvaluation(tx, pendingInput());

        expect(result.created).toBe(false);
        expect(tx.subscription.create).not.toHaveBeenCalled();
        expect(tx.selfServiceEnrollment.create).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it('rejects a reused evaluation email hash from another tenant', async () => {
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: 'foreign-enrollment',
            companyId: 'company-foreign',
            subscriptionId: 'subscription-foreign',
            ownerUserId: 'foreign-user',
            emailHash: EMAIL_HASH,
            requestKeyHash: REQUEST_KEY_HASH,
            requestFingerprint: REQUEST_FINGERPRINT,
        });

        await expect(createPendingEvaluation(tx, pendingInput())).rejects.toThrow(
            'EVALUATION_ALREADY_CLAIMED',
        );
        expect(tx.subscription.create).not.toHaveBeenCalled();
    });

    it('rejects malformed hashes and missing legal versions before mutation', async () => {
        const tx = createTx();

        await expect(createPendingEvaluation(tx, pendingInput({ emailHash: 'raw-email' }))).rejects.toThrow(
            'INVALID_ENROLLMENT_INPUT',
        );
        await expect(createPendingEvaluation(tx, pendingInput({ termsVersion: ' ' }))).rejects.toThrow(
            'INVALID_ENROLLMENT_INPUT',
        );
        expect(tx.company.findFirst).not.toHaveBeenCalled();
    });
});

describe('manual evaluation approval lifecycle', () => {
    function enrollment(status = 'PENDING_EMAIL_VERIFICATION') {
        return {
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            status,
            expiresAt: new Date('2026-08-24T00:00:00.000Z'),
            verifiedAt: status === 'PENDING_EMAIL_VERIFICATION' ? null : new Date('2026-08-23T12:30:00.000Z'),
            reviewRequestedAt: status === 'PENDING_EMAIL_VERIFICATION' ? null : new Date('2026-08-23T12:30:00.000Z'),
            reviewedAt: null,
        };
    }

    function pendingApprovalTx() {
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue(enrollment('PENDING_ADMIN_APPROVAL'));
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_ADMIN_APPROVAL',
            version: 2,
            trialStartedAt: null,
            trialEndsAt: null,
        });
        tx.company.findFirst.mockResolvedValue({
            id: COMPANY_ID,
            plan: 'evaluation',
            status: 'pending',
            isActive: false,
            subscriptionStartDate: null,
            subscriptionEndDate: null,
            trialEndsAt: null,
        });
        return tx;
    }

    it('marks email verified but keeps the owner and tenant pending without starting a trial', async () => {
        const tx = createTx();
        const now = new Date('2026-08-23T12:30:00.000Z');
        tx.selfServiceEnrollment.findFirst.mockResolvedValue(enrollment());
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            version: 1,
        });
        tx.company.findFirst.mockResolvedValue({
            id: COMPANY_ID,
            plan: 'evaluation',
            status: 'pending',
            isActive: false,
            subscriptionStartDate: null,
            subscriptionEndDate: null,
            trialEndsAt: null,
        });

        const result = await markEvaluationEmailVerified(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now,
            eventDedupeKey: 'email-verification:invitation-1',
        });

        expect(tx.subscription.updateMany).toHaveBeenCalledWith({
            where: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
                version: 1,
            },
            data: { status: 'PENDING_ADMIN_APPROVAL', version: { increment: 1 } },
        });
        expect(tx.selfServiceEnrollment.updateMany).toHaveBeenCalledWith({
            where: {
                id: ENROLLMENT_ID,
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
            },
            data: {
                status: 'PENDING_ADMIN_APPROVAL',
                verifiedAt: now,
                reviewRequestedAt: now,
            },
        });
        expect(tx.company.updateMany).not.toHaveBeenCalled();
        expect(tx.user.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).toHaveBeenCalledTimes(2);
        expect(result.transitioned).toBe(true);
        expect(result.subscription.status).toBe('PENDING_ADMIN_APPROVAL');
        expect(result.subscription.trialEndsAt).toBeUndefined();
    });

    it('rejects an expired verification without mutating subscription state', async () => {
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            expiresAt: new Date('2026-08-22T00:00:00.000Z'),
        });

        await expect(markEvaluationEmailVerified(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now: new Date('2026-08-23T00:00:00.000Z'),
            eventDedupeKey: 'email-verification:expired',
        })).rejects.toThrow('ENROLLMENT_EXPIRED');

        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.selfServiceEnrollment.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it('treats a pending-approval verification replay as idempotent', async () => {
        const tx = createTx();
        const current = {
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_ADMIN_APPROVAL',
            trialEndsAt: null,
            version: 2,
        };
        tx.selfServiceEnrollment.findFirst.mockResolvedValue(enrollment('PENDING_ADMIN_APPROVAL'));
        tx.subscription.findFirst.mockResolvedValue(current);

        const result = await markEvaluationEmailVerified(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now: new Date('2026-08-23T12:31:00.000Z'),
            eventDedupeKey: 'email-verification:invitation-1',
        });

        expect(result).toMatchObject({ transitioned: false, subscription: current });
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it.each([
        ['invalid-clock', 'INVALID_EVALUATION_INPUT'],
        ['missing-owner-id', 'INVALID_EVALUATION_INPUT'],
        ['missing-enrollment', 'ENROLLMENT_NOT_FOUND'],
        ['missing-subscription', 'SUBSCRIPTION_NOT_FOUND'],
        ['already-rejected', 'INVALID_ENROLLMENT_STATE'],
        ['unverified-owner', 'EVALUATION_OWNER_NOT_VERIFIED'],
        ['activated-company', 'COMPANY_STATE_CHANGED'],
    ])('withholds manual-review eligibility for %s', async (scenario, code) => {
        const tx = pendingApprovalTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue(enrollment());
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'PENDING_EMAIL_VERIFICATION', version: 1,
        });
        if (scenario === 'missing-enrollment') tx.selfServiceEnrollment.findFirst.mockResolvedValue(null);
        if (scenario === 'missing-subscription') tx.subscription.findFirst.mockResolvedValue(null);
        if (scenario === 'already-rejected') tx.selfServiceEnrollment.findFirst.mockResolvedValue(enrollment('REJECTED'));
        if (scenario === 'unverified-owner') tx.user.findFirst.mockResolvedValue({
            id: OWNER_USER_ID, companyId: COMPANY_ID, status: 'PENDING', isActive: false, emailVerified: false,
        });
        if (scenario === 'activated-company') tx.company.findFirst.mockResolvedValue({
            id: COMPANY_ID, plan: 'evaluation', status: 'active', isActive: true,
            subscriptionStartDate: null, subscriptionEndDate: null, trialEndsAt: null,
        });
        await expect(markEvaluationEmailVerified(tx, {
            companyId: COMPANY_ID, ownerUserId: scenario === 'missing-owner-id' ? '' : OWNER_USER_ID,
            now: scenario === 'invalid-clock' ? new Date(NaN) : new Date('2026-08-23T12:30:00.000Z'),
        })).rejects.toThrow(code);
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.selfServiceEnrollment.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it.each(['subscription', 'selfServiceEnrollment', 'user', 'company'] as const)(
        'withholds a rejection event when the %s compare-and-set loses its race', async (delegate) => {
            const tx = pendingApprovalTx();
            tx[delegate].updateMany.mockResolvedValue({ count: 0 });
            await expect(rejectEvaluationRequest(tx, {
                enrollmentId: ENROLLMENT_ID, adminId: 'platform-admin-1', reason: 'Eligibility rejected',
                now: new Date('2026-08-24T09:00:00.000Z'),
            })).rejects.toThrow('EVALUATION_STATE_CONFLICT');
            expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
        },
    );

    it('approves exactly 30 days from the approval clock and updates all mirrors', async () => {
        const tx = pendingApprovalTx();
        const now = new Date('2026-08-24T09:00:00.000Z');

        const approved = await approveEvaluationRequest(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now,
            trialDays: 30,
        });

        const trialEndsAt = new Date(now.getTime() + 30 * DAY_MS);
        expect(approved.subscription.trialEndsAt).toEqual(trialEndsAt);
        expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'PENDING_ADMIN_APPROVAL',
                version: 2,
            }),
            data: expect.objectContaining({
                status: 'TRIALING',
                startedAt: now,
                trialStartedAt: now,
                trialEndsAt,
                currentPeriodStart: now,
                currentPeriodEnd: trialEndsAt,
                version: { increment: 1 },
            }),
        }));
        expect(tx.selfServiceEnrollment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: 'APPROVED',
                reviewedAt: now,
                completedAt: now,
                approvedTrialDays: 30,
            }),
        }));
        expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: OWNER_USER_ID,
                companyId: COMPANY_ID,
                status: 'PENDING',
                isActive: false,
                emailVerified: true,
            }),
            data: { status: 'APPROVED', isActive: true },
        }));
        expect(tx.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: COMPANY_ID,
                status: 'pending',
                isActive: false,
            }),
            data: expect.objectContaining({
                status: 'trial',
                isActive: true,
                subscriptionStartDate: now,
                trialEndsAt,
                subscriptionEndDate: trialEndsAt,
            }),
        }));
        expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type: 'APPROVED',
                fromStatus: 'PENDING_ADMIN_APPROVAL',
                toStatus: 'TRIALING',
                occurredAt: now,
            }),
        });
    });

    it('returns an already-approved evaluation unchanged after a lost-response retry', async () => {
        const tx = pendingApprovalTx();
        const startedAt = new Date('2026-08-24T09:00:00.000Z');
        const trialEndsAt = new Date(startedAt.getTime() + 30 * DAY_MS);
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            ...enrollment('APPROVED'),
            reviewedAt: startedAt,
            reviewedByAdminId: 'platform-admin-1',
            approvedTrialDays: 30,
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'TRIALING',
            version: 3,
            startedAt,
            trialStartedAt: startedAt,
            trialEndsAt,
            currentPeriodStart: startedAt,
            currentPeriodEnd: trialEndsAt,
        });
        tx.company.findFirst.mockResolvedValue({
            id: COMPANY_ID,
            plan: 'evaluation',
            status: 'trial',
            isActive: true,
            subscriptionStartDate: startedAt,
            subscriptionEndDate: trialEndsAt,
            trialEndsAt,
        });
        tx.user.findFirst.mockResolvedValue({
            id: OWNER_USER_ID,
            companyId: COMPANY_ID,
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
        });

        const replay = await approveEvaluationRequest(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now: new Date('2026-08-26T09:00:00.000Z'),
            trialDays: 30,
        });

        expect(replay.subscription.trialStartedAt).toEqual(startedAt);
        expect(replay.subscription.trialEndsAt).toEqual(trialEndsAt);
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.selfServiceEnrollment.updateMany).not.toHaveBeenCalled();
        expect(tx.company.updateMany).not.toHaveBeenCalled();
        expect(tx.user.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it.each([
        ['PENDING_EMAIL_VERIFICATION', 'PENDING_EMAIL_VERIFICATION'],
        ['REJECTED', 'CANCELED'],
        ['EXPIRED', 'EXPIRED'],
    ])('fails closed for enrollment %s and subscription %s', async (enrollmentStatus, subscriptionStatus) => {
        const tx = pendingApprovalTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue(enrollment(enrollmentStatus));
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: subscriptionStatus,
            version: 2,
        });

        await expect(approveEvaluationRequest(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now: new Date('2026-08-24T09:00:00.000Z'),
            trialDays: 30,
        })).rejects.toThrow('EVALUATION_NOT_READY');
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    });

    it('rejects a linked record from another company before mutation', async () => {
        const tx = pendingApprovalTx();
        tx.subscription.findFirst.mockResolvedValue(null);

        await expect(approveEvaluationRequest(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now: new Date('2026-08-24T09:00:00.000Z'),
            trialDays: 30,
        })).rejects.toThrow('EVALUATION_TENANT_MISMATCH');
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    });

    it('lets exactly one concurrent approval win the subscription CAS', async () => {
        const tx = pendingApprovalTx();
        tx.subscription.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });
        const input = {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now: new Date('2026-08-24T09:00:00.000Z'),
            trialDays: 30,
        };

        const outcomes = await Promise.allSettled([
            approveEvaluationRequest(tx, input),
            approveEvaluationRequest(tx, input),
        ]);

        expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(1);
    });

    it('rejects a pending request without creating trial dates', async () => {
        const tx = pendingApprovalTx();
        const now = new Date('2026-08-24T09:00:00.000Z');

        const rejected = await rejectEvaluationRequest(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now,
            reason: 'Evaluation does not meet eligibility requirements.',
        });

        expect(rejected.subscription.status).toBe('CANCELED');
        expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { status: 'REJECTED', isActive: false },
        }));
        expect(tx.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'rejected', isActive: false }),
        }));
    });

    it('changes remaining days from the mutation clock on Company and Subscription together', async () => {
        const tx = pendingApprovalTx();
        const now = new Date('2026-08-30T09:00:00.000Z');
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            ...enrollment('APPROVED'),
            reviewedAt: new Date('2026-08-24T09:00:00.000Z'),
            reviewedByAdminId: 'platform-admin-1',
            approvedTrialDays: 30,
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'TRIALING',
            version: 3,
            trialStartedAt: new Date('2026-08-24T09:00:00.000Z'),
            trialEndsAt: new Date('2026-09-23T09:00:00.000Z'),
        });
        tx.company.findFirst.mockResolvedValue({
            id: COMPANY_ID,
            plan: 'evaluation',
            status: 'trial',
            isActive: true,
        });
        tx.user.findFirst.mockResolvedValue({
            id: OWNER_USER_ID,
            companyId: COMPANY_ID,
            status: 'APPROVED',
            isActive: true,
            emailVerified: true,
        });

        const changed = await setEvaluationRemainingDays(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-2',
            now,
            daysRemaining: 14,
        });

        const expectedEnd = new Date(now.getTime() + 14 * DAY_MS);
        expect(changed.subscription.trialEndsAt).toEqual(expectedEnd);
        expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ trialEndsAt: expectedEnd, currentPeriodEnd: expectedEnd }),
        }));
        expect(tx.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { trialEndsAt: expectedEnd, subscriptionEndDate: expectedEnd },
        }));
    });

    it.each([0, 1.5, 366])('rejects invalid remaining-day value %s', async (daysRemaining) => {
        const tx = pendingApprovalTx();
        await expect(setEvaluationRemainingDays(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-1',
            now: new Date('2026-08-24T09:00:00.000Z'),
            daysRemaining,
        })).rejects.toThrow('INVALID_EVALUATION_DURATION');
        expect(tx.$queryRaw).not.toHaveBeenCalled();
    });
});

describe('transitionSubscription', () => {
    it.each([
        ['PAST_DUE', 'ACTIVE', { status: 'active', isActive: true, suspendedAt: null, suspendedReason: null }],
        ['ACTIVE', 'PAST_DUE', { status: 'past_due', isActive: true }],
        ['ACTIVE', 'SUSPENDED', { status: 'suspended', isActive: false, suspendedReason: 'PROVIDER_EVENT' }],
        ['ACTIVE', 'CANCELED', { status: 'canceled', isActive: false, suspendedReason: 'PROVIDER_EVENT' }],
    ] as const)('synchronizes %s to %s access and records a scoped provider event', async (fromStatus, toStatus, companyState) => {
        const tx = createTx();
        const now = new Date('2026-09-22T12:30:00.000Z');
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: fromStatus, version: 7, startedAt: null,
        });
        const result = await transitionSubscription(tx, {
            companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, expectedVersion: 7, toStatus,
            actorType: 'PROVIDER', reasonCode: 'PROVIDER_EVENT', eventDedupeKey: `paddle:${toStatus}`, occurredAt: now,
        });
        expect(result).toMatchObject({ status: toStatus, version: 8 });
        expect(tx.company.updateMany).toHaveBeenCalledWith({
            where: { id: COMPANY_ID }, data: expect.objectContaining(companyState),
        });
        expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, fromStatus, toStatus,
            actorType: 'PROVIDER', dedupeKey: `paddle:${toStatus}`,
        }) });
        if (toStatus === 'ACTIVE') expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ startedAt: now }),
        }));
        if (toStatus === 'CANCELED') {
            expect(result).toMatchObject({ canceledAt: now, endedAt: now });
            expect(tx.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ subscriptionEndDate: now, suspendedAt: now }),
            }));
        }
    });

    it.each(['completed-replay', 'different-subscription', 'different-status', 'missing-current', 'changed-current', 'stale-version', 'company-race']) (
        'handles a provider %s without duplicate event publication', async (scenario) => {
            const tx = createTx();
            const current = { id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'PAST_DUE', version: 8 };
            tx.subscription.findFirst.mockResolvedValue(current);
            if (scenario !== 'stale-version' && scenario !== 'company-race') tx.subscriptionEvent.findFirst.mockResolvedValue({
                subscriptionId: scenario === 'different-subscription' ? 'foreign-subscription' : SUBSCRIPTION_ID,
                toStatus: scenario === 'different-status' ? 'ACTIVE' : 'PAST_DUE',
            });
            if (scenario === 'missing-current') tx.subscription.findFirst.mockResolvedValue(null);
            if (scenario === 'changed-current' || scenario === 'company-race') tx.subscription.findFirst.mockResolvedValue({ ...current, status: 'ACTIVE', version: 7 });
            if (scenario === 'company-race') tx.company.updateMany.mockResolvedValue({ count: 0 });
            const operation = transitionSubscription(tx, {
                companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, expectedVersion: 7,
                toStatus: 'PAST_DUE', actorType: 'PROVIDER', reasonCode: 'PAYMENT_FAILED',
                eventDedupeKey: 'paddle:event-retry', occurredAt: new Date('2026-09-22T12:30:00.000Z'),
            });
            if (scenario === 'completed-replay') await expect(operation).resolves.toEqual(current);
            else await expect(operation).rejects.toThrow(
                scenario === 'different-subscription' || scenario === 'different-status' ? 'SUBSCRIPTION_EVENT_CONFLICT'
                    : scenario === 'company-race' ? 'COMPANY_STATE_CHANGED' : 'SUBSCRIPTION_CONFLICT',
            );
            expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
            if (scenario !== 'company-race') {
                expect(tx.subscription.updateMany).not.toHaveBeenCalled();
                expect(tx.company.updateMany).not.toHaveBeenCalled();
            }
        },
    );
    it('cannot bypass manual approval through the generic transition API', async () => {
        const tx = createTx();
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_ADMIN_APPROVAL',
            version: 2,
        });

        await expect(transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            expectedVersion: 2,
            toStatus: 'TRIALING',
            actorType: 'ADMIN',
            reasonCode: 'BYPASS_MANUAL_APPROVAL',
            eventDedupeKey: 'bypass-manual-approval',
            occurredAt: new Date('2026-08-24T09:00:00.000Z'),
        })).rejects.toThrow('INVALID_SUBSCRIPTION_TRANSITION');
        expect(tx.company.updateMany).not.toHaveBeenCalled();
    });

    it('keeps the tenant inactive during generic pending-state synchronization', async () => {
        const tx = createTx();
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            version: 1,
        });

        await transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            expectedVersion: 1,
            toStatus: 'PENDING_ADMIN_APPROVAL',
            actorType: 'SYSTEM',
            reasonCode: 'EMAIL_VERIFIED',
            eventDedupeKey: 'pending-admin-sync',
            occurredAt: new Date('2026-08-24T09:00:00.000Z'),
        });

        expect(tx.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: 'pending', isActive: false }),
        }));
    });

    it('uses tenant and version in the compare-and-set update', async () => {
        const tx = createTx();
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'TRIALING',
            version: 2,
        });

        const result = await transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            expectedVersion: 2,
            toStatus: 'EXPIRED',
            actorType: 'SYSTEM',
            reasonCode: 'TRIAL_ENDED',
            eventDedupeKey: 'trial-ended:subscription-1',
            occurredAt: new Date('2026-09-22T12:30:00.000Z'),
        });

        expect(tx.subscription.updateMany).toHaveBeenCalledWith({
            where: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'TRIALING',
                version: 2,
            },
            data: expect.objectContaining({
                status: 'EXPIRED',
                endedAt: new Date('2026-09-22T12:30:00.000Z'),
                version: { increment: 1 },
            }),
        });
        expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                fromStatus: 'TRIALING',
                toStatus: 'EXPIRED',
                actorType: 'SYSTEM',
                reasonCode: 'TRIAL_ENDED',
            }),
        });
        expect(result.status).toBe('EXPIRED');
        expect(result.version).toBe(3);
    });

    it('rejects an invalid transition and a cross-tenant subscription ID', async () => {
        const tx = createTx();
        tx.subscription.findFirst.mockResolvedValueOnce({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'EXPIRED',
            version: 4,
        });
        await expect(transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            expectedVersion: 4,
            toStatus: 'TRIALING',
            actorType: 'ADMIN',
            reasonCode: 'REPLAY_TRIAL',
            eventDedupeKey: 'bad-edge',
            occurredAt: new Date(),
        })).rejects.toThrow('INVALID_SUBSCRIPTION_TRANSITION');

        tx.subscription.findFirst.mockResolvedValueOnce(null);
        await expect(transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: 'foreign-subscription',
            expectedVersion: 1,
            toStatus: 'SUSPENDED',
            actorType: 'ADMIN',
            reasonCode: 'MANUAL',
            eventDedupeKey: 'foreign',
            occurredAt: new Date(),
        })).rejects.toThrow('SUBSCRIPTION_NOT_FOUND');
    });

    it('fails closed when another writer wins the CAS race', async () => {
        const tx = createTx();
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'ACTIVE',
            version: 7,
        });
        tx.subscription.updateMany.mockResolvedValue({ count: 0 });

        await expect(transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            expectedVersion: 7,
            toStatus: 'PAST_DUE',
            actorType: 'PROVIDER',
            reasonCode: 'PAYMENT_FAILED',
            eventDedupeKey: 'paddle:event-1',
            occurredAt: new Date(),
        })).rejects.toThrow('SUBSCRIPTION_CONFLICT');
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });
});

describe('getSubscriptionSummary', () => {
    it('always binds the lookup to the caller company', async () => {
        const db = createTx();
        db.subscription.findFirst.mockResolvedValue({ id: SUBSCRIPTION_ID, companyId: COMPANY_ID });

        await getSubscriptionSummary(COMPANY_ID, db);

        expect(db.subscription.findFirst).toHaveBeenCalledWith({
            where: { companyId: COMPANY_ID },
            select: expect.objectContaining({
                id: true,
                companyId: true,
                planCode: true,
                status: true,
                version: true,
            }),
        });
    });
});

describe('reconcileSubscriptionLifecycles', () => {
    it.each(['renewed-trial', 'removed-enrollment', 'reviewed-enrollment', 'subscription-race', 'enrollment-race', 'company-race']) (
        'does not publish an expiry for a stale %s candidate', async (scenario) => {
            const tx = createTx();
            const now = new Date('2026-08-23T01:00:00.000Z');
            const expiresAt = new Date('2026-08-22T00:00:00.000Z');
            const candidate = {
                id: ENROLLMENT_ID, companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, ownerUserId: OWNER_USER_ID, expiresAt,
            };
            tx.selfServiceEnrollment.findFirst.mockResolvedValue({ ...candidate, status: 'PENDING_EMAIL_VERIFICATION' });
            tx.subscription.findFirst.mockResolvedValue({
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'PENDING_EMAIL_VERIFICATION', version: 1,
            });
            if (scenario === 'removed-enrollment') tx.selfServiceEnrollment.findFirst.mockResolvedValue(null);
            if (scenario === 'reviewed-enrollment') tx.subscription.findFirst.mockResolvedValue({
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'PENDING_ADMIN_APPROVAL', version: 2,
            });
            if (scenario === 'subscription-race') tx.subscription.updateMany.mockResolvedValue({ count: 0 });
            if (scenario === 'enrollment-race') tx.selfServiceEnrollment.updateMany.mockResolvedValue({ count: 0 });
            if (scenario === 'company-race') tx.company.updateMany.mockResolvedValue({ count: 0 });
            if (scenario === 'renewed-trial') tx.subscription.findFirst.mockResolvedValue({
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'TRIALING', version: 2,
            });
            const db = Object.assign(new PrismaClient(), {
                subscription: { findMany: vi.fn().mockResolvedValue(scenario === 'renewed-trial' ? [{
                    id: SUBSCRIPTION_ID, companyId: COMPANY_ID, version: 1, trialEndsAt: expiresAt,
                }] : []) },
                selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue(scenario === 'renewed-trial' ? [] : [candidate]) },
                $transaction: vi.fn((operation: (transaction: Prisma.TransactionClient) => unknown) => operation(tx)),
            });
            const operation = reconcileSubscriptionLifecycles(now, db);
            if (scenario === 'company-race') await expect(operation).rejects.toThrow('COMPANY_STATE_CHANGED');
            else await expect(operation).resolves.toEqual({
                expiredTrials: 0, expiredEnrollments: 0,
                conflicts: ['renewed-trial', 'subscription-race', 'enrollment-race'].includes(scenario) ? 1 : 0,
            });
            expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
        },
    );

    it('expires elapsed trials through the same tenant-scoped CAS path', async () => {
        const tx = createTx();
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'TRIALING',
            version: 3,
            startedAt: new Date('2026-08-01T00:00:00.000Z'),
            trialEndsAt: new Date('2026-08-23T00:00:00.000Z'),
        });
        const db = Object.assign(new PrismaClient(), {
            subscription: {
                findMany: vi.fn().mockResolvedValue([{
                    id: SUBSCRIPTION_ID,
                    companyId: COMPANY_ID,
                    version: 3,
                    trialEndsAt: new Date('2026-08-23T00:00:00.000Z'),
                }]),
            },
            selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
            $transaction: vi.fn((operation: (transaction: Prisma.TransactionClient) => unknown) => operation(tx)),
        });

        const result = await reconcileSubscriptionLifecycles(
            new Date('2026-08-23T00:00:00.000Z'),
            db,
        );

        expect(result).toEqual({ expiredTrials: 1, expiredEnrollments: 0, conflicts: 0 });
        expect(db.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                status: 'TRIALING',
                trialEndsAt: { lte: new Date('2026-08-23T00:00:00.000Z') },
            },
        }));
        expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ companyId: COMPANY_ID, version: 3, status: 'TRIALING' }),
            data: expect.objectContaining({ status: 'EXPIRED' }),
        }));
    });

    it('expires abandoned enrollments once without deleting tenant data', async () => {
        const tx = createTx();
        const expiresAt = new Date('2026-08-22T00:00:00.000Z');
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            expiresAt,
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            version: 1,
        });
        const db = Object.assign(new PrismaClient(), {
            subscription: { findMany: vi.fn().mockResolvedValue([]) },
            selfServiceEnrollment: {
                findMany: vi.fn().mockResolvedValue([{
                    id: ENROLLMENT_ID,
                    companyId: COMPANY_ID,
                    subscriptionId: SUBSCRIPTION_ID,
                    ownerUserId: OWNER_USER_ID,
                    expiresAt,
                }]),
            },
            $transaction: vi.fn((operation: (transaction: Prisma.TransactionClient) => unknown) => operation(tx)),
        });

        const result = await reconcileSubscriptionLifecycles(
            new Date('2026-08-23T01:00:00.000Z'),
            db,
        );

        expect(result).toEqual({ expiredTrials: 0, expiredEnrollments: 1, conflicts: 0 });
        expect(tx.selfServiceEnrollment.updateMany).toHaveBeenCalledWith({
            where: {
                id: ENROLLMENT_ID,
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
                expiresAt,
            },
            data: { status: 'EXPIRED', completedAt: new Date('2026-08-23T01:00:00.000Z') },
        });
        expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                type: 'ENROLLMENT_EXPIRED',
                toStatus: 'EXPIRED',
            }),
        });
        expect(tx.selfServiceEnrollment).not.toHaveProperty('delete');
    });
});

describe('open sign-up Free plan lifecycle', () => {
    const NOW = new Date('2026-11-14T10:00:00.000Z');

    function pendingFreeTx() {
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            expiresAt: new Date('2026-11-15T10:00:00.000Z'),
            verifiedAt: null,
            reviewRequestedAt: null,
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            version: 1,
            trialStartedAt: null,
            trialEndsAt: null,
        });
        tx.company.findFirst.mockResolvedValue({
            id: COMPANY_ID,
            plan: 'free',
            status: 'pending',
            isActive: false,
            subscriptionStartDate: null,
            subscriptionEndDate: null,
            trialEndsAt: null,
        });
        return tx;
    }

    it('creates the pending graph on the free plan with the plan-table limits', async () => {
        const tx = createTx();
        await createPendingEvaluation(tx, pendingInput({ planCode: 'free' }));
        expect(tx.company.updateMany).toHaveBeenCalledWith({
            where: { id: COMPANY_ID },
            data: { plan: 'free', maxUsers: 3, maxFacilities: 1 },
        });
        expect(tx.subscription.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ planCode: 'free', status: 'PENDING_EMAIL_VERIFICATION', source: 'SELF_SERVICE' }),
        });
    });

    it('activates the whole graph in one step: ACTIVE, no trial, no end date, no admin review', async () => {
        const tx = pendingFreeTx();

        const result = await activateFreeSelfRegistration(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now: NOW,
            eventDedupeKey: 'email-verified:invitation-1',
        });

        expect(result.transitioned).toBe(true);
        expect(tx.subscription.updateMany).toHaveBeenCalledWith({
            where: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
                version: 1,
            },
            data: {
                status: 'ACTIVE',
                startedAt: NOW,
                trialStartedAt: null,
                trialEndsAt: null,
                currentPeriodStart: null,
                currentPeriodEnd: null,
                version: { increment: 1 },
            },
        });
        expect(tx.selfServiceEnrollment.updateMany).toHaveBeenCalledWith({
            where: {
                id: ENROLLMENT_ID,
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
            },
            data: {
                status: 'APPROVED',
                verifiedAt: NOW,
                reviewRequestedAt: NOW,
                reviewedAt: NOW,
                reviewedByAdminId: null,
                decisionReason: 'OPEN_SELF_REGISTRATION',
                approvedTrialDays: null,
                completedAt: NOW,
            },
        });
        expect(tx.user.updateMany).toHaveBeenCalledWith({
            where: {
                id: OWNER_USER_ID,
                companyId: COMPANY_ID,
                status: 'PENDING',
                isActive: false,
                emailVerified: true,
            },
            data: { status: 'APPROVED', isActive: true },
        });
        expect(tx.company.updateMany).toHaveBeenCalledWith({
            where: { id: COMPANY_ID, plan: 'free', status: 'pending', isActive: false },
            data: {
                status: 'active',
                isActive: true,
                subscriptionStartDate: NOW,
                subscriptionEndDate: null,
                trialEndsAt: null,
                suspendedAt: null,
                suspendedReason: null,
            },
        });
        expect(tx.subscriptionEvent.create).toHaveBeenCalledTimes(1);
        expect(tx.subscriptionEvent.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                type: 'ACTIVATED',
                fromStatus: 'PENDING_EMAIL_VERIFICATION',
                toStatus: 'ACTIVE',
                dedupeKey: 'email-verified:invitation-1',
            }),
        });
    });

    it('is a harmless no-op when the graph is already activated (second click or retry)', async () => {
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID, companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, ownerUserId: OWNER_USER_ID,
            status: 'APPROVED', expiresAt: new Date('2026-11-15T10:00:00.000Z'),
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'ACTIVE', version: 2,
        });

        const result = await activateFreeSelfRegistration(tx, {
            companyId: COMPANY_ID, ownerUserId: OWNER_USER_ID, now: NOW,
        });

        expect(result.transitioned).toBe(false);
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.company.updateMany).not.toHaveBeenCalled();
        expect(tx.user.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it.each([
        ['invalid input', 'INVALID_EVALUATION_INPUT', (tx: ReturnType<typeof pendingFreeTx>) => {
            void tx;
            return { companyId: '' };
        }],
        ['missing enrollment', 'ENROLLMENT_NOT_FOUND', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.selfServiceEnrollment.findFirst.mockResolvedValue(null);
            return {};
        }],
        ['missing subscription', 'SUBSCRIPTION_NOT_FOUND', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.subscription.findFirst.mockResolvedValue(null);
            return {};
        }],
        ['wrong subscription state', 'INVALID_ENROLLMENT_STATE', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.subscription.findFirst.mockResolvedValue({
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'PENDING_ADMIN_APPROVAL', version: 2,
            });
            return {};
        }],
        ['expired link window', 'ENROLLMENT_EXPIRED', (_tx: ReturnType<typeof pendingFreeTx>) => ({ now: new Date('2026-11-16T00:00:00.000Z') })],
        ['unverified owner', 'EVALUATION_OWNER_NOT_VERIFIED', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.user.findFirst.mockResolvedValue({
                id: OWNER_USER_ID, companyId: COMPANY_ID, status: 'PENDING', isActive: false, emailVerified: false,
            });
            return {};
        }],
        ['non-free company', 'COMPANY_STATE_CHANGED', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.company.findFirst.mockResolvedValue({
                id: COMPANY_ID, plan: 'evaluation', status: 'pending', isActive: false,
                subscriptionStartDate: null, subscriptionEndDate: null, trialEndsAt: null,
            });
            return {};
        }],
        ['subscription race', 'SUBSCRIPTION_CONFLICT', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.subscription.updateMany.mockResolvedValue({ count: 0 });
            return {};
        }],
        ['enrollment race', 'ENROLLMENT_CONFLICT', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.selfServiceEnrollment.updateMany.mockResolvedValue({ count: 0 });
            return {};
        }],
        ['owner race', 'COMPANY_STATE_CHANGED', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.user.updateMany.mockResolvedValue({ count: 0 });
            return {};
        }],
        ['company race', 'COMPANY_STATE_CHANGED', (tx: ReturnType<typeof pendingFreeTx>) => {
            tx.company.updateMany.mockResolvedValue({ count: 0 });
            return {};
        }],
    ])('fails closed without a partial event on %s', async (_name, code, arrange) => {
        const tx = pendingFreeTx();
        const overrides = arrange(tx);

        await expect(activateFreeSelfRegistration(tx, {
            companyId: COMPANY_ID, ownerUserId: OWNER_USER_ID, now: NOW, ...overrides,
        })).rejects.toThrow(code);
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it('expires an abandoned pending free sign-up through the same reconciliation path', async () => {
        const tx = createTx();
        const expiresAt = new Date('2026-11-13T00:00:00.000Z');
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID, companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, ownerUserId: OWNER_USER_ID,
            status: 'PENDING_EMAIL_VERIFICATION', expiresAt,
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID, companyId: COMPANY_ID, status: 'PENDING_EMAIL_VERIFICATION', version: 1,
        });
        const db = Object.assign(new PrismaClient(), {
            subscription: { findMany: vi.fn().mockResolvedValue([]) },
            selfServiceEnrollment: {
                findMany: vi.fn().mockResolvedValue([{
                    id: ENROLLMENT_ID, companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID,
                    ownerUserId: OWNER_USER_ID, expiresAt,
                }]),
            },
            $transaction: vi.fn((operation: (transaction: Prisma.TransactionClient) => unknown) => operation(tx)),
        });

        const result = await reconcileSubscriptionLifecycles(NOW, db);

        expect(result.expiredEnrollments).toBe(1);
        expect(tx.company.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: COMPANY_ID, plan: { in: ['evaluation', 'free'] } },
        }));
    });

    it('leaves an activated Free tenant alone across simulated months', async () => {
        const db = Object.assign(new PrismaClient(), {
            // Mirrors the real predicates: only TRIALING rows past trialEndsAt and
            // abandoned PENDING_EMAIL_VERIFICATION enrollments are candidates.
            subscription: { findMany: vi.fn().mockResolvedValue([]) },
            selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
            $transaction: vi.fn(),
        });
        for (let month = 1; month <= 36; month += 1) {
            const later = new Date(NOW.getTime() + month * 31 * DAY_MS);
            await expect(reconcileSubscriptionLifecycles(later, db)).resolves.toEqual({
                expiredTrials: 0, expiredEnrollments: 0, conflicts: 0,
            });
        }
        expect(db.$transaction).not.toHaveBeenCalled();
        // The ACTIVE Free row has trialEndsAt = null, so it can never match the
        // `status: TRIALING, trialEndsAt <= now` candidate query.
        expect(db.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { status: 'TRIALING', trialEndsAt: { lte: expect.any(Date) } },
        }));
    });
});
