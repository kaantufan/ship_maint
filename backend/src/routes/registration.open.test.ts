import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const {
    transactionMock,
    enrollmentCountMock,
    hashMock,
    queueInvitationIntentMock,
    verifyTurnstileMock,
    createPendingEvaluationMock,
    deliverabilityMock,
} = vi.hoisted(() => ({
    transactionMock: vi.fn(),
    enrollmentCountMock: vi.fn(),
    hashMock: vi.fn(),
    queueInvitationIntentMock: vi.fn(),
    verifyTurnstileMock: vi.fn(),
    createPendingEvaluationMock: vi.fn(),
    deliverabilityMock: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: { $transaction: transactionMock, selfServiceEnrollment: { count: enrollmentCountMock } },
}));
vi.mock('bcryptjs', () => ({ default: { hash: hashMock } }));
vi.mock('../services/tenantAccessInvitationDelivery', () => ({
    queueInvitationIntent: queueInvitationIntentMock,
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: verifyTurnstileMock }));
vi.mock('../services/subscriptionLifecycleService', () => ({
    createPendingEvaluation: createPendingEvaluationMock,
}));
vi.mock('../utils/emailDeliverability', () => ({ checkEmailDeliverability: deliverabilityMock }));

import router from './registration';

type RouteLayer = {
    route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: (...args: unknown[]) => unknown }>;
    };
};

function handler(method: 'get' | 'post', path: string) {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => (
        entry.route?.path === path && entry.route.methods[method]
    ));
    if (!layer) throw new Error(`Missing ${method} ${path} registration route`);
    return layer.route!.stack.at(-1)!.handle;
}

const validBody = {
    companyName: 'Open Shipping',
    name: 'Open Owner',
    subdomain: 'open-shipping',
    email: 'owner@example.com',
    password: 'Str0ng!Password',
    turnstileToken: 'turnstile-token',
    acceptedTerms: true,
    termsVersion: '2026-12-17',
    acceptedPrivacy: true,
    privacyVersion: '2026-12-17',
    marketingConsent: false,
};

function freshTx() {
    return {
        company: {
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'company-1' }),
        },
        user: { create: vi.fn().mockResolvedValue({ id: 'user-1' }) },
    };
}

describe('GET /register/config', () => {
    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
    });

    it.each([
        [undefined, { mode: 'disabled', plan: null }],
        ['disabled', { mode: 'disabled', plan: null }],
        ['evaluation', { mode: 'evaluation', plan: 'evaluation' }],
        ['open', { mode: 'open', plan: 'free' }],
    ])('reports mode %s with exactly the public shape', (mode, data) => {
        if (mode) process.env.SELF_REGISTRATION_MODE = mode;
        const res = createMockRes();
        handler('get', '/config')(createMockReq({ method: 'GET' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).toStrictEqual({ success: true, data });
        expect(res.headers['Cache-Control']).toBe('no-store');
    });
});

