import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma, mockQueueInvitationIntent } = vi.hoisted(() => ({
    mockPrisma: {
        $transaction: vi.fn(),
    },
    mockQueueInvitationIntent: vi.fn(),
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../services/tenantAccessInvitationDelivery', () => ({
    queueInvitationIntent: mockQueueInvitationIntent,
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
                message: 'Registration is invite-only. Contact your administrator for access.',
            },
        });
    });

    it('is fail-closed unless both the server flag and exact beta allowlist match', () => {
        expect(isSelfRegistrationAllowed('pilot@example.com')).toBe(false);
        process.env.ENABLE_SELF_REGISTRATION = 'true';
        expect(isSelfRegistrationAllowed('pilot@example.com')).toBe(false);
        process.env.SELF_REGISTRATION_BETA_ALLOWLIST = ' other@example.com , Pilot@Example.com ';
        expect(isSelfRegistrationAllowed('pilot@example.com')).toBe(true);
        expect(isSelfRegistrationAllowed('pilot+tag@example.com')).toBe(false);
    });

    afterEach(() => {
        delete process.env.ENABLE_SELF_REGISTRATION;
        delete process.env.SELF_REGISTRATION_BETA_ALLOWLIST;
    });
});

describe('Registration transaction errors', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        process.env.ENABLE_SELF_REGISTRATION = 'true';
        process.env.SELF_REGISTRATION_BETA_ALLOWLIST = 'pilot@example.com';
    });

    it('publishes a transaction contract containing only registration delegates', () => {
        expectTypeOf<keyof RegistrationTransaction>().toEqualTypeOf<
            'company' | 'user' | 'notificationOutbox'
        >();
    });

    it('maps a structural P2002 transaction failure to the conflict response', async () => {
        mockPrisma.$transaction.mockRejectedValueOnce({ code: 'P2002' });
        const req = createMockReq({
            method: 'POST',
            body: {
                companyName: 'Pilot Company',
                name: 'Pilot Owner',
                subdomain: 'pilot-company',
                email: 'pilot@example.com',
                password: 'StrongPassword1',
            },
        });
        const res = createMockRes();

        await getHandler()(req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('REGISTRATION_CONFLICT');
    });

    it('keeps a non-object transaction failure on the generic fail-closed path', async () => {
        mockPrisma.$transaction.mockRejectedValueOnce('primitive transaction failure');
        const req = createMockReq({
            method: 'POST',
            body: {
                companyName: 'Pilot Company',
                name: 'Pilot Owner',
                subdomain: 'pilot-company',
                email: 'pilot@example.com',
                password: 'StrongPassword1',
            },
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
        delete process.env.ENABLE_SELF_REGISTRATION;
        delete process.env.SELF_REGISTRATION_BETA_ALLOWLIST;
    });
});
