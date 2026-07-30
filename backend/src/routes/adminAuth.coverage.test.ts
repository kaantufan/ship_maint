import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel } from '@prisma/client';

const mocks = vi.hoisted(() => {
    const config = {
        adminJwtSecret: 'admin-jwt-secret-that-is-long-enough-for-coverage-tests',
        nodeEnv: 'test',
    };
    const adminSession = {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
    };
    const adminUser = { findUnique: vi.fn(), findFirst: vi.fn() };
    const adminWebAuthnCredential = {
        count: vi.fn(),
        findMany: vi.fn(),
        deleteMany: vi.fn(),
    };
    const adminRecoveryCode = {
        findMany: vi.fn(),
        updateMany: vi.fn(),
        deleteMany: vi.fn(),
        createMany: vi.fn(),
    };
    const tx = { adminSession, adminUser, adminWebAuthnCredential, adminRecoveryCode };
    return {
        config,
        tx,
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        bcryptCompare: vi.fn(),
        bcryptHash: vi.fn(),
        verifyTurnstile: vi.fn(),
        checkLimit: vi.fn(),
        clearFailures: vi.fn(),
        recordFailure: vi.fn(),
        createSession: vi.fn(),
        rotateRefresh: vi.fn(),
        createAuthenticationChallenge: vi.fn(),
        createRegistrationOptions: vi.fn(),
        verifyAuthentication: vi.fn(),
        verifyRegistration: vi.fn(),
        auditMutation: vi.fn(),
        auditFailure: vi.fn(),
        auditUnavailable: vi.fn(),
    };
});

vi.mock('../config', () => ({ config: mocks.config }));
vi.mock('../config/database', () => ({
    prisma: {
        $transaction: mocks.transaction,
        adminSession: mocks.tx.adminSession,
        adminUser: mocks.tx.adminUser,
        adminWebAuthnCredential: mocks.tx.adminWebAuthnCredential,
        adminRecoveryCode: mocks.tx.adminRecoveryCode,
    },
}));
vi.mock('bcryptjs', () => ({
    default: { compare: mocks.bcryptCompare, hash: mocks.bcryptHash },
}));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAuditedAdminStepUp: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: mocks.verifyTurnstile }));
vi.mock('../services/adminRateLimitService', () => ({
    checkAdminLoginLimit: mocks.checkLimit,
    clearAdminLoginFailures: mocks.clearFailures,
    recordAdminLoginFailure: mocks.recordFailure,
}));
vi.mock('../services/adminSessionService', () => ({
    createAdminSession: mocks.createSession,
    rotateRefreshToken: mocks.rotateRefresh,
}));
vi.mock('../services/adminPasskeyService', () => ({
    createAdminAuthenticationChallenge: mocks.createAuthenticationChallenge,
    createAdminPasskeyRegistrationOptions: mocks.createRegistrationOptions,
    verifyAdminAuthentication: mocks.verifyAuthentication,
    verifyAdminPasskeyRegistration: mocks.verifyRegistration,
}));
vi.mock('../services/adminMutationAudit', () => {
    class AdminAuditPersistenceError extends Error {}
    return {
        AdminAuditPersistenceError,
        auditAdminMutation: mocks.auditMutation,
        auditAdminMutationFailure: mocks.auditFailure,
        respondAdminAuditUnavailable: mocks.auditUnavailable,
    };
});

import router from './adminAuth';

function routeStack(method: string, path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => (
        entry.route?.path === path && entry.route.methods[method]
    ));
    if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

async function invoke(method: string, path: string, req: any, res: any): Promise<void> {
    const handlers = routeStack(method, path);
    let index = 0;
    const next = async (error?: unknown): Promise<void> => {
        if (error) throw error;
        const current = handlers[index++];
        if (current) await current(req, res, next);
    };
    await next();
    // express-validator and the mocked auth middleware call `next()` without
    // returning its promise. Wait for the downstream async handler to produce
    // the response instead of racing that callback chain.
    for (let attempt = 0; attempt < 20 && res.body === undefined; attempt += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        method: 'POST',
        path: '/admin/test',
        originalUrl: '/api/auth/admin/test',
        params: {},
        query: {},
        body: {},
        cookies: {},
        headers: { 'user-agent': 'coverage-agent' },
        ip: '127.0.0.1',
        socket: { remoteAddress: '10.0.0.8' },
        isAdminDomain: true,
        requestId: 'coverage-request',
        get: vi.fn((name: string) => (
            name.toLowerCase() === 'user-agent' ? 'coverage-agent' : undefined
        )),
        ...overrides,
    } as any;
}

