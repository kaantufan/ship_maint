import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Prisma, PrismaClient } from '@prisma/client';
import { classifyMobileAccountAccess, type MobileAccountAccessInput } from './mobileAccountAccessService';
import { isCompanyAuthenticationEligible } from '../utils/userAuthorizationVersion';
import { taxIdDigest } from '../utils/taxId';
import {
    activateFreeSelfRegistration,
    applyAdminPlanChange,
    approveEvaluationRequest,
    ownerPasswordChoiceProof,
    createPendingEvaluation,
    getSubscriptionSummary,
    markEvaluationEmailVerified,
    reconcileSubscriptionLifecycles,
    rejectEvaluationRequest,
    setEvaluationRemainingDays,
    startFleetPilot,
    transitionSubscription,
    type EvaluationLifecycleTransaction,
    type SubscriptionTransaction,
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
        activityLog: { findFirst: vi.fn().mockResolvedValue(null) },
        notificationOutbox: { findFirst: vi.fn().mockResolvedValue(null) },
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
            data: { plan: 'evaluation', maxUsers: 25, maxFacilities: 999 },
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

    it('treats an enrollment stored under the mailbox or the exact-address digest as already claimed', async () => {
        const exactEmailHash = 'e'.repeat(64);
        const tx = createTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID, companyId: 'company-legacy', subscriptionId: 'subscription-legacy',
            ownerUserId: 'user-legacy', emailHash: exactEmailHash, status: 'VERIFIED',
        });

        await expect(createPendingEvaluation(tx, pendingInput({ exactEmailHash })))
            .rejects.toThrow('EVALUATION_ALREADY_CLAIMED');
        expect(tx.selfServiceEnrollment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { OR: [{ emailHash: { in: [EMAIL_HASH, exactEmailHash] } }, { requestKeyHash: REQUEST_KEY_HASH }] },
        }));
        expect(tx.company.updateMany).not.toHaveBeenCalled();

        await expect(createPendingEvaluation(createTx(), pendingInput({ exactEmailHash: 'raw-email' })))
            .rejects.toThrow('INVALID_ENROLLMENT_INPUT');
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
            // No evidence the owner chose a password since verifying: the sign-up one is retired.
            data: { status: 'APPROVED', isActive: true, passwordHash: expect.stringMatching(/^\$2[aby]\$12\$/) },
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

    it.each([
        ['a set-password (initial-setup) or reset activity row', 'activityLog'],
        ['a confirmed password-reset notice', 'notificationOutbox'],
    ] as const)('keeps the password the owner chose when there is %s', async (_label, delegate) => {
        const tx = pendingApprovalTx();
        tx[delegate].findFirst.mockResolvedValue({ id: 'evidence-1' });

        await approveEvaluationRequest(tx, {
            enrollmentId: ENROLLMENT_ID, adminId: 'platform-admin-1', now: new Date('2026-08-24T09:00:00.000Z'), trialDays: 30,
        });

        expect(tx.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'APPROVED', isActive: true } }));
        expect(tx.activityLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ companyId: COMPANY_ID, entityId: OWNER_USER_ID, outcome: 'SUCCESS' }),
        }));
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

    it('refuses to change the days of a started Fleet Pilot (open sign-up enrollment without a review)', async () => {
        const tx = pendingApprovalTx();
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            ...enrollment('APPROVED'),
            reviewedByAdminId: null,
            approvedTrialDays: null,
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'TRIALING',
            version: 3,
            trialStartedAt: new Date('2026-08-24T09:00:00.000Z'),
            trialEndsAt: new Date('2026-09-23T09:00:00.000Z'),
        });
        tx.company.findFirst.mockResolvedValue({ id: COMPANY_ID, plan: 'evaluation', status: 'trial', isActive: true });
        tx.user.findFirst.mockResolvedValue({
            id: OWNER_USER_ID, companyId: COMPANY_ID, status: 'APPROVED', isActive: true, emailVerified: true,
        });

        await expect(setEvaluationRemainingDays(tx, {
            enrollmentId: ENROLLMENT_ID,
            adminId: 'platform-admin-2',
            now: new Date('2026-08-30T09:00:00.000Z'),
            daysRemaining: 300,
        })).rejects.toThrow('EVALUATION_NOT_ACTIVE');
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.company.updateMany).not.toHaveBeenCalled();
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

