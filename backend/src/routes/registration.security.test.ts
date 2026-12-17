import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const {
    transactionMock,
    enrollmentCountMock,
    verificationCommandCreateMock,
    hashMock,
    queueInvitationIntentMock,
    verifyTurnstileMock,
    createPendingEvaluationMock,
} = vi.hoisted(() => ({
    transactionMock: vi.fn(),
    enrollmentCountMock: vi.fn(),
    verificationCommandCreateMock: vi.fn(),
    hashMock: vi.fn(),
    queueInvitationIntentMock: vi.fn(),
    verifyTurnstileMock: vi.fn(),
    createPendingEvaluationMock: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: {
        $transaction: transactionMock,
        selfServiceEnrollment: { count: enrollmentCountMock },
        selfServiceVerificationCommand: { create: verificationCommandCreateMock },
    },
}));
vi.mock('../utils/emailDeliverability', () => ({
    checkEmailDeliverability: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('bcryptjs', () => ({ default: { hash: hashMock } }));
vi.mock('../services/tenantAccessInvitationDelivery', () => ({
    queueInvitationIntent: queueInvitationIntentMock,
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: verifyTurnstileMock }));
vi.mock('../services/subscriptionLifecycleService', () => ({
    createPendingEvaluation: createPendingEvaluationMock,
}));

import router, { enforcePublicResendTimingBoundary } from './registration';

type RouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: (...args: unknown[]) => unknown }>;
    };
};

function handler(path = '/') {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => (
        entry.route?.path === path && entry.route.methods.post
    ));
    if (!layer) throw new Error(`Missing POST ${path} registration route`);
    return layer.route!.stack.at(-1)!.handle;
}

const validBody = {
    companyName: 'North Star Shipping',
    name: 'Owner Name',
    subdomain: 'north-star-shipping',
    email: 'owner@example.com',
    password: 'Str0ng!Password',
    turnstileToken: 'turnstile-token',
    acceptedTerms: true,
    termsVersion: '2026-12-17',
    acceptedPrivacy: true,
    privacyVersion: '2026-12-17',
    marketingConsent: false,
};