function authenticatedRequest(overrides: Record<string, unknown> = {}) {
    return request({
        adminUser: {
            id: 'admin-1',
            email: 'admin@example.invalid',
            name: 'Admin',
            role: 'SUPER_ADMIN',
            securityVersion: 3,
        },
        adminSessionId: 'session-current',
        adminAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        ...overrides,
    });
}

function response() {
    const res: any = {
        statusCode: 200,
        body: undefined,
        cookiesSet: [] as unknown[],
        cookiesCleared: [] as unknown[],
        status: vi.fn((statusCode: number) => {
            res.statusCode = statusCode;
            return res;
        }),
        json: vi.fn((body: unknown) => {
            res.body = body;
            return res;
        }),
        cookie: vi.fn((...args: unknown[]) => {
            res.cookiesSet.push(args);
            return res;
        }),
        clearCookie: vi.fn((...args: unknown[]) => {
            res.cookiesCleared.push(args);
            return res;
        }),
        send: vi.fn(() => res),
    };
    return res;
}

const admin = {
    id: 'admin-1',
    email: 'admin@example.invalid',
    name: 'Admin',
    role: 'SUPER_ADMIN',
    securityVersion: 3,
    isActive: true,
    passwordHash: 'password-hash',
};

const session = {
    id: 'session-current',
    adminUserId: 'admin-1',
    authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
};

