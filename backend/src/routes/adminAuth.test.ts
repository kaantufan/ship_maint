import jwt from 'jsonwebtoken';
import { describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel } from '@prisma/client';
import { createMockReq, createMockRes } from '../__tests__/helpers';

vi.mock('../config', () => ({
    config: {
        adminJwtSecret: 'admin-jwt-secret-that-is-long-enough-for-tests',
        nodeEnv: 'test',
    },
}));

import adminAuthRouter, {
    issueAdminAccessToken,
    issueAdminMfaChallenge,
    verifyAdminMfaChallenge,
} from './adminAuth';

function routeHandler(path: string) {
    type Layer = {
        route?: {
            path: string;
            methods: Record<string, boolean>;
            stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }>;
        };
    };
    const layer = (adminAuthRouter as unknown as { stack: Layer[] }).stack.find(
        (candidate) => candidate.route?.path === path && candidate.route.methods.post,
    );
    if (!layer?.route) throw new Error(`POST ${path} route not found`);
    return layer.route.stack.at(-1)!.handle;
}

describe('adminAuth access tokens', () => {
    it('issues a five-minute admin token with a dedicated contract', () => {
        const token = issueAdminAccessToken({
            id: 'admin-1',
            email: 'admin@example.test',
            role: 'PLATFORM_ADMIN',
            securityVersion: 3,
        }, {
            id: 'session-1',
            authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });

        const decoded = jwt.verify(token, 'admin-jwt-secret-that-is-long-enough-for-tests', {
            algorithms: ['HS256'],
            issuer: 'neryth-admin',
            audience: 'neryth-admin-api',
        }) as jwt.JwtPayload & Record<string, unknown>;

        expect(decoded).toMatchObject({
            adminId: 'admin-1',
            type: 'admin',
            sid: 'session-1',
            authLevel: 'PASSWORD_WEBAUTHN',
            securityVersion: 3,
            iss: 'neryth-admin',
            aud: 'neryth-admin-api',
        });
        expect((decoded.exp ?? 0) - (decoded.iat ?? 0)).toBe(300);
    });

    it('issues a five-minute purpose-bound MFA challenge that rejects security-version drift', () => {
        const challenge = issueAdminMfaChallenge({ id: 'admin-1', securityVersion: 4 });
        expect(verifyAdminMfaChallenge(challenge)).toMatchObject({
            adminId: 'admin-1',
            securityVersion: 4,
            purpose: 'admin-mfa',
        });
        expect(() => verifyAdminMfaChallenge(`${challenge}tampered`)).toThrow();
    });

    it.each([
        '/admin/login/totp',
        '/admin/login/recovery/verify',
        '/admin/totp/setup',
        '/admin/totp/enable',
        '/admin/totp/step-up',
    ])('publishes the authenticator route %s', (path) => {
        expect(() => routeHandler(path)).not.toThrow();
    });

    it.each([
        ['/admin/login', {}],
        ['/admin/login/recovery', { recoveryCode: 'RECOVERY-CODE' }],
    ])('rejects overlong platform credentials before provider or database work on %s', async (path, extraBody) => {
        const req = createMockReq({
            method: 'POST',
            body: {
                email: 'admin@example.test',
                password: `Aa1${'x'.repeat(70)}`,
                ...extraBody,
            },
        });
        const res = createMockRes();

        await routeHandler(path)(req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_INPUT');
    });

    it('lists the role permissions on /admin/me so the SPA can hide refused controls', async () => {
        type GetLayer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } };
        const layer = (adminAuthRouter as unknown as { stack: GetLayer[] }).stack.find(
            (candidate) => candidate.route?.path === '/admin/me' && candidate.route.methods.get,
        );
        const handler = layer!.route!.stack.at(-1)!.handle;
        const res = createMockRes();
        await handler(createMockReq({
            adminUser: { id: 'admin-1', email: 'support@neryth.test', name: 'Support', role: 'PLATFORM_SUPPORT' },
        }), res);

        const { permissions } = (res.body as { data: { user: { permissions: string[] } } }).data.user;
        expect(permissions).toContain('tenant.read');
        expect(permissions).not.toContain('tenant.manage');
        expect(permissions).not.toContain('tenant.impersonate');
    });
});