describe('admin plan change', () => {
    const NOW = new Date('2026-11-14T10:00:00.000Z');
    const START = new Date('2026-10-01T00:00:00.000Z');
    const TRIAL_END = new Date('2026-10-31T00:00:00.000Z');
    const MONTH_MS = 30 * DAY_MS;
    type Row = Record<string, unknown>;
    interface State { subscription: Row | null; company: Row; events: Row[] }

    function applyData(row: Row, data: Row) {
        for (const [key, value] of Object.entries(data)) {
            const increment = (value as { increment?: number } | null)?.increment;
            row[key] = typeof increment === 'number' ? (row[key] as number) + increment : value;
        }
    }

    /** Stateful in-memory stand-in for the three tables the helper touches. */
    function stateTx(state: State, overrides: { subscriptionUpdateCount?: number; companyUpdateCount?: number } = {}) {
        const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => {
            // Prisma JSON path filter: { path: [field], equals }.
            const json = value as { path?: string[]; equals?: unknown } | null;
            return Array.isArray(json?.path)
                ? (row[key] as Row | null | undefined)?.[json.path[0]] === json.equals
                : row[key] === value;
        });
        return {
            subscription: {
                findFirst: vi.fn(async ({ where }: { where: Row }) =>
                    state.subscription && matches(state.subscription, where) ? { ...state.subscription } : null),
                updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                    if (overrides.subscriptionUpdateCount === 0) return { count: 0 };
                    if (!state.subscription || !matches(state.subscription, where)) return { count: 0 };
                    applyData(state.subscription, data);
                    return { count: 1 };
                }),
            },
            company: {
                findFirst: vi.fn(async ({ where }: { where: Row }) =>
                    matches(state.company, where) ? { ...state.company } : null),
                updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                    if (overrides.companyUpdateCount === 0) return { count: 0 };
                    if (!matches(state.company, where)) return { count: 0 };
                    applyData(state.company, data);
                    return { count: 1 };
                }),
            },
            $queryRaw: vi.fn().mockResolvedValue([]),
            subscriptionEvent: {
                findFirst: vi.fn(async ({ where }: { where: Row }) =>
                    state.events.find((event) => matches(event, where)) ?? null),
                create: vi.fn(async ({ data }: { data: Row }) => {
                    state.events.push(data);
                    return data;
                }),
            },
        } as unknown as SubscriptionTransaction & EvaluationLifecycleTransaction;
    }

    function openFreeState(): State {
        return {
            subscription: {
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, planCode: 'free', status: 'ACTIVE', source: 'SELF_SERVICE',
                startedAt: START, trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null,
                currentPeriodStart: null, currentPeriodEnd: null, canceledAt: null, endedAt: null, version: 2,
            },
            company: {
                id: COMPANY_ID, plan: 'free', status: 'active', isActive: true, suspendedAt: null,
                subscriptionStartDate: START, subscriptionEndDate: null, trialEndsAt: null,
            },
            events: [],
        };
    }

    function trialingState(): State {
        return {
            subscription: {
                id: SUBSCRIPTION_ID, companyId: COMPANY_ID, planCode: 'evaluation', status: 'TRIALING', source: 'SELF_SERVICE',
                startedAt: START, trialStartedAt: START, trialEndsAt: TRIAL_END, readOnlyEndsAt: null,
                currentPeriodStart: START, currentPeriodEnd: TRIAL_END, canceledAt: null, endedAt: null, version: 3,
            },
            company: {
                id: COMPANY_ID, plan: 'evaluation', status: 'trial', isActive: true, suspendedAt: null,
                subscriptionStartDate: START, subscriptionEndDate: TRIAL_END, trialEndsAt: TRIAL_END,
            },
            events: [],
        };
    }

    const move = (tx: SubscriptionTransaction, fromPlan: string, toPlan: string) =>
        applyAdminPlanChange(tx, { companyId: COMPANY_ID, adminId: 'admin-1', fromPlan, toPlan, now: NOW });

    function mobileState(state: State, enrollment: 'open-free' | 'reviewed', now: Date) {
        const sub = state.subscription!;
        const reviewed = enrollment === 'reviewed';
        return classifyMobileAccountAccess({
            now,
            subscription: { ...sub } as unknown as MobileAccountAccessInput['subscription'],
            enrollment: {
                companyId: COMPANY_ID, status: 'APPROVED', ownerUserId: 'user-1',
                verifiedAt: START, reviewRequestedAt: START, reviewedAt: START,
                reviewedByAdminId: reviewed ? 'admin-1' : null, approvedTrialDays: reviewed ? 30 : null,
            },
            company: { ...state.company, supportEmail: null, supportUrl: null } as unknown as MobileAccountAccessInput['company'],
            user: {
                id: 'user-1', companyId: COMPANY_ID, status: 'APPROVED', role: 'ADMIN', invitedById: null,
                passwordHash: 'hash', emailVerified: true, createdAt: START, isActive: true,
                deletedAt: null, mobileDeletionRequestedAt: null,
            },
        });
    }

    /** Hourly job against the in-memory subscription, for every simulated month. */
    async function reconcileMonths(state: State, months: number) {
        for (let month = 1; month <= months; month += 1) {
            const now = new Date(NOW.getTime() + month * MONTH_MS);
            const db = Object.assign(new PrismaClient(), {
                subscription: {
                    findMany: vi.fn(async () => {
                        const sub = state.subscription!;
                        return sub.status === 'TRIALING' && (sub.trialEndsAt as Date) <= now ? [sub] : [];
                    }),
                },
                selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
            });
            await expect(reconcileSubscriptionLifecycles(now, db)).resolves.toEqual({
                expiredTrials: 0, expiredEnrollments: 0, conflicts: 0,
            });
            expect(isCompanyAuthenticationEligible({
                isActive: state.company.isActive as boolean,
                status: state.company.status as string,
                subscriptionEndDate: state.company.subscriptionEndDate as Date | null,
                trialEndsAt: state.company.trialEndsAt as Date | null,
            }, now)).toBe(true);
        }
    }

    it('open-sign-up free -> team: plan changes, status/source/dates stay coherent, no event, never expires', async () => {
        const state = openFreeState();
        const tx = stateTx(state);

        await expect(move(tx, 'free', 'team')).resolves.toEqual({ subscriptionId: SUBSCRIPTION_ID, leftTrial: false });

        expect(state.subscription).toMatchObject({
            planCode: 'team', status: 'ACTIVE', source: 'SELF_SERVICE', trialEndsAt: null, currentPeriodEnd: null, version: 3,
        });
        expect(state.company).toMatchObject({ status: 'active', subscriptionEndDate: null, trialEndsAt: null });
        expect(state.events).toEqual([]);
        expect(mobileState(state, 'open-free', NOW)).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
        await reconcileMonths(state, 36);
        expect(mobileState(state, 'open-free', new Date(NOW.getTime() + 36 * MONTH_MS))).toMatchObject({ state: 'ACTIVE' });
    });

    it('evaluation (TRIALING) -> pro: becomes a normal ACTIVE admin-managed tenant that no job expires', async () => {
        const state = trialingState();
        const tx = stateTx(state);

        await expect(move(tx, 'evaluation', 'pro')).resolves.toEqual({ subscriptionId: SUBSCRIPTION_ID, leftTrial: true });

        expect(state.subscription).toMatchObject({
            planCode: 'pro', status: 'ACTIVE', source: 'ADMIN',
            trialStartedAt: null, trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null,
        });
        expect(state.subscription!.version).toBe(5);
        expect(state.company).toMatchObject({
            status: 'active', isActive: true, subscriptionEndDate: null, trialEndsAt: null,
        });
        expect(state.events).toEqual([expect.objectContaining({
            type: 'STATUS_CHANGED', fromStatus: 'TRIALING', toStatus: 'ACTIVE', actorType: 'ADMIN',
            actorId: 'admin-1', reasonCode: 'ADMIN_PLAN_CHANGE', metadata: { fromPlan: 'evaluation', toPlan: 'pro' },
        })]);
        expect(mobileState(state, 'reviewed', NOW)).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
        // Well past the original 30-day trial end.
        await reconcileMonths(state, 36);
        expect(mobileState(state, 'reviewed', new Date(NOW.getTime() + 36 * MONTH_MS))).toMatchObject({ state: 'ACTIVE' });
    });

    it('evaluation (TRIALING) -> free is allowed and non-expiring', async () => {
        const state = trialingState();

        await move(stateTx(state), 'evaluation', 'free');

        expect(state.subscription).toMatchObject({ planCode: 'free', status: 'ACTIVE', source: 'ADMIN', trialEndsAt: null });
        expect(mobileState(state, 'reviewed', NOW)).toMatchObject({ state: 'ACTIVE' });
        await reconcileMonths(state, 24);
    });

    it('paid plan with an admin-set period end -> free drops the end date on both sides', async () => {
        const state = openFreeState();
        Object.assign(state.subscription!, { planCode: 'basic', source: 'ADMIN', currentPeriodEnd: new Date('2027-03-01T00:00:00.000Z') });
        Object.assign(state.company, { plan: 'basic', subscriptionEndDate: new Date('2027-03-01T00:00:00.000Z') });

        await move(stateTx(state), 'basic', 'free');

        expect(state.subscription).toMatchObject({ planCode: 'free', source: 'ADMIN', currentPeriodEnd: null });
        expect(state.company).toMatchObject({ subscriptionEndDate: null, trialEndsAt: null });
    });

    it('paid -> paid keeps the admin-set period end and touches no company field', async () => {
        const state = openFreeState();
        const end = new Date('2027-03-01T00:00:00.000Z');
        Object.assign(state.subscription!, { planCode: 'basic', source: 'ADMIN', currentPeriodEnd: end });
        Object.assign(state.company, { plan: 'basic', subscriptionEndDate: end });
        const tx = stateTx(state);

        await move(tx, 'basic', 'team');

        expect(state.subscription).toMatchObject({ planCode: 'team', source: 'ADMIN', currentPeriodEnd: end });
        expect(state.company.subscriptionEndDate).toBe(end);
        expect(tx.company.updateMany).not.toHaveBeenCalled();
    });

    it('does nothing for a tenant without a subscription row', async () => {
        const state = openFreeState();
        state.subscription = null;
        const tx = stateTx(state);

        await expect(move(tx, 'free', 'team')).resolves.toBeNull();
        expect(tx.company.updateMany).not.toHaveBeenCalled();
    });

    it('fails closed on a concurrent subscription write and on a missing company row', async () => {
        await expect(move(stateTx(openFreeState(), { subscriptionUpdateCount: 0 }), 'free', 'team'))
            .rejects.toThrow('SUBSCRIPTION_CONFLICT');

        const state = trialingState();
        state.company.id = 'other-company';
        await expect(move(stateTx(state), 'evaluation', 'pro')).rejects.toThrow('COMPANY_STATE_CHANGED');
    });

    describe('fleet pilot', () => {
        const PILOT_END = new Date(NOW.getTime() + 30 * DAY_MS);
        const TAX_ID = '1234567890';
        const TAX_DIGEST = taxIdDigest(TAX_ID);
        const start = (tx: EvaluationLifecycleTransaction, taxId = TAX_ID, now = NOW) =>
            startFleetPilot(tx, { companyId: COMPANY_ID, adminId: 'admin-1', taxId, now });

        function authEligible(state: State, now: Date) {
            return isCompanyAuthenticationEligible({
                isActive: state.company.isActive as boolean,
                status: state.company.status as string,
                subscriptionEndDate: state.company.subscriptionEndDate as Date | null,
                trialEndsAt: state.company.trialEndsAt as Date | null,
            }, now);
        }

        /** One hourly run against the in-memory graph. */
        async function reconcileAt(state: State, now: Date) {
            const tx = stateTx(state);
            const db = Object.assign(new PrismaClient(), {
                subscription: {
                    findMany: vi.fn(async () => {
                        const sub = state.subscription!;
                        return sub.status === 'TRIALING' && (sub.trialEndsAt as Date) <= now ? [{ ...sub }] : [];
                    }),
                },
                selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
                $transaction: vi.fn((operation: (transaction: unknown) => unknown) => operation(tx)),
            });
            return reconcileSubscriptionLifecycles(now, db);
        }

        it('starts a 30-day fleet-wide pilot on an active Free workspace and records the once-only marker', async () => {
            const state = openFreeState();
            const tx = stateTx(state);

            const result = await start(tx, ' 123.456-78/90 ');

            expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
            expect(result.company).toEqual({
                id: COMPANY_ID, plan: 'evaluation', status: 'trial', maxFacilities: 999, maxUsers: 25,
                maxEquipment: null, maxStorageMB: null, taxId: TAX_ID,
            });
            expect(state.subscription).toMatchObject({
                planCode: 'evaluation', status: 'TRIALING', source: 'ADMIN',
                trialStartedAt: NOW, trialEndsAt: PILOT_END, currentPeriodStart: NOW, currentPeriodEnd: PILOT_END,
                version: 3,
            });
            expect(state.company).toMatchObject({
                plan: 'evaluation', status: 'trial', isActive: true, suspendedAt: null,
                subscriptionStartDate: NOW, subscriptionEndDate: PILOT_END, trialEndsAt: PILOT_END,
                maxFacilities: 999, maxUsers: 25, maxEquipment: null, maxStorageMB: null, taxId: TAX_ID,
            });
            expect(state.events).toEqual([expect.objectContaining({
                companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, type: 'STATUS_CHANGED',
                fromStatus: 'ACTIVE', toStatus: 'TRIALING', actorType: 'ADMIN', actorId: 'admin-1',
                reasonCode: 'FLEET_PILOT_STARTED', dedupeKey: 'fleet-pilot-started',
                metadata: { taxIdDigest: TAX_DIGEST, maxUsers: 25, maxFacilities: 999, trialDays: 30 },
            })]);
            // O-4: the event log cannot be erased, so the number itself never reaches it or the lock key.
            expect(JSON.stringify(state.events)).not.toContain(TAX_ID);
            // The tax-number lookup is cross-tenant by design; every other read and write is bound to the tenant.
            const eventReads = vi.mocked(tx.subscriptionEvent.findFirst).mock.calls;
            const taxReads = eventReads.filter((call) => 'metadata' in (call[0] as { where: Row }).where);
            expect(taxReads).toEqual([[{
                where: { dedupeKey: 'fleet-pilot-started', metadata: { path: ['taxIdDigest'], equals: TAX_DIGEST } },
                select: { id: true },
            }]]);
            const lock = vi.mocked(tx.$queryRaw).mock.calls[1][0] as unknown as Prisma.Sql;
            expect(lock.sql).toContain('pg_advisory_xact_lock(hashtext(');
            expect(lock.values).toEqual([`fleet-pilot-tax:${TAX_DIGEST}`]);
            for (const call of [
                ...vi.mocked(tx.subscription.findFirst).mock.calls,
                ...vi.mocked(tx.subscription.updateMany).mock.calls,
                ...eventReads.filter((call) => !taxReads.includes(call)),
            ]) {
                expect((call[0] as { where: Row }).where).toMatchObject({ companyId: COMPANY_ID });
            }
            for (const call of [...vi.mocked(tx.company.findFirst).mock.calls, ...vi.mocked(tx.company.updateMany).mock.calls]) {
                expect((call[0] as { where: Row }).where).toMatchObject({ id: COMPANY_ID });
            }
            expect(authEligible(state, NOW)).toBe(true);
            expect(mobileState(state, 'open-free', NOW)).toMatchObject({ state: 'TRIAL', mode: 'FULL' });
        });

        it('refuses an invalid tax number and a missing admin before touching the database', async () => {
            for (const taxId of ['', '   ', '1234', 'A'.repeat(21), '12345_678', 'İ12345', 42 as unknown as string]) {
                const tx = stateTx(openFreeState());
                await expect(start(tx, taxId)).rejects.toThrow('INVALID_FLEET_PILOT_INPUT');
                expect(tx.$queryRaw).not.toHaveBeenCalled();
            }
            const tx = stateTx(openFreeState());
            await expect(startFleetPilot(tx, { companyId: COMPANY_ID, adminId: '', taxId: TAX_ID, now: NOW }))
                .rejects.toThrow('INVALID_FLEET_PILOT_INPUT');
            await expect(start(tx, TAX_ID, new Date('invalid'))).rejects.toThrow('INVALID_EVALUATION_INPUT');
        });

        it('gives a tax number the pilot only once across workspaces', async () => {
            const state = openFreeState();
            state.events.push({
                companyId: 'other-company', dedupeKey: 'fleet-pilot-started', metadata: { taxIdDigest: TAX_DIGEST },
            });
            const tx = stateTx(state);

            await expect(start(tx, '123 456 7890')).rejects.toThrow('FLEET_PILOT_TAX_ID_USED');
            expect(tx.subscription.updateMany).not.toHaveBeenCalled();
            expect(tx.company.updateMany).not.toHaveBeenCalled();
            await expect(start(stateTx(state), '9876543210')).resolves.toMatchObject({ company: { taxId: '9876543210' } });
        });

        it('refuses a tax number that differs from the one stored on the workspace', async () => {
            const state = openFreeState();
            state.company.taxId = '9876543210';
            const tx = stateTx(state);

            await expect(start(tx)).rejects.toThrow('FLEET_PILOT_TAX_ID_MISMATCH');
            expect(tx.company.updateMany).not.toHaveBeenCalled();
            await expect(start(stateTx(state), '98765-43210')).resolves.toMatchObject({ company: { taxId: '9876543210' } });
        });

        it('gives each workspace the pilot only once, even after a plan change cleared the trial dates', async () => {
            const state = openFreeState();
            await start(stateTx(state));
            await expect(start(stateTx(state))).rejects.toThrow('FLEET_PILOT_ALREADY_USED');

            await move(stateTx(state), 'evaluation', 'free');
            expect(state.subscription).toMatchObject({ planCode: 'free', status: 'ACTIVE', trialStartedAt: null, trialEndsAt: null });
            expect(state.company).toMatchObject({ plan: 'evaluation', status: 'active' });
            state.company.plan = 'free'; // the PATCH route writes the plan after applyAdminPlanChange

            const tx = stateTx(state);
            await expect(start(tx)).rejects.toThrow('FLEET_PILOT_ALREADY_USED');
            expect(tx.subscription.updateMany).not.toHaveBeenCalled();
            expect(state.events.filter((event) => event.dedupeKey === 'fleet-pilot-started')).toHaveLength(1);
        });

        it.each([
            ['a paid workspace', (state: State) => { state.company.plan = 'basic'; state.subscription!.planCode = 'basic'; }, 'FLEET_PILOT_NOT_ELIGIBLE'],
            ['a suspended workspace', (state: State) => Object.assign(state.company, { status: 'suspended', isActive: false }), 'FLEET_PILOT_NOT_ELIGIBLE'],
            ['an expired workspace', (state: State) => { state.subscription!.status = 'EXPIRED'; Object.assign(state.company, { status: 'expired', isActive: false }); }, 'FLEET_PILOT_NOT_ELIGIBLE'],
            ['a Free company whose subscription row is on another plan', (state: State) => { state.subscription!.planCode = 'basic'; }, 'FLEET_PILOT_NOT_ELIGIBLE'],
            ['a workspace without a subscription row', (state: State) => { state.subscription = null; }, 'SUBSCRIPTION_NOT_FOUND'],
            ['a subscription row of another tenant', (state: State) => { state.subscription!.companyId = 'company-2'; }, 'SUBSCRIPTION_NOT_FOUND'],
            ['a missing company', (state: State) => { state.company.id = 'company-2'; }, 'COMPANY_NOT_FOUND'],
        ])('refuses %s without writing', async (_label, arrange, code) => {
            const state = openFreeState();
            arrange(state);
            const tx = stateTx(state);

            await expect(start(tx)).rejects.toThrow(code);
            expect(tx.subscription.updateMany).not.toHaveBeenCalled();
            expect(tx.company.updateMany).not.toHaveBeenCalled();
            expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
        });

        it('lets only one of two concurrent starts win (subscription or company compare-and-set)', async () => {
            await expect(start(stateTx(openFreeState(), { subscriptionUpdateCount: 0 })))
                .rejects.toThrow('FLEET_PILOT_STATE_CONFLICT');
            const state = openFreeState();
            const tx = stateTx(state, { companyUpdateCount: 0 });
            await expect(start(tx)).rejects.toThrow('FLEET_PILOT_STATE_CONFLICT');
            expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
            const raw = vi.mocked(tx.$queryRaw).mock.calls[0][0] as unknown as Prisma.Sql;
            expect(raw.sql).toContain('FOR UPDATE OF company, subscription');
            expect(raw.values).toEqual([COMPANY_ID]);
        });

        it('fails closed when the transaction cannot lock rows', async () => {
            const tx = stateTx(openFreeState()) as unknown as Record<string, unknown>;
            tx.$queryRaw = undefined;
            await expect(start(tx as unknown as EvaluationLifecycleTransaction)).rejects.toThrow('FLEET_PILOT_LOCK_UNAVAILABLE');
        });

        it('day 31: the hourly job expires the pilot and closes the workspace without deleting anything', async () => {
            const state = openFreeState();
            await start(stateTx(state));

            await expect(reconcileAt(state, new Date(PILOT_END.getTime() - 60_000)))
                .resolves.toEqual({ expiredTrials: 0, expiredEnrollments: 0, conflicts: 0 });
            expect(authEligible(state, new Date(PILOT_END.getTime() - 60_000))).toBe(true);

            const after = new Date(PILOT_END.getTime() + 60 * 60 * 1000);
            await expect(reconcileAt(state, after)).resolves.toEqual({ expiredTrials: 1, expiredEnrollments: 0, conflicts: 0 });

            expect(state.subscription).toMatchObject({
                planCode: 'evaluation', status: 'EXPIRED', endedAt: after,
                trialStartedAt: NOW, trialEndsAt: PILOT_END,
            });
            expect(state.company).toMatchObject({
                plan: 'evaluation', status: 'expired', isActive: false, suspendedAt: after,
                suspendedReason: 'TRIAL_ENDED', subscriptionEndDate: after, maxFacilities: 999, maxUsers: 25,
            });
            expect(state.events.at(-1)).toMatchObject({ fromStatus: 'TRIALING', toStatus: 'EXPIRED', reasonCode: 'TRIAL_ENDED' });
            expect(authEligible(state, after)).toBe(false);
            expect(mobileState(state, 'open-free', after)).toMatchObject({ mode: 'BLOCKED' });
        });

        it('reopens an expired pilot on the plan the operator chooses', async () => {
            const state = openFreeState();
            await start(stateTx(state));
            const after = new Date(PILOT_END.getTime() + 60 * 60 * 1000);
            await reconcileAt(state, after);

            const tx = stateTx(state);
            await expect(applyAdminPlanChange(tx, {
                companyId: COMPANY_ID, adminId: 'admin-1', fromPlan: 'evaluation', toPlan: 'pro', now: after,
            })).resolves.toEqual({ subscriptionId: SUBSCRIPTION_ID, leftTrial: true });

            expect(state.subscription).toMatchObject({
                planCode: 'pro', status: 'ACTIVE', source: 'ADMIN', endedAt: null, canceledAt: null,
                trialStartedAt: null, trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null,
            });
            expect(state.company).toMatchObject({
                status: 'active', isActive: true, suspendedAt: null, suspendedReason: null,
                subscriptionEndDate: null, trialEndsAt: null,
            });
            expect(state.events.at(-1)).toMatchObject({
                fromStatus: 'EXPIRED', toStatus: 'ACTIVE', reasonCode: 'ADMIN_PLAN_CHANGE', actorId: 'admin-1',
            });
            expect(authEligible(state, after)).toBe(true);
            expect(mobileState(state, 'open-free', after)).toMatchObject({ state: 'ACTIVE', mode: 'FULL' });
            await reconcileMonths(state, 24);
        });

        it.each(['free', 'basic', 'enterprise'])('reopens an expired pilot on %s as well', async (toPlan) => {
            const state = openFreeState();
            await start(stateTx(state));
            const after = new Date(PILOT_END.getTime() + DAY_MS);
            await reconcileAt(state, after);

            await applyAdminPlanChange(stateTx(state), {
                companyId: COMPANY_ID, adminId: 'admin-1', fromPlan: 'evaluation', toPlan, now: after,
            });

            expect(state.subscription).toMatchObject({ planCode: toPlan, status: 'ACTIVE', endedAt: null });
            expect(authEligible(state, after)).toBe(true);
        });

        it('changes the plan during an active pilot through the TRIALING branch', async () => {
            const state = openFreeState();
            await start(stateTx(state));
            const later = new Date(NOW.getTime() + 10 * DAY_MS);

            await applyAdminPlanChange(stateTx(state), {
                companyId: COMPANY_ID, adminId: 'admin-1', fromPlan: 'evaluation', toPlan: 'basic', now: later,
            });

            expect(state.subscription).toMatchObject({
                planCode: 'basic', status: 'ACTIVE', source: 'ADMIN', trialEndsAt: null, currentPeriodEnd: null,
            });
            expect(state.company).toMatchObject({ status: 'active', isActive: true, subscriptionEndDate: null, trialEndsAt: null });
            expect(mobileState(state, 'open-free', later)).toMatchObject({ state: 'ACTIVE' });
            await reconcileMonths(state, 12);
        });

        describe('operator suspension', () => {
            const SUSPENDED_AT = new Date(NOW.getTime() + 10 * DAY_MS);
            // What the Suspend and Activate tenant routes write.
            const suspend = (state: State) => Object.assign(state.company, {
                status: 'suspended', isActive: false, suspendedAt: SUSPENDED_AT, suspendedReason: 'Unpaid invoice',
            });
            const activate = (state: State) => Object.assign(state.company, {
                status: 'active', isActive: true, suspendedAt: null, suspendedReason: null,
            });

            it('refuses a plan change on a suspended running pilot and keeps the workspace closed', async () => {
                const state = openFreeState();
                await start(stateTx(state));
                suspend(state);
                const tx = stateTx(state);

                await expect(move(tx, 'evaluation', 'pro')).rejects.toThrow('TENANT_SUSPENDED');
                expect(tx.subscription.updateMany).not.toHaveBeenCalled();
                expect(tx.company.updateMany).not.toHaveBeenCalled();
                expect(state.subscription).toMatchObject({ planCode: 'evaluation', status: 'TRIALING' });
                expect(state.company).toMatchObject({ status: 'suspended', isActive: false, suspendedReason: 'Unpaid invoice' });
            });

            it('day 31 keeps a pilot suspended on day 10 suspended, and a plan change cannot reopen it', async () => {
                const state = openFreeState();
                await start(stateTx(state));
                suspend(state);
                const after = new Date(PILOT_END.getTime() + 60 * 60 * 1000);

                await expect(reconcileAt(state, after)).resolves.toEqual({ expiredTrials: 1, expiredEnrollments: 0, conflicts: 0 });
                expect(state.subscription).toMatchObject({ status: 'EXPIRED', endedAt: after });
                expect(state.company).toMatchObject({
                    status: 'suspended', isActive: false, suspendedAt: SUSPENDED_AT, suspendedReason: 'Unpaid invoice',
                    subscriptionEndDate: after,
                });
                expect(authEligible(state, after)).toBe(false);

                await expect(applyAdminPlanChange(stateTx(state), {
                    companyId: COMPANY_ID, adminId: 'admin-1', fromPlan: 'evaluation', toPlan: 'pro', now: after,
                })).rejects.toThrow('TENANT_SUSPENDED');
                expect(state.subscription).toMatchObject({ planCode: 'evaluation', status: 'EXPIRED' });
                expect(state.company).toMatchObject({ status: 'suspended', isActive: false });
            });

            it('reopens the ended pilot on a plan change once the operator has activated the workspace', async () => {
                const state = openFreeState();
                await start(stateTx(state));
                suspend(state);
                const after = new Date(PILOT_END.getTime() + 60 * 60 * 1000);
                await reconcileAt(state, after);
                activate(state);
                // Activate alone does not reopen an ended pilot: the recorded end date still closes it.
                expect(authEligible(state, new Date(after.getTime() + 60_000))).toBe(false);

                await expect(applyAdminPlanChange(stateTx(state), {
                    companyId: COMPANY_ID, adminId: 'admin-1', fromPlan: 'evaluation', toPlan: 'pro', now: after,
                })).resolves.toEqual({ subscriptionId: SUBSCRIPTION_ID, leftTrial: true });
                expect(state.subscription).toMatchObject({ planCode: 'pro', status: 'ACTIVE', endedAt: null });
                expect(state.company).toMatchObject({ status: 'active', isActive: true, subscriptionEndDate: null });
                expect(authEligible(state, after)).toBe(true);
            });
        });

        it('refuses a pilot to a workspace whose earlier manual evaluation was approved', async () => {
            const state = openFreeState();
            state.events.push({
                companyId: COMPANY_ID, subscriptionId: SUBSCRIPTION_ID, toStatus: 'TRIALING',
                reasonCode: 'MANUAL_EVALUATION_APPROVED', dedupeKey: 'evaluation-approved:enrollment-1',
            });
            const tx = stateTx(state);

            await expect(start(tx)).rejects.toThrow('FLEET_PILOT_ALREADY_USED');
            expect(tx.subscription.updateMany).not.toHaveBeenCalled();
            expect(tx.company.updateMany).not.toHaveBeenCalled();
        });

        it('does not reopen an EXPIRED graph that never had a trial (unverified e-mail sign-up)', async () => {
            const ended = new Date('2026-10-02T00:00:00.000Z');
            const state = openFreeState();
            Object.assign(state.subscription!, { status: 'EXPIRED', startedAt: null, endedAt: ended });
            Object.assign(state.company, {
                status: 'expired', isActive: false, subscriptionStartDate: null, subscriptionEndDate: ended,
                suspendedAt: ended, suspendedReason: 'EMAIL_VERIFICATION_EXPIRED',
            });
            const tx = stateTx(state);

            await expect(move(tx, 'free', 'basic')).resolves.toEqual({ subscriptionId: SUBSCRIPTION_ID, leftTrial: false });

            expect(state.subscription).toMatchObject({ planCode: 'basic', status: 'EXPIRED', endedAt: ended, source: 'SELF_SERVICE' });
            expect(state.company).toMatchObject({ status: 'expired', isActive: false, suspendedReason: 'EMAIL_VERIFICATION_EXPIRED' });
            expect(state.events).toEqual([]);
            expect(authEligible(state, NOW)).toBe(false);
        });
    });
});

