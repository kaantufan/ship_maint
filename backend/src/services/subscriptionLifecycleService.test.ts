import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
    activateVerifiedEvaluation,
    createPendingEvaluation,
    getSubscriptionSummary,
    reconcileSubscriptionLifecycles,
    transitionSubscription,
} from './subscriptionLifecycleService';

const COMPANY_ID = 'company-1';
const SUBSCRIPTION_ID = 'subscription-1';
const ENROLLMENT_ID = 'enrollment-1';
const OWNER_USER_ID = 'user-1';
const EMAIL_HASH = 'a'.repeat(64);
const REQUEST_KEY_HASH = 'b'.repeat(64);
const REQUEST_FINGERPRINT = 'c'.repeat(64);

function createTx() {
    return {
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
    } as any;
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

    it('locks the lifecycle, source, provider, actor, and enrollment states', () => {
        for (const value of [
            'PENDING_EMAIL_VERIFICATION',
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
    });

    it('requires one subscription and usage day per company and one evaluation per email hash', () => {
        expect(schema).toMatch(/model Subscription \{[\s\S]*companyId\s+String\s+@unique/);
        expect(schema).toMatch(/model SubscriptionUsageSnapshot \{[\s\S]*@@unique\(\[companyId, day\]\)/);
        expect(schema).toMatch(/model SelfServiceEnrollment \{[\s\S]*emailHash\s+String\s+@unique/);
        expect(schema).toMatch(/model SubscriptionEvent \{[\s\S]*companyId\s+String/);
        expect(schema).toMatch(/model SubscriptionEvent \{[\s\S]*actorType\s+SubscriptionActorType/);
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

describe('activateVerifiedEvaluation', () => {
    it('activates exactly 30 days using tenant-scoped CAS and appends one event', async () => {
        const tx = createTx();
        const now = new Date('2026-08-23T12:30:00.000Z');
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            expiresAt: new Date('2026-08-24T00:00:00.000Z'),
        });
        tx.subscription.findFirst.mockResolvedValue({
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'PENDING_EMAIL_VERIFICATION',
            version: 1,
        });

        const result = await activateVerifiedEvaluation(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now,
            eventDedupeKey: 'email-verification:invitation-1',
        });

        const trialEndsAt = new Date('2026-09-22T12:30:00.000Z');
        expect(tx.subscription.updateMany).toHaveBeenCalledWith({
            where: {
                id: SUBSCRIPTION_ID,
                companyId: COMPANY_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
                version: 1,
            },
            data: expect.objectContaining({
                status: 'TRIALING',
                trialStartedAt: now,
                trialEndsAt,
                currentPeriodStart: now,
                currentPeriodEnd: trialEndsAt,
                version: { increment: 1 },
            }),
        });
        expect(tx.selfServiceEnrollment.updateMany).toHaveBeenCalledWith({
            where: {
                id: ENROLLMENT_ID,
                companyId: COMPANY_ID,
                subscriptionId: SUBSCRIPTION_ID,
                status: 'PENDING_EMAIL_VERIFICATION',
            },
            data: { status: 'VERIFIED', verifiedAt: now, completedAt: now },
        });
        expect(tx.company.updateMany).toHaveBeenCalledWith({
            where: {
                id: COMPANY_ID,
                plan: 'evaluation',
                status: 'pending',
                isActive: true,
            },
            data: {
                status: 'trial',
                isActive: true,
                subscriptionStartDate: now,
                subscriptionEndDate: trialEndsAt,
                trialEndsAt,
            },
        });
        expect(tx.subscriptionEvent.create).toHaveBeenCalledTimes(1);
        expect(result.subscription.status).toBe('TRIALING');
        expect(result.subscription.trialEndsAt).toEqual(trialEndsAt);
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

        await expect(activateVerifiedEvaluation(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now: new Date('2026-08-23T00:00:00.000Z'),
            eventDedupeKey: 'email-verification:expired',
        })).rejects.toThrow('ENROLLMENT_EXPIRED');

        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.selfServiceEnrollment.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });

    it('treats verification replay as idempotent after activation', async () => {
        const tx = createTx();
        const current = {
            id: SUBSCRIPTION_ID,
            companyId: COMPANY_ID,
            status: 'TRIALING',
            trialEndsAt: new Date('2026-09-22T12:30:00.000Z'),
            version: 2,
        };
        tx.selfServiceEnrollment.findFirst.mockResolvedValue({
            id: ENROLLMENT_ID,
            companyId: COMPANY_ID,
            subscriptionId: SUBSCRIPTION_ID,
            ownerUserId: OWNER_USER_ID,
            status: 'VERIFIED',
            expiresAt: new Date('2026-08-24T00:00:00.000Z'),
        });
        tx.subscription.findFirst.mockResolvedValue(current);

        const result = await activateVerifiedEvaluation(tx, {
            companyId: COMPANY_ID,
            ownerUserId: OWNER_USER_ID,
            now: new Date('2026-08-23T12:31:00.000Z'),
            eventDedupeKey: 'email-verification:invitation-1',
        });

        expect(result).toEqual({ activated: false, subscription: current });
        expect(tx.subscription.updateMany).not.toHaveBeenCalled();
        expect(tx.subscriptionEvent.create).not.toHaveBeenCalled();
    });
});

describe('transitionSubscription', () => {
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
            toStatus: 'EXPIRED' as any,
            actorType: 'SYSTEM' as any,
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
            toStatus: 'TRIALING' as any,
            actorType: 'ADMIN' as any,
            reasonCode: 'REPLAY_TRIAL',
            eventDedupeKey: 'bad-edge',
            occurredAt: new Date(),
        })).rejects.toThrow('INVALID_SUBSCRIPTION_TRANSITION');

        tx.subscription.findFirst.mockResolvedValueOnce(null);
        await expect(transitionSubscription(tx, {
            companyId: COMPANY_ID,
            subscriptionId: 'foreign-subscription',
            expectedVersion: 1,
            toStatus: 'SUSPENDED' as any,
            actorType: 'ADMIN' as any,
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
            toStatus: 'PAST_DUE' as any,
            actorType: 'PROVIDER' as any,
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
        const db = {
            subscription: {
                findMany: vi.fn().mockResolvedValue([{
                    id: SUBSCRIPTION_ID,
                    companyId: COMPANY_ID,
                    version: 3,
                    trialEndsAt: new Date('2026-08-23T00:00:00.000Z'),
                }]),
            },
            selfServiceEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
            $transaction: vi.fn((operation: any) => operation(tx)),
        } as any;

        const result = await reconcileSubscriptionLifecycles(
            new Date('2026-08-23T01:00:00.000Z'),
            db,
        );

        expect(result).toEqual({ expiredTrials: 1, expiredEnrollments: 0, conflicts: 0 });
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
        const db = {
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
            $transaction: vi.fn((operation: any) => operation(tx)),
        } as any;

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
