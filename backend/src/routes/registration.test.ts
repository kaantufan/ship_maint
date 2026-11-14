import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma, mockQueueInvitationIntent, mockVerifyTurnstile, mockCreatePendingEvaluation } = vi.hoisted(() => ({
    mockPrisma: {
        $transaction: vi.fn(),
        selfServiceEnrollment: { count: vi.fn() },
    },
    mockQueueInvitationIntent: vi.fn(),
    mockVerifyTurnstile: vi.fn(),
    mockCreatePendingEvaluation: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../services/tenantAccessInvitationDelivery', () => ({
    queueInvitationIntent: mockQueueInvitationIntent,
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: mockVerifyTurnstile }));
vi.mock('../services/subscriptionLifecycleService', () => ({ createPendingEvaluation: mockCreatePendingEvaluation }));
vi.mock('../utils/emailDeliverability', () => ({
    checkEmailDeliverability: vi.fn().mockResolvedValue({ ok: true }),
}));

import router, { isSelfRegistrationAllowed } from './registration';
import type { RegistrationTransaction } from './registration';

type RouterLayer = {
    route?: {
        path?: string;
        methods: { post?: boolean };
        stack: Array<{ handle: Function }>;
    };
};

function routerStack(): RouterLayer[] {
    return (router as unknown as { stack: RouterLayer[] }).stack;
}

function getHandler(): Function {
    const route = routerStack().find((entry) =>
        entry.route?.path === '/' && entry.route?.methods.post
    )?.route;
    const handler = route?.stack.at(-1)?.handle;
    if (!handler) throw new Error('POST / registration route not found');
    return handler;
}

describe('Registration disabled contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockVerifyTurnstile.mockResolvedValue({ success: true });
    });

    it('is mounted at both legacy and canonical prefixes', () => {
        const routesIndex = readFileSync(path.resolve(__dirname, 'index.ts'), 'utf8');
        expect(routesIndex).toContain("router.use('/register', registrationRoutes);");
        expect(routesIndex).toContain("v1.use('/register', registrationRoutes);");
    });

    it('returns the canonical invite-only error for a direct API request', async () => {
        const req = createMockReq({
            method: 'POST',
            body: {
                companyName: 'Ignored',
                subdomain: 'ignored',
                email: 'ignored@example.com',
                password: 'StrongPassword1',
            },
        });
        const res = createMockRes();

        await getHandler()(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'REGISTRATION_DISABLED',
                message: 'Registration is currently unavailable.',
            },
        });
    });

    it('is fail-closed unless the server selects evaluation mode', () => {
        expect(isSelfRegistrationAllowed('pilot@example.com')).toBe(false);
        process.env.SELF_REGISTRATION_MODE = 'enabled';
        expect(isSelfRegistrationAllowed('pilot@example.com')).toBe(false);
        process.env.SELF_REGISTRATION_MODE = 'evaluation';
        expect(isSelfRegistrationAllowed('pilot@example.com')).toBe(true);
        expect(isSelfRegistrationAllowed('pilot+tag@example.com')).toBe(true);
    });

    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
    });
});

describe('Registration transaction errors', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.SELF_REGISTRATION_MODE = 'evaluation';
        process.env.SELF_REGISTRATION_HMAC_SECRET = 'h'.repeat(32);
        mockVerifyTurnstile.mockResolvedValue({ success: true });
        mockPrisma.selfServiceEnrollment.count.mockResolvedValue(0);
    });

    const validBody = {
        companyName: 'Pilot Company',
        name: 'Pilot Owner',
        subdomain: 'pilot-company',
        email: 'pilot@example.com',
        password: 'StrongPassword1',
        turnstileToken: 'turnstile-token',
        acceptedTerms: true,
        termsVersion: '2026-11-14',
        acceptedPrivacy: true,
        privacyVersion: '2026-11-14',
        marketingConsent: false,
    };

    it('publishes the exact registration and lifecycle transaction delegates', () => {
        expectTypeOf<keyof RegistrationTransaction>().toEqualTypeOf<
            | 'company'
            | 'user'
            | 'notificationOutbox'
            | 'subscription'
            | 'subscriptionEvent'
            | 'selfServiceEnrollment'
        >();
    });

    it('maps a structural P2002 transaction failure to the generic accepted response', async () => {
        mockPrisma.$transaction.mockRejectedValueOnce({ code: 'P2002' });
        const req = createMockReq({
            method: 'POST',
            body: validBody,
        });
        const res = createMockRes();

        await getHandler()(req, res);

        expect(res.statusCode).toBe(202);
        expect(res.body.data.status).toBe('PENDING_EMAIL_VERIFICATION');
    });

    it('keeps a non-object transaction failure on the generic fail-closed path', async () => {
        mockPrisma.$transaction.mockRejectedValueOnce('primitive transaction failure');
        const req = createMockReq({
            method: 'POST',
            body: validBody,
        });
        const res = createMockRes();

        await getHandler()(req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error).toEqual({
            code: 'REGISTRATION_FAILED',
            message: 'Registration could not be completed.',
        });
    });

    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
    });
});