describe('ownerPasswordChoiceProof (review Y-1)', () => {
    type Row = { companyId: string; entityType: string; entityId: string; outcome: string; eventCode: string; metadata: Record<string, unknown> | null };
    // Evaluates the where clauses this helper uses, so a too-loose filter shows up here.
    function evidence(rows: Row[], notices: Array<{ companyId: string; recipientId: string; eventType: string; deliveryStatus: string }> = []) {
        type Condition = unknown | { in: unknown[] } | { path: string[]; equals: unknown };
        const matches = (row: Row, where: Record<string, Condition>) => Object.entries(where).every(([key, expected]) => {
            if (key === 'metadata') {
                const { path, equals } = expected as { path: string[]; equals: unknown };
                return row.metadata?.[path[0]] === equals;
            }
            const actual = (row as Record<string, unknown>)[key];
            return expected && typeof expected === 'object' && 'in' in expected ? (expected as { in: unknown[] }).in.includes(actual) : actual === expected;
        });
        return {
            activityLog: { findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => rows.find((row) => matches(row, where)) ?? null) },
            notificationOutbox: {
                findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => notices.find((notice) => (
                    Object.entries(where).every(([key, value]) => (notice as Record<string, unknown>)[key] === value)
                )) ?? null),
            },
        };
    }
    const owner = { companyId: COMPANY_ID, userId: OWNER_USER_ID };
    const row = (eventCode: string, metadata: Record<string, unknown> | null, overrides: Partial<Row> = {}): Row => ({
        companyId: COMPANY_ID, entityType: 'User', entityId: OWNER_USER_ID, outcome: 'SUCCESS', eventCode, metadata, ...overrides,
    });

    it('does not accept a change made while signed in with the sign-up password', async () => {
        // The attacker's path: sign in with the known sign-up password, then /auth/change-password (also impersonation).
        const tx = evidence([row('PASSWORD_CHANGED', { isGodSession: false }), row('PASSWORD_CHANGED', null)]);
        await expect(ownerPasswordChoiceProof(tx as never, owner)).resolves.toBeNull();
    });

    it.each([
        ['initial-setup', [row('PASSWORD_CHANGED', { flow: 'initial-setup' })]],
        ['reset', [row('PASSWORD_RESET', {})]],
        ['retired', [row('PASSWORD_RESET', { flow: 'sign-up-password-retired' })]],
    ] as const)('accepts mailbox-backed proof: %s', async (proof, rows) => {
        await expect(ownerPasswordChoiceProof(evidence([...rows]) as never, owner)).resolves.toBe(proof);
    });

    it('accepts a confirmed reset notice, but not one that was only sent', async () => {
        const notice = { companyId: COMPANY_ID, recipientId: OWNER_USER_ID, eventType: 'SECURITY_PASSWORD_RESET' };
        await expect(ownerPasswordChoiceProof(evidence([], [{ ...notice, deliveryStatus: 'CONFIRMED' }]) as never, owner)).resolves.toBe('reset-notice');
        await expect(ownerPasswordChoiceProof(evidence([], [{ ...notice, deliveryStatus: 'SENT' }]) as never, owner)).resolves.toBeNull();
    });

    it('ignores failures and other users or tenants', async () => {
        const tx = evidence([
            row('PASSWORD_RESET', {}, { outcome: 'FAILURE' }),
            row('PASSWORD_RESET', {}, { entityId: 'someone-else' }),
            row('PASSWORD_CHANGED', { flow: 'initial-setup' }, { companyId: 'company-2' }),
        ]);
        await expect(ownerPasswordChoiceProof(tx as never, owner)).resolves.toBeNull();
    });
});
