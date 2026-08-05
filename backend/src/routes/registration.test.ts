import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockReq, createMockRes } from '../__tests__/helpers';

import router from './registration';

function getHandler(): Function {
    const layer = (router as any).stack.find((entry: any) =>
        entry.route?.path === '/' && entry.route?.methods.post
    );
    if (!layer) throw new Error('POST / registration route not found');
    return layer.route.stack.at(-1).handle;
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

    it('contains no dormant self-registration implementation or side-effect imports', () => {
        const source = readFileSync(path.resolve(__dirname, 'registration.ts'), 'utf8');

        expect(source).not.toMatch(/bcrypt|verifyTurnstile|generateLoginSession|\$transaction|\.create\s*\(/);
        expect(source).not.toMatch(/check-subdomain|seedCompanyDefaults|trialEndsAt|setRegistrationAuthCookies/);
        expect(source).not.toMatch(/logger|user-agent|ipAddress/);
        expect((router as any).stack).toHaveLength(1);
    });
});
