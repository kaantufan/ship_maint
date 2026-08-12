import { describe, expect, it, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockReq, createMockRes } from '../__tests__/helpers';

import router, { isSelfRegistrationAllowed } from './registration';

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