describe('open-mode registration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.SELF_REGISTRATION_MODE = 'open';
        process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
        delete process.env.SELF_REGISTRATION_MAX_PER_HOUR;
        hashMock.mockResolvedValue('password-hash');
        enrollmentCountMock.mockResolvedValue(0);
        deliverabilityMock.mockResolvedValue({ ok: true });
        verifyTurnstileMock.mockResolvedValue({ success: true });
        queueInvitationIntentMock.mockResolvedValue({
            outboxId: 'outbox-1',
            expiresAt: new Date('2026-08-24T00:00:00.000Z'),
        });
        createPendingEvaluationMock.mockResolvedValue({ id: 'subscription-1' });
    });

    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
        delete process.env.SELF_REGISTRATION_MAX_PER_HOUR;
    });

    it('creates a pending tenant on the free plan with the plan-table limits', async () => {
        const tx = freshTx();
        transactionMock.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
        const res = createMockRes();

        await handler('post', '/')(createMockReq({ body: validBody }), res);

        expect(res.statusCode).toBe(202);
        expect(tx.company.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            plan: 'free', maxUsers: 3, maxFacilities: 1, status: 'pending', isActive: false,
        }) });
        expect(createPendingEvaluationMock).toHaveBeenCalledWith(tx, expect.objectContaining({ planCode: 'free' }));
    });

    it('keeps evaluation mode on the evaluation plan', async () => {
        process.env.SELF_REGISTRATION_MODE = 'evaluation';
        const tx = freshTx();
        transactionMock.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
        const res = createMockRes();

        await handler('post', '/')(createMockReq({ body: validBody }), res);

        expect(res.statusCode).toBe(202);
        expect(tx.company.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            plan: 'evaluation', maxUsers: 25, maxFacilities: 999,
        }) });
        expect(createPendingEvaluationMock).toHaveBeenCalledWith(tx, expect.objectContaining({ planCode: 'evaluation' }));
    });

    it('answers 429 REGISTRATION_TEMPORARILY_LIMITED at the hourly ceiling before creating anything', async () => {
        enrollmentCountMock.mockResolvedValue(30);
        const res = createMockRes();

        await handler('post', '/')(createMockReq({ body: validBody }), res);

        expect(res.statusCode).toBe(429);
        expect(res.body).toStrictEqual({
            success: false,
            error: {
                code: 'REGISTRATION_TEMPORARILY_LIMITED',
                message: 'Registration is temporarily limited. Please try again later.',
            },
        });
        expect(enrollmentCountMock).toHaveBeenCalledWith({
            where: { createdAt: { gte: expect.any(Date) } },
        });
        expect(deliverabilityMock).not.toHaveBeenCalled();
        expect(hashMock).not.toHaveBeenCalled();
        expect(transactionMock).not.toHaveBeenCalled();
    });

    it('honours SELF_REGISTRATION_MAX_PER_HOUR and admits sign-ups below it', async () => {
        process.env.SELF_REGISTRATION_MAX_PER_HOUR = '5';
        enrollmentCountMock.mockResolvedValue(5);
        const limited = createMockRes();
        await handler('post', '/')(createMockReq({ body: validBody }), limited);
        expect(limited.statusCode).toBe(429);

        enrollmentCountMock.mockResolvedValue(4);
        const tx = freshTx();
        transactionMock.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
        const accepted = createMockRes();
        await handler('post', '/')(createMockReq({ body: validBody }), accepted);
        expect(accepted.statusCode).toBe(202);
    });

    it.each(['DOMAIN_NOT_FOUND', 'DISPOSABLE_DOMAIN', 'MAILBOX_NOT_FOUND'])(
        'rejects an undeliverable address (%s) with EMAIL_UNDELIVERABLE before any row is created',
        async (reason) => {
            deliverabilityMock.mockResolvedValue({ ok: false, reason });
            const res = createMockRes();

            await handler('post', '/')(createMockReq({ body: validBody }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('EMAIL_UNDELIVERABLE');
            expect(res.body.details).toStrictEqual({ reason });
            expect(deliverabilityMock).toHaveBeenCalledWith('owner@example.com');
            expect(hashMock).not.toHaveBeenCalled();
            expect(transactionMock).not.toHaveBeenCalled();
        },
    );

    it('maps EVALUATION_ALREADY_CLAIMED (a repeated e-mail) to the generic 202, never a 500', async () => {
        transactionMock.mockRejectedValue(Object.assign(new Error('EVALUATION_ALREADY_CLAIMED'), {
            code: 'EVALUATION_ALREADY_CLAIMED',
        }));
        const res = createMockRes();

        await handler('post', '/')(createMockReq({ body: validBody }), res);

        expect(res.statusCode).toBe(202);
        expect(res.body.data.status).toBe('PENDING_EMAIL_VERIFICATION');
    });

    it('still reports disabled mode as 403 without touching the database', async () => {
        process.env.SELF_REGISTRATION_MODE = 'disabled';
        const res = createMockRes();

        await handler('post', '/')(createMockReq({ body: validBody }), res);

        expect(res.statusCode).toBe(403);
        expect(enrollmentCountMock).not.toHaveBeenCalled();
    });
});