describe('admin auth route branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.config.nodeEnv = 'test';
        delete process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE;
        mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.checkLimit.mockReturnValue({ allowed: true });
        mocks.verifyTurnstile.mockResolvedValue({ success: true });
        mocks.bcryptCompare.mockResolvedValue(true);
        mocks.bcryptHash.mockResolvedValue('code-hash');
        mocks.tx.adminUser.findUnique.mockResolvedValue(admin);
        mocks.tx.adminUser.findFirst.mockResolvedValue(admin);
        mocks.tx.adminWebAuthnCredential.count.mockResolvedValue(1);
        mocks.tx.adminWebAuthnCredential.findMany.mockResolvedValue([]);
        mocks.tx.adminRecoveryCode.findMany.mockResolvedValue([]);
        mocks.tx.adminRecoveryCode.updateMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminSession.findMany.mockResolvedValue([]);
        mocks.tx.adminSession.updateMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminSession.findUnique.mockResolvedValue(session);
        mocks.createSession.mockResolvedValue({ session, refreshToken: 'refresh-token' });
        mocks.rotateRefresh.mockResolvedValue({ rotated: true, session, refreshToken: 'rotated-token' });
        mocks.createAuthenticationChallenge.mockResolvedValue({ loginId: 'login-id', options: { challenge: 'challenge' } });
        mocks.createRegistrationOptions.mockResolvedValue({ loginId: 'registration-id', options: {} });
        mocks.verifyAuthentication.mockResolvedValue({ adminUserId: 'admin-1' });
        mocks.auditFailure.mockResolvedValue(true);
    });

    afterEach(() => {
        delete process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE;
    });

    describe('password and passkey login', () => {
        it('rejects malformed credentials before touching rate limits', async () => {
            const res = response();
            await invoke('post', '/admin/login', request({
                body: { email: 'not-an-email', password: 'short' },
            }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_INPUT');
            expect(mocks.checkLimit).not.toHaveBeenCalled();
        });

        it('fails closed outside the production admin domain', async () => {
            mocks.config.nodeEnv = 'production';
            const res = response();
            await invoke('post', '/admin/login', request({
                isAdminDomain: false,
                body: { email: 'ADMIN@example.invalid', password: 'long-password' },
            }), res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('ADMIN_DOMAIN_REQUIRED');
        });

        it('returns retry information when the email and IP pair is limited', async () => {
            mocks.checkLimit.mockReturnValueOnce({ allowed: false, retryAfterMs: 45_000 });
            const res = response();
            await invoke('post', '/admin/login', request({
                body: { email: 'ADMIN@example.invalid', password: 'long-password' },
            }), res);

            expect(res.statusCode).toBe(429);
            expect(res.body.retryAfterMs).toBe(45_000);
            expect(mocks.checkLimit).toHaveBeenCalledWith('admin@example.invalid', '127.0.0.1');
        });

        it('records bot verification failures', async () => {
            mocks.verifyTurnstile.mockResolvedValueOnce({ success: false });
            const res = response();
            await invoke('post', '/admin/login', request({
                body: { email: 'admin@example.invalid', password: 'long-password' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('TURNSTILE_FAILED');
            expect(mocks.recordFailure).toHaveBeenCalledWith('admin@example.invalid', '127.0.0.1');
        });

        it.each([
            ['missing admin', null, true],
            ['inactive admin', { ...admin, isActive: false }, true],
            ['bad password', admin, false],
        ])('rejects %s without disclosing which credential failed', async (_label, foundAdmin, passwordMatches) => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(foundAdmin);
            mocks.bcryptCompare.mockResolvedValueOnce(passwordMatches);
            const res = response();
            await invoke('post', '/admin/login', request({
                body: { email: 'admin@example.invalid', password: 'long-password' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
            expect(mocks.recordFailure).toHaveBeenCalled();
        });

        it('issues a recovery-restricted bootstrap session when observe mode has no passkey', async () => {
            mocks.tx.adminWebAuthnCredential.count.mockResolvedValueOnce(0);
            const res = response();
            await invoke('post', '/admin/login', request({
                ip: undefined,
                headers: { 'user-agent': ['hostile-array'] },
                body: { email: 'admin@example.invalid', password: 'long-password' },
            }), res);

            expect(res.body.data).toMatchObject({
                recoveryRestricted: true,
                bootstrapPasskeyRequired: true,
                user: { id: 'admin-1', type: 'admin' },
            });
            expect(mocks.createSession).toHaveBeenCalledWith(expect.objectContaining({
                authLevel: AdminAuthLevel.RECOVERY,
                userAgent: null,
                ipAddress: '10.0.0.8',
            }));
            expect(res.cookiesSet).toHaveLength(2);
        });

        it('requires a passkey challenge in required mode', async () => {
            process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE = 'required';
            mocks.tx.adminWebAuthnCredential.count.mockResolvedValueOnce(0);
            const res = response();
            await invoke('post', '/admin/login', request({
                body: { email: 'admin@example.invalid', password: 'long-password' },
            }), res);

            expect(res.body.data).toMatchObject({ loginId: 'login-id', requiresPasskey: true });
            expect(mocks.createSession).not.toHaveBeenCalled();
            expect(mocks.clearFailures).toHaveBeenCalled();
        });

        it.each([
            [new Error('ADMIN_PASSKEY_NOT_ENROLLED'), 409, 'ADMIN_PASSKEY_NOT_ENROLLED'],
            ['non-error rejection', 500, 'ADMIN_LOGIN_FAILED'],
        ])('maps challenge failure %# without leaking internals', async (failure, status, code) => {
            mocks.createAuthenticationChallenge.mockRejectedValueOnce(failure);
            const res = response();
            await invoke('post', '/admin/login', request({
                body: { email: 'admin@example.invalid', password: 'long-password' },
            }), res);

            expect(res.statusCode).toBe(status);
            expect(res.body.error.code).toBe(code);
        });

        it('rejects missing passkey material', async () => {
            const res = response();
            await invoke('post', '/admin/login/passkey/verify', request({
                body: { loginId: '02610fa1-018a-411e-9fac-555c21cebad1' },
            }), res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_INPUT');
        });

        it.each([
            ['missing', null],
            ['inactive', { ...admin, isActive: false }],
        ])('rejects %s admin after valid passkey verification', async (_label, foundAdmin) => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(foundAdmin);
            const res = response();
            await invoke('post', '/admin/login/passkey/verify', request({
                body: {
                    loginId: '02610fa1-018a-411e-9fac-555c21cebad1',
                    response: { id: 'credential' },
                },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('ADMIN_INACTIVE');
        });

        it('creates a passkey-backed session and handles verifier errors generically', async () => {
            const success = response();
            await invoke('post', '/admin/login/passkey/verify', request({
                body: {
                    loginId: '02610fa1-018a-411e-9fac-555c21cebad1',
                    response: { id: 'credential' },
                },
            }), success);
            expect(success.body.data.user.type).toBe('admin');
            expect(mocks.createSession).toHaveBeenCalledWith(expect.objectContaining({
                authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
            }));

            mocks.verifyAuthentication.mockRejectedValueOnce('opaque verifier failure');
            const failed = response();
            await invoke('post', '/admin/login/passkey/verify', request({
                body: {
                    loginId: '02610fa1-018a-411e-9fac-555c21cebad1',
                    response: { id: 'credential' },
                },
            }), failed);
            expect(failed.statusCode).toBe(401);
            expect(failed.body.error.code).toBe('ADMIN_WEBAUTHN_FAILED');
        });
    });

    describe('recovery login and refresh', () => {
        const recoveryBody = {
            email: 'admin@example.invalid',
            password: 'long-password',
            recoveryCode: 'RECOVERY1',
        };

        it('rejects invalid recovery input and rate-limited attempts', async () => {
            const invalid = response();
            await invoke('post', '/admin/login/recovery', request({ body: {} }), invalid);
            expect(invalid.statusCode).toBe(400);

            mocks.checkLimit.mockReturnValueOnce({ allowed: false, retryAfterMs: 1000 });
            const limited = response();
            await invoke('post', '/admin/login/recovery', request({ body: recoveryBody }), limited);
            expect(limited.statusCode).toBe(429);
            expect(limited.body.retryAfterMs).toBe(1000);
        });

        it('rejects failed bot verification and invalid credentials', async () => {
            mocks.verifyTurnstile.mockResolvedValueOnce({ success: false });
            const bot = response();
            await invoke('post', '/admin/login/recovery', request({ body: recoveryBody }), bot);
            expect(bot.body.error.code).toBe('TURNSTILE_FAILED');

            mocks.tx.adminUser.findUnique.mockResolvedValueOnce({ ...admin, isActive: false, recoveryCodes: [] });
            const credentials = response();
            await invoke('post', '/admin/login/recovery', request({ body: recoveryBody }), credentials);
            expect(credentials.body.error.code).toBe('INVALID_CREDENTIALS');
        });

        it('rejects an unmatched or concurrently consumed recovery code', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValue({
                ...admin,
                recoveryCodes: [{ id: 'code-1', codeHash: 'hash-1' }],
            });
            mocks.bcryptCompare
                .mockResolvedValueOnce(true)
                .mockResolvedValueOnce(false);
            const unmatched = response();
            await invoke('post', '/admin/login/recovery', request({ body: recoveryBody }), unmatched);
            expect(unmatched.body.error.code).toBe('RECOVERY_CODE_INVALID');

            mocks.bcryptCompare.mockResolvedValue(true);
            mocks.tx.adminRecoveryCode.updateMany.mockResolvedValueOnce({ count: 0 });
            const reused = response();
            await invoke('post', '/admin/login/recovery', request({ body: recoveryBody }), reused);
            expect(reused.body.error.code).toBe('RECOVERY_CODE_REUSED');
        });

        it('consumes one recovery code, creates a restricted session, and maps internal failure', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValue({
                ...admin,
                recoveryCodes: [{ id: 'code-1', codeHash: 'hash-1' }],
            });
            const success = response();
            await invoke('post', '/admin/login/recovery', request({
                ip: '',
                socket: { remoteAddress: '' },
                body: recoveryBody,
            }), success);
            expect(success.body.data.recoveryRestricted).toBe(true);
            expect(mocks.createSession).toHaveBeenCalledWith(expect.objectContaining({
                ipAddress: 'unknown',
                authLevel: AdminAuthLevel.RECOVERY,
            }));

            mocks.tx.adminUser.findUnique.mockRejectedValueOnce(new Error('database secret'));
            const failed = response();
            await invoke('post', '/admin/login/recovery', request({ body: recoveryBody }), failed);
            expect(failed.statusCode).toBe(401);
            expect(failed.body.error.code).toBe('RECOVERY_LOGIN_FAILED');
        });

        it('requires both refresh cookies', async () => {
            const res = response();
            await invoke('post', '/admin/session/refresh', request({
                cookies: { admin_session_id: 'session-current' },
            }), res);
            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('ADMIN_SESSION_REQUIRED');
        });

        it('clears all cookies for rejected rotations and inactive admins', async () => {
            mocks.rotateRefresh.mockResolvedValueOnce({ rotated: false, reason: 'token_reused' });
            const rejected = response();
            await invoke('post', '/admin/session/refresh', request({
                cookies: { admin_session_id: 'session-current', admin_refresh_token: 'old-token' },
            }), rejected);
            expect(rejected.body.error.code).toBe('TOKEN_REUSED');
            expect(rejected.cookiesCleared).toHaveLength(3);

            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(null);
            const inactive = response();
            await invoke('post', '/admin/session/refresh', request({
                cookies: { admin_session_id: 'session-current', admin_refresh_token: 'old-token' },
            }), inactive);
            expect(inactive.body.error.code).toBe('ADMIN_INACTIVE');
            expect(inactive.cookiesCleared).toHaveLength(3);
        });

        it('rotates an active session and fails closed on thrown errors', async () => {
            const success = response();
            await invoke('post', '/admin/session/refresh', request({
                cookies: { admin_session_id: 'session-current', admin_refresh_token: 'old-token' },
            }), success);
            expect(success.body.success).toBe(true);
            expect(success.cookiesSet).toHaveLength(2);

            mocks.rotateRefresh.mockRejectedValueOnce('opaque rotation failure');
            const failed = response();
            await invoke('post', '/admin/session/refresh', request({
                cookies: { admin_session_id: 'session-current', admin_refresh_token: 'old-token' },
            }), failed);
            expect(failed.body.error.code).toBe('ADMIN_REFRESH_FAILED');
            expect(failed.cookiesCleared).toHaveLength(3);
        });
    });

    describe('authenticated security reads and options', () => {
        it('returns step-up options only for passkey-backed sessions', async () => {
            for (const req of [
                request(),
                authenticatedRequest({ adminSessionId: undefined }),
                authenticatedRequest({ adminAuthLevel: AdminAuthLevel.RECOVERY }),
            ]) {
                const denied = response();
                await invoke('post', '/admin/session/step-up/options', req, denied);
                expect(denied.statusCode).toBe(403);
            }

            const success = response();
            await invoke('post', '/admin/session/step-up/options', authenticatedRequest(), success);
            expect(success.body.data.loginId).toBe('login-id');

            mocks.createAuthenticationChallenge.mockRejectedValueOnce('opaque challenge failure');
            const failed = response();
            await invoke('post', '/admin/session/step-up/options', authenticatedRequest(), failed);
            expect(failed.body.error.code).toBe('ADMIN_STEP_UP_OPTIONS_FAILED');
        });

        it('reports the current authenticated identity even when optional session fields are absent', async () => {
            const res = response();
            await invoke('get', '/admin/me', request(), res);
            expect(res.body.data).toEqual({
                user: undefined,
                authLevel: undefined,
                sessionId: undefined,
            });
        });

        it('denies anonymous passkey inventory and maps present and missing recovery state', async () => {
            const denied = response();
            await invoke('get', '/admin/passkeys', request(), denied);
            expect(denied.statusCode).toBe(401);

            mocks.tx.adminWebAuthnCredential.findMany.mockResolvedValueOnce([{
                credentialId: Buffer.from('credential-id'),
                name: 'Laptop',
                deviceType: 'singleDevice',
                backedUp: false,
                transports: ['internal'],
                createdAt: new Date('2026-01-01T00:00:00Z'),
                lastUsedAt: null,
            }]);
            mocks.tx.adminRecoveryCode.findMany.mockResolvedValueOnce([
                { usedAt: null, createdAt: new Date('2026-02-01T00:00:00Z') },
                { usedAt: new Date('2026-02-02T00:00:00Z'), createdAt: new Date('2026-01-01T00:00:00Z') },
            ]);
            process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE = 'required';
            const populated = response();
            await invoke('get', '/admin/passkeys', authenticatedRequest(), populated);
            expect(populated.body.data).toMatchObject({
                recovery: { hasCodes: true, remainingCodes: 1, totalCodes: 2, status: 'ready' },
                enforcementMode: 'required',
            });
            expect(populated.body.data.passkeys[0].credentialId).toBe(Buffer.from('credential-id').toString('base64url'));

            mocks.tx.adminWebAuthnCredential.findMany.mockResolvedValueOnce([]);
            mocks.tx.adminRecoveryCode.findMany.mockResolvedValueOnce([]);
            delete process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE;
            const empty = response();
            await invoke('get', '/admin/passkeys', authenticatedRequest(), empty);
            expect(empty.body.data).toMatchObject({
                recovery: {
                    hasCodes: false,
                    remainingCodes: 0,
                    totalCodes: 0,
                    lastRegeneratedAt: null,
                    status: 'missing',
                },
                enforcementMode: 'observe',
            });
        });

        it('denies incomplete session identity and marks only the current session', async () => {
            for (const req of [
                request(),
                authenticatedRequest({ adminSessionId: undefined }),
            ]) {
                const denied = response();
                await invoke('get', '/admin/sessions', req, denied);
                expect(denied.statusCode).toBe(401);
            }

            mocks.tx.adminSession.findMany.mockResolvedValueOnce([
                { id: 'session-current', authLevel: 'PASSWORD_WEBAUTHN' },
                { id: 'session-other', authLevel: 'PASSWORD_WEBAUTHN' },
            ]);
            const success = response();
            await invoke('get', '/admin/sessions', authenticatedRequest(), success);
            expect(success.body.data.sessions.map((item: any) => item.current)).toEqual([true, false]);
        });

        it('denies incomplete passkey enrollment identity and maps option service errors', async () => {
            for (const req of [
                request(),
                authenticatedRequest({ adminSessionId: undefined }),
            ]) {
                const denied = response();
                await invoke('post', '/admin/passkeys/options', req, denied);
                expect(denied.statusCode).toBe(401);
            }

            const success = response();
            await invoke('post', '/admin/passkeys/options', authenticatedRequest(), success);
            expect(success.body.data.loginId).toBe('registration-id');

            mocks.createRegistrationOptions.mockRejectedValueOnce(new Error('device failed'));
            const failed = response();
            await invoke('post', '/admin/passkeys/options', authenticatedRequest(), failed);
            expect(failed.statusCode).toBe(400);
            expect(failed.body.error.code).toBe('ADMIN_PASSKEY_OPTIONS_FAILED');
        });

        it('denies anonymous mutation entry points before persistence', async () => {
            const cases: Array<[string, string, any]> = [
                ['post', '/admin/session/logout-all', request()],
                ['delete', '/admin/sessions/:sessionId', request({ params: { sessionId: 'target' } })],
                ['delete', '/admin/passkeys/:credentialId', request({ params: { credentialId: 'target' } })],
                ['post', '/admin/recovery-codes/regenerate', request()],
            ];
            for (const [method, path, req] of cases) {
                const res = response();
                await invoke(method, path, req, res);
                expect(res.statusCode).toBe(401);
                expect(res.body.error.code).toBe('ADMIN_AUTH_REQUIRED');
            }
        });

        it('makes unauthenticated logout idempotent and clears all admin cookies', async () => {
            const res = response();
            await invoke('post', '/admin/session/logout', request(), res);
            expect(res.body.data.loggedOut).toBe(true);
            expect(res.cookiesCleared).toHaveLength(3);
        });
    });
});