describe('public self-registration security contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.SELF_REGISTRATION_MODE = 'evaluation';
        process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
        verifyTurnstileMock.mockResolvedValue({ success: true });
        enrollmentCountMock.mockResolvedValue(0);
        hashMock.mockResolvedValue('password-hash');
        queueInvitationIntentMock.mockResolvedValue({
            outboxId: 'outbox-secret',
            expiresAt: new Date('2026-08-24T00:00:00.000Z'),
        });
        createPendingEvaluationMock.mockResolvedValue({ id: 'subscription-secret' });
        verificationCommandCreateMock.mockResolvedValue({ id: 'command-secret' });
    });

    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
    });

    it('rejects a failed or missing Turnstile challenge before persistence', async () => {
        verifyTurnstileMock.mockResolvedValueOnce({ success: false, reason: 'action-mismatch' });
        const res = createMockRes();
        await handler()(createMockReq({ body: validBody, ip: '203.0.113.7' }), res);
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('TURNSTILE_FAILED');
        expect(verifyTurnstileMock).toHaveBeenCalledWith('turnstile-token', '203.0.113.7', 'self-registration');
        expect(transactionMock).not.toHaveBeenCalled();
    });

    it.each(['www', 'api', 'app', 'admin', 'billing', 'support', 'neryth'])(
        'rejects reserved workspace %s before persistence',
        async (subdomain) => {
            const res = createMockRes();
            await handler()(createMockReq({ body: { ...validBody, subdomain } }), res);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_ORGANIZATION_CODE');
            expect(transactionMock).not.toHaveBeenCalled();
        },
    );

    it('rejects stale legal consent, package selection, and unknown body keys before persistence', async () => {
        for (const body of [
            { ...validBody, termsVersion: '2026-01-01' },
            { ...validBody, plan: 'basic' },
            { ...validBody, plan: 'pro' },
            { ...validBody, plan: 'enterprise' },
            { ...validBody, package: 'complete' },
            { ...validBody, package: 'fleet' },
            { ...validBody, unexpectedAdminRole: 'SUPER_ADMIN' },
        ]) {
            const res = createMockRes();
            await handler()(createMockReq({ body }), res);
            expect(res.statusCode).toBe(400);
            expect(transactionMock).not.toHaveBeenCalled();
        }
    });

    it('returns a generic accepted response without tenant, user, workspace, or outbox identifiers', async () => {
        const tx = {
            company: {
                findUnique: vi.fn().mockResolvedValue(null),
                create: vi.fn().mockResolvedValue({ id: 'company-secret', subdomain: validBody.subdomain }),
            },
            user: {
                create: vi.fn().mockResolvedValue({ id: 'user-secret', email: validBody.email }),
            },
        };
        transactionMock.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
        const res = createMockRes();
        await handler()(createMockReq({ body: validBody, ip: '203.0.113.7' }), res);

        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            data: {
                status: 'PENDING_EMAIL_VERIFICATION',
                delivery: {
                    status: 'QUEUED',
                    accepted: false,
                    delivered: false,
                    inboxPlacement: 'UNKNOWN',
                },
            },
            message: 'Registration received. Check your email to verify the account.',
        });
        expect(JSON.stringify(res.body)).not.toMatch(/company-secret|user-secret|outbox-secret|north-star-shipping/);
        expect(tx.company.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ status: 'pending', isActive: false }),
        });
        expect(tx.user.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ status: 'PENDING', isActive: false, emailVerified: false }),
        });
        expect(createPendingEvaluationMock).toHaveBeenCalledWith(tx, expect.objectContaining({
            companyId: 'company-secret',
            ownerUserId: 'user-secret',
            emailHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            termsVersion: '2026-12-17',
            privacyVersion: '2026-12-17',
            marketingConsent: false,
        }));
    });

    it('persists only target-independent HMAC command material and returns no identity result', async () => {
        const res = createMockRes();
        await handler('/resend-verification')(
            createMockReq({
                body: {
                    email: validBody.email,
                    subdomain: validBody.subdomain,
                    turnstileToken: validBody.turnstileToken,
                },
                ip: '203.0.113.7',
            }),
            res,
        );
        expect(verificationCommandCreateMock).toHaveBeenCalledWith({
            data: {
                emailHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                workspaceHash: expect.stringMatching(/^[a-f0-9]{64}$/),
                expiresAt: expect.any(Date),
            },
            select: { id: true },
        });
        const persisted = JSON.stringify(verificationCommandCreateMock.mock.calls[0]?.[0]);
        expect(persisted).not.toContain(validBody.email);
        expect(persisted).not.toContain(validBody.subdomain);
        expect(transactionMock).not.toHaveBeenCalled();
        expect(queueInvitationIntentMock).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            data: { status: 'QUEUED_IF_ELIGIBLE' },
            message: 'If a pending registration is eligible, a verification email will be queued.',
        });
        expect(JSON.stringify(res.body)).not.toMatch(/company-secret|user-secret|invitation-secret|command-secret/);
    });

    it('keeps the public response independent from delayed invitation processing', async () => {
        queueInvitationIntentMock.mockImplementation(() => new Promise(() => undefined));
        const res = createMockRes();

        await handler('/resend-verification')(
            createMockReq({
                body: {
                    email: validBody.email,
                    subdomain: validBody.subdomain,
                    turnstileToken: validBody.turnstileToken,
                },
                ip: '203.0.113.7',
            }),
            res,
        );

        expect(res.statusCode).toBe(202);
        expect(queueInvitationIntentMock).not.toHaveBeenCalled();
    });

    it('applies the same bounded floor to every accepted command write', async () => {
        const sleep = vi.fn().mockResolvedValue(undefined);

        await enforcePublicResendTimingBoundary(1_000, () => 1_040, sleep, 25);
        expect(sleep).toHaveBeenCalledWith(285);

        sleep.mockClear();
        await enforcePublicResendTimingBoundary(1_000, () => 1_400, sleep, 25);
        expect(sleep).not.toHaveBeenCalled();
    });
});
