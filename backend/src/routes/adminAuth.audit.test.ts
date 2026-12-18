import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel, Prisma } from '@prisma/client';

const mocks = vi.hoisted(() => {
    const tx = {
        adminSession: {
            findFirst: vi.fn(),
            findUnique: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
        },
        adminUser: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        adminTrustedDevice: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
        adminWebAuthnCredential: { deleteMany: vi.fn(), count: vi.fn().mockResolvedValue(0) },
        adminRecoveryCode: {
            findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(),
        },
    };
    return {
        tx,
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        audit: vi.fn(),
        verifyAuthentication: vi.fn(),
        verifyRegistration: vi.fn(),
        verifyTurnstile: vi.fn(),
        createAdminSession: vi.fn(),
        rotateRefreshToken: vi.fn(),
        checkLoginLimit: vi.fn(),
        recordLoginFailure: vi.fn(),
        clearLoginFailures: vi.fn(),
        checkMfaAttempt: vi.fn(),
        reserveMfaAttempt: vi.fn(),
        reserveSessionAttempt: vi.fn(),
        releaseSessionAttempt: vi.fn(),
        recordMfaFailure: vi.fn(),
        consumeMfaChallenge: vi.fn(),
        clearMfaFailures: vi.fn(),
        createRecoveryCodes: vi.fn(),
        createTotpEnrollment: vi.fn(),
        findRecoveryCode: vi.fn(),
        verifyTotp: vi.fn(),
    };
});

vi.mock('../config', () => ({
    config: {
        adminJwtSecret: 'admin-jwt-secret-that-is-long-enough-for-tests',
        nodeEnv: 'test',
    },
}));
vi.mock('../config/database', () => ({
    prisma: {
        $transaction: mocks.transaction,
        adminSession: mocks.tx.adminSession,
        adminUser: mocks.tx.adminUser,
        adminWebAuthnCredential: mocks.tx.adminWebAuthnCredential,
        adminRecoveryCode: mocks.tx.adminRecoveryCode,
        adminTrustedDevice: mocks.tx.adminTrustedDevice,
    },
}));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdminStepUp: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/adminPasskeyService', async () => {
    const actual = await vi.importActual<typeof import('../services/adminPasskeyService')>('../services/adminPasskeyService');
    return {
        AdminPasskeyAuthenticationError: actual.AdminPasskeyAuthenticationError,
        createAdminAuthenticationChallenge: vi.fn(),
        createAdminPasskeyRegistrationOptions: vi.fn(),
        verifyAdminAuthentication: mocks.verifyAuthentication,
        verifyAdminPasskeyRegistration: mocks.verifyRegistration,
    };
});
vi.mock('../services/adminSessionService', () => ({
    createAdminSession: mocks.createAdminSession, rotateRefreshToken: mocks.rotateRefreshToken,
}));
vi.mock('../services/adminRateLimitService', async () => {
    const actual = await vi.importActual<typeof import('../services/adminRateLimitService')>('../services/adminRateLimitService');
    return {
        AdminAuthAttemptStoreUnavailableError: actual.AdminAuthAttemptStoreUnavailableError,
        checkAdminLoginLimit: mocks.checkLoginLimit,
        clearAdminLoginFailures: mocks.clearLoginFailures, recordAdminLoginFailure: mocks.recordLoginFailure,
        checkAdminMfaAttempt: mocks.checkMfaAttempt,
        reserveAdminMfaAttempt: mocks.reserveMfaAttempt,
        recordAdminMfaFailure: mocks.recordMfaFailure,
        consumeAdminMfaChallenge: mocks.consumeMfaChallenge,
        clearAdminMfaFailures: mocks.clearMfaFailures,
        reserveAdminMfaSessionAttempt: mocks.reserveSessionAttempt,
        releaseAdminMfaSessionAttempt: mocks.releaseSessionAttempt,
    };
});
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: mocks.verifyTurnstile }));
vi.mock('../services/adminTotpService', async () => {
    const actual = await vi.importActual<typeof import('../services/adminTotpService')>('../services/adminTotpService');
    return {
        ...actual,
        createAdminRecoveryCodes: mocks.createRecoveryCodes,
        createAdminTotpEnrollment: mocks.createTotpEnrollment,
        findMatchingAdminRecoveryCode: mocks.findRecoveryCode,
        verifyAdminTotp: mocks.verifyTotp,
    };
});

vi.mock('qrcode', () => ({
    default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,fixture') },
}));

import router, { issueAdminMfaChallenge } from './adminAuth';
import { requireAuditedAdminStepUp } from '../middleware/adminAuthorization';
import { __adminTrustedDeviceInternals } from '../services/adminTrustedDeviceService';
import { AdminAuthAttemptStoreUnavailableError } from '../services/adminRateLimitService';

function stack(method: string, path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

function handler(method: string, path: string): any {
    return stack(method, path).at(-1)!;
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        method: 'POST', path: '/admin/security-action', originalUrl: '/api/v1/auth/admin/security-action',
        params: {}, query: {}, body: {}, headers: {}, ip: '127.0.0.1', requestId: 'request-1',
        get: vi.fn((name: string) => name.toLowerCase() === 'user-agent' ? 'audit-test-agent' : undefined),
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN' },
        adminSessionId: 'session-current', adminAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        adminStepUpAt: new Date(),
        ...overrides,
    } as any;
}

function response() {
    const res: any = {
        statusCode: 200, body: undefined,
        status: vi.fn((statusCode: number) => { res.statusCode = statusCode; return res; }),
        json: vi.fn((body: unknown) => { res.body = body; return res; }),
        cookie: vi.fn(() => res), clearCookie: vi.fn(() => res), send: vi.fn(() => res),
    };
    return res;
}

describe('admin auth security mutation audit', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.tx.adminSession.findFirst.mockResolvedValue({ id: 'session-target', revokedAt: null });
        mocks.tx.adminSession.findUnique.mockResolvedValue({
            id: 'session-current', adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        mocks.tx.adminSession.update.mockResolvedValue({
            id: 'session-current', adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        mocks.tx.adminSession.updateMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminUser.findFirst.mockResolvedValue({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 1, isActive: true, totpEnabled: true, totpSecret: 'encrypted-secret', totpLastUsedStep: 100,
        });
        mocks.tx.adminUser.findUnique.mockResolvedValue({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 1, isActive: true,
        });
        mocks.tx.adminUser.updateMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminUser.update.mockResolvedValue({ id: 'admin-1' });
        mocks.tx.adminTrustedDevice.create.mockImplementation(async ({ data }: Prisma.AdminTrustedDeviceCreateArgs) => ({
            id: 'trusted-device-1',
            revokedAt: null,
            revokeReason: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
        }));
        mocks.tx.adminTrustedDevice.findMany.mockResolvedValue([]);
        mocks.tx.adminTrustedDevice.updateMany.mockResolvedValue({ count: 0 });
        mocks.tx.adminWebAuthnCredential.deleteMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminRecoveryCode.findMany.mockResolvedValue([]);
        mocks.tx.adminRecoveryCode.updateMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminRecoveryCode.deleteMany.mockResolvedValue({ count: 3 });
        mocks.tx.adminRecoveryCode.createMany.mockResolvedValue({ count: 10 });
        mocks.createRecoveryCodes.mockResolvedValue({
            codes: Array.from({ length: 16 }, (_, index) => `CODE-${String(index).padStart(2, '0')}`),
            rows: Array.from({ length: 16 }, (_, index) => ({ adminUserId: 'admin-1', codeHash: `hash-${index}` })),
        });
        mocks.createTotpEnrollment.mockReturnValue({
            secret: 'A'.repeat(32),
            encryptedSecret: 'enc:v1:fixture',
            otpauthUrl: 'otpauth://totp/Neryth%20Admin:admin%40example.invalid?secret=FIXTURE&issuer=Neryth%20Admin',
        });
        mocks.findRecoveryCode.mockResolvedValue({ id: 'recovery-1', codeHash: 'hash-1' });
        mocks.verifyTotp.mockReturnValue({ valid: true, timeStep: 101 });
        mocks.verifyAuthentication.mockResolvedValue({
            adminUserId: 'admin-1', credentialId: 'credential-row', newCounter: 1,
        });
        mocks.verifyRegistration.mockResolvedValue({ id: 'credential-row', adminUserId: 'admin-1' });
        mocks.verifyTurnstile.mockResolvedValue({ success: true });
        mocks.rotateRefreshToken.mockReset();
        mocks.checkLoginLimit.mockReset();
        mocks.checkLoginLimit.mockReturnValue({ allowed: true });
        mocks.recordLoginFailure.mockResolvedValue(undefined);
        mocks.clearLoginFailures.mockResolvedValue(undefined);
        mocks.checkMfaAttempt.mockResolvedValue({ allowed: true, retryAfterMs: 0 });
        mocks.reserveMfaAttempt.mockResolvedValue({ allowed: true, retryAfterMs: 0 });
        mocks.recordMfaFailure.mockResolvedValue(undefined);
        mocks.consumeMfaChallenge.mockResolvedValue(true);
        mocks.clearMfaFailures.mockResolvedValue(undefined);
        mocks.reserveSessionAttempt.mockResolvedValue({ allowed: true, retryAfterMs: 0 });
        mocks.releaseSessionAttempt.mockResolvedValue(undefined);
    });

    it('completes platform admin login with email and password without a passkey challenge', async () => {
        const password = 'StrongPassword123!';
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1',
            email: 'admin@example.invalid',
            name: 'Admin',
            role: 'SUPER_ADMIN',
            securityVersion: 1,
            isActive: true,
            passwordHash: await bcrypt.hash(password, 4),
        });
        mocks.createAdminSession.mockResolvedValueOnce({
            session: { id: 'password-session', authLevel: 'PASSWORD' },
            refreshToken: 'refresh-token',
        });
        const res = response();

        await handler('post', '/admin/login')(request({
            body: { email: 'admin@example.invalid', password, turnstileToken: 'turnstile-token' },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.createAdminSession).toHaveBeenCalledWith(expect.objectContaining({
            adminUserId: 'admin-1',
            authLevel: 'PASSWORD',
            stepUpAt: expect.any(Date),
        }));
        expect(res.body).toEqual({
            success: true,
            data: expect.objectContaining({
                accessToken: expect.any(String),
                authLevel: 'PASSWORD',
                user: expect.objectContaining({ email: 'admin@example.invalid' }),
            }),
        });
        expect(mocks.verifyAuthentication).not.toHaveBeenCalled();
    });

    it('issues a restricted recovery session only after password verification and one-time code consumption', async () => {
        const password = 'StrongPassword123!';
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 1, isActive: true, passwordHash: await bcrypt.hash(password, 4),
            recoveryCodes: [{ id: 'recovery-1', codeHash: 'hash-1' }],
        });
        mocks.createAdminSession.mockResolvedValueOnce({
            session: { id: 'recovery-session', authLevel: AdminAuthLevel.RECOVERY }, refreshToken: 'rotating-token',
        });
        const res = response();
        await handler('post', '/admin/login/recovery')(request({ body: {
            email: 'Admin@Example.Invalid', password, recoveryCode: 'CODE-ONE-TIME', turnstileToken: 'fixture-token',
        } }), res);
        expect(res.statusCode).toBe(200);
        expect(mocks.tx.adminRecoveryCode.updateMany).toHaveBeenCalledWith({
            where: { id: 'recovery-1', usedAt: null }, data: { usedAt: expect.any(Date) },
        });
        expect(mocks.createAdminSession).toHaveBeenCalledWith(expect.objectContaining({
            adminUserId: 'admin-1', authLevel: AdminAuthLevel.RECOVERY,
        }));
        expect(res.body.data).toMatchObject({ recoveryRestricted: true, accessToken: expect.any(String) });
        expect(res.body.data.user).not.toHaveProperty('passwordHash');
        expect(mocks.clearLoginFailures).toHaveBeenCalledWith('admin@example.invalid', '127.0.0.1');
        expect(mocks.tx.adminRecoveryCode.updateMany.mock.invocationCallOrder[0])
            .toBeLessThan(mocks.createAdminSession.mock.invocationCallOrder[0]);
    });

    it.each(['invalid-code', 'concurrent-replay'])('rejects recovery %s without issuing cookies or a session', async (scenario) => {
        const password = 'StrongPassword123!';
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1', isActive: true, passwordHash: await bcrypt.hash(password, 4), recoveryCodes: [],
        });
        if (scenario === 'invalid-code') mocks.findRecoveryCode.mockResolvedValueOnce(null);
        else mocks.tx.adminRecoveryCode.updateMany.mockResolvedValueOnce({ count: 0 });
        const res = response();
        await handler('post', '/admin/login/recovery')(request({ body: {
            email: 'admin@example.invalid', password, recoveryCode: 'CODE-ONE-TIME',
        } }), res);
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe(scenario === 'invalid-code' ? 'RECOVERY_CODE_INVALID' : 'RECOVERY_CODE_REUSED');
        expect(mocks.createAdminSession).not.toHaveBeenCalled();
        expect(res.cookie).not.toHaveBeenCalled();
        expect(mocks.recordLoginFailure).toHaveBeenCalledWith('admin@example.invalid', '127.0.0.1');
    });

    it.each(['invalid-password', 'rate-limited', 'bot-rejected', 'inactive-admin', 'persistence-failed']) (
        'fails closed on recovery %s before session issuance', async (scenario) => {
            if (scenario === 'rate-limited') mocks.checkLoginLimit.mockReturnValueOnce({ allowed: false, retryAfterMs: 5000 });
            if (scenario === 'bot-rejected') mocks.verifyTurnstile.mockResolvedValueOnce({ success: false });
            if (scenario === 'inactive-admin') mocks.tx.adminUser.findUnique.mockResolvedValueOnce(null);
            if (scenario === 'persistence-failed') mocks.tx.adminUser.findUnique.mockRejectedValueOnce(new Error('database unavailable'));
            const res = response();
            const req = request({ body: {
                email: 'admin@example.invalid', password: scenario === 'invalid-password' ? '' : 'StrongPassword123!', recoveryCode: 'CODE-ONE-TIME',
            } });
            if (scenario === 'invalid-password') {
                for (const validator of stack('post', '/admin/login/recovery').slice(0, -1)) await validator.run(req);
            }
            await handler('post', '/admin/login/recovery')(req, res);
            const codes = {
                'invalid-password': 'INVALID_INPUT', 'rate-limited': 'ADMIN_LOGIN_RATE_LIMITED',
                'bot-rejected': 'TURNSTILE_FAILED', 'inactive-admin': 'INVALID_CREDENTIALS',
                'persistence-failed': 'RECOVERY_LOGIN_FAILED',
            };
            expect(res.body.error.code).toBe(codes[scenario as keyof typeof codes]);
            expect(res.statusCode).toBe(scenario === 'invalid-password' ? 400 : scenario === 'rate-limited' ? 429 : 401);
            expect(mocks.createAdminSession).not.toHaveBeenCalled();
            expect(res.cookie).not.toHaveBeenCalled();
            if (scenario === 'rate-limited') {
                expect(res.body.retryAfterMs).toBe(5000);
                expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
            }
        },
    );

    it('binds passkey login to its verified administrator and issues only public identity', async () => {
        mocks.createAdminSession.mockResolvedValueOnce({
            session: { id: 'passkey-session', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN }, refreshToken: 'rotating-token',
        });
        const res = response();
        await handler('post', '/admin/login/passkey/verify')(request({ body: { loginId: 'challenge-id', response: { id: 'credential' } } }), res);
        expect(res.statusCode).toBe(200);
        expect(mocks.tx.adminUser.findUnique).toHaveBeenCalledWith({ where: { id: 'admin-1' } });
        expect(mocks.createAdminSession).toHaveBeenCalledWith(expect.objectContaining({
            adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN, stepUpAt: expect.any(Date),
        }));
        expect(res.body.data.user).toEqual({ id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN', type: 'admin' });
    });

    it.each(['missing-response', 'inactive-admin', 'invalid-assertion'])('rejects passkey %s without session issuance', async (scenario) => {
        if (scenario === 'inactive-admin') mocks.tx.adminUser.findUnique.mockResolvedValueOnce({ isActive: false });
        if (scenario === 'invalid-assertion') mocks.verifyAuthentication.mockRejectedValueOnce(new Error('bad assertion'));
        const res = response();
        await handler('post', '/admin/login/passkey/verify')(request({ body: {
            loginId: 'challenge-id', ...(scenario === 'missing-response' ? {} : { response: { id: 'credential' } }),
        } }), res);
        expect(res.statusCode).toBe(scenario === 'missing-response' ? 400 : 401);
        expect(res.body.error.code).toBe(scenario === 'missing-response' ? 'INVALID_INPUT' : scenario === 'inactive-admin' ? 'ADMIN_INACTIVE' : 'ADMIN_WEBAUTHN_FAILED');
        expect(mocks.createAdminSession).not.toHaveBeenCalled();
        expect(res.cookie).not.toHaveBeenCalled();
    });

    it('rotates refresh credentials bound to the administrator session', async () => {
        mocks.rotateRefreshToken.mockResolvedValueOnce({
            rotated: true, session: { id: 'session-current', adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD }, refreshToken: 'new-refresh-token',
        });
        const res = response();
        await handler('post', '/admin/session/refresh')(request({ headers: { 'user-agent': 'audit-test-agent' }, cookies: {
            admin_session_id: 'session-current', admin_refresh_token: 'old-refresh-token',
        } }), res);
        expect(res.statusCode).toBe(200);
        expect(mocks.rotateRefreshToken).toHaveBeenCalledWith('session-current', 'old-refresh-token', {
            userAgent: 'audit-test-agent', ipAddress: '127.0.0.1',
        });
        expect(res.cookie).toHaveBeenCalledWith('admin_refresh_token', 'new-refresh-token', expect.objectContaining({ httpOnly: true, sameSite: 'strict', path: '/api' }));
        expect(res.body.data.accessToken).toEqual(expect.any(String));
    });

    it.each(['missing-cookie', 'reused-token', 'inactive-admin', 'storage-failed'])('rejects refresh %s without replacement credentials', async (scenario) => {
        mocks.rotateRefreshToken.mockResolvedValueOnce(scenario === 'reused-token' ? { rotated: false, reason: 'refresh_token_reused' } : {
            rotated: true, session: { id: 'session-current', adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD }, refreshToken: 'new-refresh-token',
        });
        if (scenario === 'inactive-admin') mocks.tx.adminUser.findUnique.mockResolvedValueOnce(null);
        if (scenario === 'storage-failed') {
            mocks.rotateRefreshToken.mockReset();
            mocks.rotateRefreshToken.mockRejectedValueOnce(new Error('storage unavailable'));
        }
        const res = response();
        await handler('post', '/admin/session/refresh')(request({ cookies: scenario === 'missing-cookie' ? {} : {
            admin_session_id: 'session-current', admin_refresh_token: 'old-refresh-token',
        } }), res);
        expect(res.statusCode).toBe(401);
        const codes = { 'missing-cookie': 'ADMIN_SESSION_REQUIRED', 'reused-token': 'REFRESH_TOKEN_REUSED', 'inactive-admin': 'ADMIN_INACTIVE', 'storage-failed': 'ADMIN_REFRESH_FAILED' };
        expect(res.body.error.code).toBe(codes[scenario as keyof typeof codes]);
        expect(res.cookie).not.toHaveBeenCalled();
        if (scenario === 'missing-cookie') expect(mocks.rotateRefreshToken).not.toHaveBeenCalled();
        else expect(res.clearCookie).toHaveBeenCalledTimes(3);
    });

    it('exchanges a purpose-bound challenge for a replay-protected TOTP session and seven-day browser token', async () => {
        const admin = {
            id: 'admin-1',
            email: 'admin@example.invalid',
            name: 'Admin',
            role: 'SUPER_ADMIN',
            securityVersion: 4,
            isActive: true,
            passwordHash: 'bcrypt-hash',
            totpEnabled: true,
            totpSecret: 'encrypted-secret',
            totpLastUsedStep: 100,
        };
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
        mocks.createAdminSession.mockResolvedValueOnce({
            session: { id: 'totp-session', authLevel: AdminAuthLevel.PASSWORD_TOTP },
            refreshToken: 'refresh-token',
        });
        const res = response();

        await handler('post', '/admin/login/totp')(request({
            body: {
                challengeToken: issueAdminMfaChallenge(admin),
                totpCode: '123456',
                rememberDevice: true,
            },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.verifyTotp).toHaveBeenCalledWith({
            token: '123456',
            encryptedSecret: 'encrypted-secret',
            afterTimeStep: 100,
        });
        expect(mocks.tx.adminUser.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: 'admin-1', totpLastUsedStep: 100, securityVersion: 4 }),
            data: expect.objectContaining({ totpLastUsedStep: 101 }),
        }));
        expect(mocks.createAdminSession).toHaveBeenCalledWith(expect.objectContaining({
            adminUserId: 'admin-1',
            authLevel: AdminAuthLevel.PASSWORD_TOTP,
            stepUpAt: expect.any(Date),
        }), mocks.tx);
        expect(mocks.tx.adminTrustedDevice.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                adminUserId: 'admin-1',
                securityVersionAtIssue: 4,
                expiresAt: expect.any(Date),
            }),
        });
        expect(res.cookie).toHaveBeenCalledWith('admin_trusted_device', expect.any(String), expect.objectContaining({
            httpOnly: true,
            maxAge: expect.any(Number),
        }));
        const trustedCookie = res.cookie.mock.calls.find((call: unknown[]) => call[0] === 'admin_trusted_device');
        expect(trustedCookie?.[2].maxAge).toBeGreaterThan(7 * 24 * 60 * 60_000 - 1_000);
        expect(trustedCookie?.[2].maxAge).toBeLessThanOrEqual(7 * 24 * 60 * 60_000);
        expect(res.body.data).toMatchObject({ authLevel: AdminAuthLevel.PASSWORD_TOTP, trustedDevice: true });
    });

    it('AUTHN-11: a trusted-device sign-in skips the code but leaves step-up-gated actions locked', async () => {
        const password = 'StrongPassword123!';
        const trustedToken = 'T'.repeat(43);
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 4, isActive: true, totpEnabled: true, totpSecret: 'encrypted-secret',
            passwordHash: await bcrypt.hash(password, 4),
        });
        mocks.tx.adminTrustedDevice.findUnique.mockResolvedValueOnce({
            id: 'trusted-device-1', adminUserId: 'admin-1',
            tokenHash: __adminTrustedDeviceInternals.hashToken(trustedToken),
            securityVersionAtIssue: 4, userAgent: null, userAgentHash: null,
            lastUsedAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
            revokedAt: null, revokeReason: null, createdAt: new Date(), updatedAt: new Date(),
        });
        mocks.tx.adminTrustedDevice.updateMany.mockResolvedValueOnce({ count: 1 });
        mocks.createAdminSession.mockResolvedValueOnce({
            session: { id: 'trusted-session', authLevel: AdminAuthLevel.PASSWORD_TOTP, stepUpAt: null },
            refreshToken: 'refresh-token',
        });
        const res = response();

        await handler('post', '/admin/login')(request({
            body: { email: 'admin@example.invalid', password, turnstileToken: 'turnstile-token' },
            cookies: { admin_trusted_device: trustedToken },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ authLevel: AdminAuthLevel.PASSWORD_TOTP, trustedDevice: true });
        expect(mocks.verifyTotp).not.toHaveBeenCalled();
        const sessionInput = mocks.createAdminSession.mock.calls[0][0];
        expect(sessionInput).toMatchObject({ adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_TOTP });
        expect(sessionInput.stepUpAt).toBeUndefined();

        // Such a session reaches the step-up gate with no step-up time and is refused.
        const gateRes = response();
        const next = vi.fn();
        await requireAuditedAdminStepUp('IMPERSONATE')(request({
            adminSessionId: 'trusted-session',
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            adminStepUpAt: null,
        }), gateRes, next);
        expect(next).not.toHaveBeenCalled();
        expect(gateRes.statusCode).toBe(403);
        expect(gateRes.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    });

    it('reports authenticator enrollment, recovery inventory, and trusted devices without secret material', async () => {
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1', totpEnabled: true, totpSecret: 'encrypted-secret', totpPendingSecret: null,
        });
        mocks.tx.adminRecoveryCode.findMany.mockResolvedValueOnce([
            { usedAt: null, createdAt: new Date('2026-08-25T00:00:00.000Z') },
            { usedAt: new Date('2026-08-25T01:00:00.000Z'), createdAt: new Date('2026-08-24T00:00:00.000Z') },
        ]);
        mocks.tx.adminTrustedDevice.findMany.mockResolvedValueOnce([{ id: 'device-1' }]);
        const res = response();

        await handler('get', '/admin/security')(request(), res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({
            authenticator: { enabled: true, setupPending: false, periodSeconds: 30, digits: 6 },
            recovery: { hasCodes: true, remainingCodes: 1, totalCodes: 2, requiredCodes: 16 },
            trustedDevices: [{ id: 'device-1' }],
            enrollmentRequired: true,
        });
        expect(JSON.stringify(res.body)).not.toContain('encrypted-secret');
    });

    it('rejects the security inventory without an authenticated administrator', async () => {
        const res = response();
        await handler('get', '/admin/security')(request({ adminUser: undefined }), res);
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_AUTH_REQUIRED');
        expect(mocks.tx.adminRecoveryCode.findMany).not.toHaveBeenCalled();
    });

    it('starts authenticator enrollment and persists only the encrypted pending secret', async () => {
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1', email: 'admin@example.invalid', isActive: true, totpEnabled: false,
        });
        const res = response();

        await handler('post', '/admin/totp/setup')(request(), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.tx.adminUser.update).toHaveBeenCalledWith({
            where: { id: 'admin-1' },
            data: { totpPendingSecret: 'enc:v1:fixture' },
        });
        expect(res.body.data).toMatchObject({
            secret: 'A'.repeat(32),
            qrDataUrl: 'data:image/png;base64,fixture',
            periodSeconds: 30,
            digits: 6,
        });
    });

    it('enables TOTP atomically, rotates recovery codes, and upgrades only the current session', async () => {
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            isActive: true, securityVersion: 1, totpEnabled: false,
            totpPendingSecret: 'enc:v1:pending', totpLastUsedStep: null,
        });
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            isActive: true, securityVersion: 2,
        });
        mocks.tx.adminSession.findUnique.mockResolvedValueOnce({
            id: 'session-current', adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_TOTP,
        });
        const res = response();

        await handler('post', '/admin/totp/enable')(request({ body: { totpCode: '123456' } }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.tx.adminUser.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ totpEnabled: true, totpPendingSecret: null, securityVersion: { increment: 1 } }),
        }));
        expect(mocks.tx.adminRecoveryCode.createMany).toHaveBeenCalled();
        expect(mocks.tx.adminTrustedDevice.updateMany).toHaveBeenCalled();
        expect(res.body.data.recoveryCodes).toHaveLength(16);
        expect(res.clearCookie).toHaveBeenCalledWith('admin_trusted_device', expect.any(Object));
    });

    it('performs an atomic TOTP step-up with replay and session checks', async () => {
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            isActive: true, securityVersion: 1, totpEnabled: true,
            totpSecret: 'enc:v1:secret', totpLastUsedStep: 100,
        });
        mocks.tx.adminSession.findUnique.mockResolvedValueOnce({
            id: 'session-current', adminUserId: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_TOTP,
        });
        const res = response();

        await handler('post', '/admin/totp/step-up')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '123456' },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.tx.adminUser.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { totpLastUsedStep: 101 },
        }));
        expect(res.body.data).toMatchObject({ accessToken: expect.any(String), stepUpAt: expect.any(Date) });
    });

    it('rejects a wrong step-up code without marking the session and counts it against the MFA budget', async () => {
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce({
            id: 'admin-1', isActive: true, securityVersion: 1, totpEnabled: true,
            totpSecret: 'enc:v1:secret', totpLastUsedStep: 100,
        });
        mocks.verifyTotp.mockReturnValueOnce({ valid: false });
        const res = response();

        await handler('post', '/admin/totp/step-up')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '000000' },
        }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_TOTP_INVALID');
        expect(res.body.data).toBeUndefined();
        expect(mocks.tx.adminSession.updateMany).not.toHaveBeenCalled();
        // Reserved against this session's budget and the 24-hour cap before the check, never the sign-in budget; a wrong code keeps both.
        expect(mocks.reserveSessionAttempt).toHaveBeenCalledWith('admin-1', 'session-current');
        expect(mocks.reserveMfaAttempt).not.toHaveBeenCalled();
        expect(mocks.checkMfaAttempt).not.toHaveBeenCalled();
        expect(mocks.clearMfaFailures).not.toHaveBeenCalled();
        expect(mocks.releaseSessionAttempt).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_TOTP_STEP_UP',
            result: { outcome: 'failure', code: 'ADMIN_TOTP_INVALID' },
        }), undefined);
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('000000');
    });

    it('after a successful step-up frees only the in-session budget and its cap slot', async () => {
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce({
            id: 'admin-1', isActive: true, securityVersion: 1, totpEnabled: true,
            totpSecret: 'enc:v1:secret', totpLastUsedStep: 100,
        });
        mocks.tx.adminSession.findUnique.mockResolvedValueOnce({ id: 'session-current', adminUserId: 'admin-1' });
        const res = response();

        await handler('post', '/admin/totp/step-up')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '123456' },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.releaseSessionAttempt).toHaveBeenCalledWith('admin-1', 'session-current');
        expect(mocks.clearMfaFailures).not.toHaveBeenCalled();
    });

    it.each([
        ['/admin/totp/step-up', 'ADMIN_SESSION_TOTP_STEP_UP'],
        ['/admin/recovery-codes/regenerate', 'ADMIN_RECOVERY_CODES_REGENERATE'],
        ['/admin/totp/enable', 'ADMIN_TOTP_ENABLED'],
    ])('Y-4: %s ends a session that spent its budget, audits it and checks no code', async (path, action) => {
        mocks.reserveSessionAttempt.mockResolvedValueOnce({ allowed: false, reason: 'SESSION_EXHAUSTED', retryAfterMs: 0 });
        const res = response();

        await handler('post', path)(request({ adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP, body: { totpCode: '123456' } }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_MFA_SESSION_ENDED');
        expect(mocks.verifyTotp).not.toHaveBeenCalled();
        expect(mocks.tx.adminSession.updateMany).toHaveBeenCalledWith({
            where: { id: 'session-current', adminUserId: 'admin-1', revokedAt: null },
            data: { revokedAt: expect.any(Date), revokeReason: 'mfa_attempts_exhausted' },
        });
        expect(res.clearCookie).toHaveBeenCalledTimes(3);
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action, result: { outcome: 'failure', code: 'ADMIN_MFA_SESSION_ENDED' },
        }), undefined);
    });

    it('Y-7: any failure after the reservation keeps its 24-hour cap slot', async () => {
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce(null);
        const res = response();

        await handler('post', '/admin/totp/enable')(request({ adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP, body: { totpCode: '123456' } }), res);

        expect(res.body.error.code).toBe('ADMIN_TOTP_SETUP_REQUIRED');
        expect(mocks.reserveSessionAttempt).toHaveBeenCalledWith('admin-1', 'session-current');
        expect(mocks.releaseSessionAttempt).not.toHaveBeenCalled();
    });

    it('refuses step-up once the 24-hour cap is reached, before checking the code, without ending the session', async () => {
        mocks.reserveSessionAttempt.mockResolvedValueOnce({ allowed: false, reason: 'ADMIN_LOCKED', retryAfterMs: 60_000 });
        const res = response();

        await handler('post', '/admin/totp/step-up')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '123456' },
        }), res);

        expect(res.statusCode).toBe(429);
        expect(res.body.error.code).toBe('ADMIN_MFA_RATE_LIMITED');
        expect(mocks.verifyTotp).not.toHaveBeenCalled();
        expect(mocks.tx.adminSession.updateMany).not.toHaveBeenCalled();
        expect(res.clearCookie).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_TOTP_STEP_UP',
            result: { outcome: 'failure', code: 'ADMIN_MFA_RATE_LIMITED' },
        }), undefined);
    });

    it.each([
        ['/admin/recovery-codes/regenerate', 'ADMIN_RECOVERY_CODES_REGENERATE'],
        ['/admin/totp/enable', 'ADMIN_TOTP_ENABLED'],
    ])('%s draws on the same in-session budget: refused when spent, before any code check', async (path, action) => {
        mocks.reserveSessionAttempt.mockResolvedValueOnce({ allowed: false, reason: 'ADMIN_LOCKED', retryAfterMs: 60_000 });
        const res = response();

        await handler('post', path)(request({ adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP, body: { totpCode: '123456' } }), res);

        expect(res.statusCode).toBe(429);
        expect(res.body.error.code).toBe('ADMIN_MFA_RATE_LIMITED');
        expect(mocks.reserveSessionAttempt).toHaveBeenCalledWith('admin-1', 'session-current');
        expect(mocks.verifyTotp).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action, result: { outcome: 'failure', code: 'ADMIN_MFA_RATE_LIMITED' },
        }), undefined);
    });

    it('audits a wrong code on recovery-code regeneration and issues no codes', async () => {
        mocks.verifyTotp.mockReturnValueOnce({ valid: false });
        const res = response();

        await handler('post', '/admin/recovery-codes/regenerate')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '000000' },
        }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_TOTP_INVALID');
        expect(res.body.data).toBeUndefined();
        expect(mocks.tx.adminRecoveryCode.createMany).not.toHaveBeenCalled();
        expect(mocks.clearMfaFailures).not.toHaveBeenCalled();
        expect(mocks.releaseSessionAttempt).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_RECOVERY_CODES_REGENERATE',
            result: { outcome: 'failure', code: 'ADMIN_TOTP_INVALID' },
        }), undefined);
    });

    it('fails closed on regeneration when the MFA attempt store is unavailable', async () => {
        mocks.reserveSessionAttempt.mockRejectedValueOnce(new AdminAuthAttemptStoreUnavailableError());
        const res = response();

        await handler('post', '/admin/recovery-codes/regenerate')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '123456' },
        }), res);

        expect(res.statusCode).toBe(503);
        expect(mocks.verifyTotp).not.toHaveBeenCalled();
    });

    it('fails closed on step-up when the MFA attempt store is unavailable', async () => {
        mocks.reserveSessionAttempt.mockRejectedValueOnce(new AdminAuthAttemptStoreUnavailableError());
        const res = response();

        await handler('post', '/admin/totp/step-up')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '123456' },
        }), res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('ADMIN_AUTH_UNAVAILABLE');
        expect(mocks.verifyTotp).not.toHaveBeenCalled();
    });

    it('consumes a recovery code once before creating a restricted recovery session', async () => {
        const admin = {
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 4, isActive: true, totpEnabled: true,
            recoveryCodes: [{ id: 'recovery-1', codeHash: 'hash-1' }],
        };
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
        mocks.createAdminSession.mockResolvedValueOnce({
            session: { id: 'recovery-session', authLevel: AdminAuthLevel.RECOVERY },
            refreshToken: 'refresh-token',
        });
        const res = response();

        await handler('post', '/admin/login/recovery/verify')(request({
            body: {
                challengeToken: issueAdminMfaChallenge(admin),
                recoveryCode: 'AAAA-BBBB-CCCC-DDDD',
            },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.tx.adminRecoveryCode.updateMany).toHaveBeenCalledWith({
            where: { id: 'recovery-1', adminUserId: 'admin-1', usedAt: null },
            data: { usedAt: expect.any(Date) },
        });
        expect(res.body.data).toMatchObject({ authLevel: AdminAuthLevel.RECOVERY, recoveryRestricted: true });
    });

    it('rejects a concurrent replay before issuing a session or trusted-device token', async () => {
        const admin = {
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 4, isActive: true, totpEnabled: true,
            totpSecret: 'encrypted-secret', totpLastUsedStep: 100,
        };
        mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
        mocks.tx.adminUser.updateMany.mockResolvedValueOnce({ count: 0 });
        const res = response();

        await handler('post', '/admin/login/totp')(request({
            body: { challengeToken: issueAdminMfaChallenge(admin), totpCode: '123456', rememberDevice: true },
        }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_TOTP_REPLAYED');
        expect(mocks.createAdminSession).not.toHaveBeenCalled();
        expect(mocks.tx.adminTrustedDevice.create).not.toHaveBeenCalled();
        expect(res.cookie).not.toHaveBeenCalledWith('admin_trusted_device', expect.anything(), expect.anything());
    });

    it('writes session logout, logout-all, and targeted revoke success in the mutation transaction', async () => {
        await handler('post', '/admin/session/logout')(request(), response());
        await handler('post', '/admin/session/logout-all')(request(), response());
        await handler('delete', '/admin/sessions/:sessionId')(
            request({ method: 'DELETE', params: { sessionId: 'session-target' } }), response(),
        );

        expect(mocks.audit.mock.calls.map((call) => call[0].action)).toEqual([
            'ADMIN_SESSION_LOGOUT',
            'ADMIN_SESSION_LOGOUT_ALL',
            'ADMIN_SESSION_REVOKE',
        ]);
        expect(mocks.audit.mock.calls.every((call) => call[1] === mocks.tx)).toBe(true);
        expect(mocks.tx.adminSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'session-target', adminUserId: 'admin-1', revokedAt: null },
        }));
    });

    it('enlists passkey enrollment, session upgrade, and success audit in one transaction', async () => {
        const rawResponse = { id: 'secret-passkey-response' };
        const res = response();
        await handler('post', '/admin/passkeys/verify')(request({
            body: { loginId: 'login-secret', response: rawResponse, name: 'Laptop key' },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.verifyRegistration).toHaveBeenCalledWith(
            'login-secret', 'session-current', rawResponse, 'Laptop key', mocks.tx,
        );
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_PASSKEY_ENROLL',
            after: { passkeyEnrolled: true, sessionAuthLevel: 'PASSWORD_WEBAUTHN' },
            result: { outcome: 'success' },
        }), mocks.tx);
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('login-secret');
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('secret-passkey-response');
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('Laptop key');
    });

    it('enlists authenticated session step-up and its success audit in one transaction', async () => {
        const rawResponse = { id: 'secret-step-up-response' };
        const res = response();
        await handler('post', '/admin/session/step-up/verify')(request({
            body: { loginId: 'step-up-login-secret', response: rawResponse },
        }), res);

        expect(res.statusCode).toBe(200);
        expect(mocks.verifyAuthentication).toHaveBeenCalledWith(
            'step-up-login-secret', rawResponse, mocks.tx,
        );
        expect(mocks.tx.adminSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'session-current', adminUserId: 'admin-1', revokedAt: null },
        }));
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_STEP_UP',
            after: { stepUpFresh: true, sessionAuthLevel: 'PASSWORD_WEBAUTHN' },
            result: { outcome: 'success' },
        }), mocks.tx);
        const auditJson = JSON.stringify(mocks.audit.mock.calls);
        expect(auditJson).not.toContain('step-up-login-secret');
        expect(auditJson).not.toContain('secret-step-up-response');
    });

    it('rolls the session step-up response back to audit-unavailable when success audit persistence fails', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        const res = response();
        await handler('post', '/admin/session/step-up/verify')(request({
            body: { loginId: 'step-up-login-secret', response: { id: 'secret-step-up-response' } },
        }), res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(mocks.tx.adminSession.updateMany).toHaveBeenCalledOnce();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_STEP_UP',
            result: { outcome: 'success' },
        }), mocks.tx);
    });

    it('durably audits an authenticated step-up credential mismatch', async () => {
        mocks.verifyAuthentication.mockResolvedValueOnce({
            adminUserId: 'different-admin', credentialId: 'credential-row', newCounter: 1,
        });
        const res = response();
        await handler('post', '/admin/session/step-up/verify')(request({
            body: { loginId: 'step-up-login-secret', response: { id: 'secret-step-up-response' } },
        }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_INVALID');
        expect(mocks.transaction).toHaveBeenCalledOnce();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_STEP_UP',
            result: { outcome: 'failure', code: 'ADMIN_STEP_UP_INVALID' },
        }), undefined);
        const auditJson = JSON.stringify(mocks.audit.mock.calls);
        expect(auditJson).not.toContain('step-up-login-secret');
        expect(auditJson).not.toContain('secret-step-up-response');
    });

    it('audits passkey deletion and recovery-code regeneration without credential or code material', async () => {
        const credentialId = Buffer.from('private-credential').toString('base64url');
        await handler('delete', '/admin/passkeys/:credentialId')(
            request({ method: 'DELETE', params: { credentialId } }), response(),
        );
        const recoveryRes = response();
        await handler('post', '/admin/recovery-codes/regenerate')(request({
            adminAuthLevel: AdminAuthLevel.PASSWORD_TOTP,
            body: { totpCode: '123456' },
        }), recoveryRes);

        expect(recoveryRes.body.data.codes).toHaveLength(16);
        expect(mocks.audit.mock.calls.map((call) => call[0].action)).toEqual([
            'ADMIN_PASSKEY_DELETE',
            'ADMIN_RECOVERY_CODES_REGENERATE',
        ]);
        expect(mocks.audit.mock.calls.every((call) => call[1] === mocks.tx)).toBe(true);
        const auditJson = JSON.stringify(mocks.audit.mock.calls);
        expect(auditJson).not.toContain(credentialId);
        for (const code of recoveryRes.body.data.codes) expect(auditJson).not.toContain(code);
    });

    it('returns audit-unavailable and exposes no success when the transactional audit write fails', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        const res = response();
        await handler('delete', '/admin/passkeys/:credentialId')(
            request({ method: 'DELETE', params: { credentialId: Buffer.from('credential').toString('base64url') } }), res,
        );

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(mocks.tx.adminWebAuthnCredential.deleteMany).toHaveBeenCalledOnce();
        expect(mocks.audit).toHaveBeenCalledWith(expect.any(Object), mocks.tx);
    });

    it('durably audits authenticated domain failures with redacted targets', async () => {
        mocks.tx.adminSession.findFirst.mockResolvedValueOnce(null);
        const res = response();
        await handler('delete', '/admin/sessions/:sessionId')(
            request({ method: 'DELETE', params: { sessionId: 'missing-session' } }), res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('ADMIN_SESSION_NOT_FOUND');
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_REVOKE',
            result: { outcome: 'failure', code: 'ADMIN_SESSION_NOT_FOUND' },
        }), undefined);
    });

    it('durably audits stale step-up denial before any mutation transaction', async () => {
        const handlers = stack('delete', '/admin/sessions/:sessionId');
        const auditedStepUp = handlers.at(-2)!;
        const res = response();
        const next = vi.fn();
        await auditedStepUp(request({
            method: 'DELETE', params: { sessionId: 'session-target' },
            adminStepUpAt: new Date(Date.now() - 11 * 60_000),
        }), res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_REVOKE',
            result: { outcome: 'denied', code: 'ADMIN_STEP_UP_REQUIRED' },
        }));
    });

    it('redacts passkey identifiers from audited step-up denial context', async () => {
        const credentialId = Buffer.from('denied-private-credential').toString('base64url');
        const handlers = stack('delete', '/admin/passkeys/:credentialId');
        const auditedStepUp = handlers.at(-2)!;
        const res = response();
        await auditedStepUp(request({
            method: 'DELETE',
            path: `/admin/passkeys/${credentialId}`,
            originalUrl: `/api/v1/auth/admin/passkeys/${credentialId}`,
            params: { credentialId },
            adminStepUpAt: new Date(Date.now() - 11 * 60_000),
        }), res, vi.fn());

        expect(res.statusCode).toBe(403);
        const auditJson = JSON.stringify(mocks.audit.mock.calls);
        expect(auditJson).not.toContain(credentialId);
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            request: expect.objectContaining({ path: '/admin/passkeys/:credentialId', params: {} }),
        }));
    });

    it('audits an inactive step-up session without leaking challenge material', async () => {
        mocks.tx.adminSession.updateMany.mockResolvedValueOnce({ count: 0 });
        const loginId = 'step-up-login-secret';
        const responseSecret = 'step-up-response-secret';
        const res = response();

        await handler('post', '/admin/session/step-up/verify')(request({
            body: { loginId, response: { id: responseSecret } },
        }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_SESSION_REQUIRED');
        expect(mocks.tx.adminUser.findFirst).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_STEP_UP',
            result: { outcome: 'failure', code: 'ADMIN_SESSION_REQUIRED' },
        }), undefined);
        const auditJson = JSON.stringify(mocks.audit.mock.calls);
        expect(auditJson).not.toContain(loginId);
        expect(auditJson).not.toContain(responseSecret);
    });

    it('fails closed when an authenticated step-up denial cannot be audited', async () => {
        mocks.verifyAuthentication.mockResolvedValueOnce({
            adminUserId: 'different-admin', credentialId: 'credential-row', newCounter: 1,
        });
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        const res = response();

        await handler('post', '/admin/session/step-up/verify')(request({
            body: { loginId: 'step-up-login-secret', response: { id: 'step-up-response-secret' } },
        }), res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
    });

    it('clears local cookies without a database mutation when no authenticated session exists', async () => {
        const res = response();

        await handler('post', '/admin/session/logout')(
            request({ adminUser: undefined, adminSessionId: undefined }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(res.body.data.loggedOut).toBe(true);
        expect(res.clearCookie).toHaveBeenCalledTimes(3);
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.audit).not.toHaveBeenCalled();
    });

    it('rolls logout back and withholds cookie success when its audit write fails', async () => {
        let committed = false;
        mocks.transaction.mockImplementationOnce(async (callback: (client: typeof mocks.tx) => unknown) => {
            const result = await callback(mocks.tx);
            committed = true;
            return result;
        });
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        const res = response();

        await handler('post', '/admin/session/logout')(request(), res);

        expect(mocks.tx.adminSession.updateMany).toHaveBeenCalledOnce();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_LOGOUT',
            result: expect.objectContaining({ outcome: 'success' }),
        }), mocks.tx);
        expect(committed).toBe(false);
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('durably audits logout mutation failure outside the failed transaction', async () => {
        mocks.tx.adminSession.updateMany.mockRejectedValueOnce(new Error('database unavailable'));
        const res = response();

        await handler('post', '/admin/session/logout')(request(), res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_SESSION_LOGOUT_FAILED');
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_LOGOUT',
            request: expect.objectContaining({ path: '/admin/session/logout', params: {}, query: {} }),
            result: { outcome: 'failure', code: 'ADMIN_SESSION_LOGOUT_FAILED' },
        }), undefined);
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('denies logout-all before a mutation transaction when authentication context is missing', async () => {
        const res = response();

        await handler('post', '/admin/session/logout-all')(request({ adminUser: undefined }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_AUTH_REQUIRED');
        expect(mocks.transaction).not.toHaveBeenCalled();
    });

    it('returns audit-unavailable without exposing logout-all success when audit persistence fails', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        const res = response();

        await handler('post', '/admin/session/logout-all')(request(), res);

        expect(mocks.tx.adminSession.updateMany).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('audits a targeted session revocation race without reporting success', async () => {
        mocks.tx.adminSession.updateMany.mockResolvedValueOnce({ count: 0 });
        const res = response();

        await handler('delete', '/admin/sessions/:sessionId')(
            request({ method: 'DELETE', params: { sessionId: 'session-target' } }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('ADMIN_SESSION_NOT_FOUND');
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_SESSION_REVOKE',
            result: { outcome: 'failure', code: 'ADMIN_SESSION_NOT_FOUND' },
        }), undefined);
    });

    it('rolls passkey enrollment back when the authenticated session disappears', async () => {
        mocks.tx.adminSession.updateMany.mockResolvedValueOnce({ count: 0 });
        const loginId = 'enrollment-login-secret';
        const responseSecret = 'enrollment-response-secret';
        const passkeyName = 'Private bridge laptop';
        const res = response();

        await handler('post', '/admin/passkeys/verify')(request({
            body: { loginId, response: { id: responseSecret }, name: passkeyName },
        }), res);

        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_SESSION_REQUIRED');
        expect(mocks.verifyRegistration).toHaveBeenCalledWith(
            loginId, 'session-current', { id: responseSecret }, passkeyName, mocks.tx,
        );
        expect(mocks.tx.adminSession.findUnique).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_PASSKEY_ENROLL',
            result: { outcome: 'failure', code: 'ADMIN_SESSION_REQUIRED' },
        }), undefined);
        const auditJson = JSON.stringify(mocks.audit.mock.calls);
        expect(auditJson).not.toContain(loginId);
        expect(auditJson).not.toContain(responseSecret);
        expect(auditJson).not.toContain(passkeyName);
    });

    it('audits a missing passkey deletion without recording its credential identifier', async () => {
        const credentialId = Buffer.from('private-missing-credential').toString('base64url');
        mocks.tx.adminWebAuthnCredential.deleteMany.mockResolvedValueOnce({ count: 0 });
        const res = response();

        await handler('delete', '/admin/passkeys/:credentialId')(
            request({ method: 'DELETE', params: { credentialId } }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('ADMIN_PASSKEY_NOT_FOUND');
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_PASSKEY_DELETE',
            request: expect.objectContaining({ path: '/admin/passkeys/:credentialId', params: {}, query: {} }),
            result: { outcome: 'failure', code: 'ADMIN_PASSKEY_NOT_FOUND' },
        }), undefined);
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(credentialId);
    });

    it('does not audit validation-only challenge option generation', async () => {
        await handler('post', '/admin/passkeys/options')(request(), response());
        await handler('post', '/admin/session/step-up/options')(request(), response());
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.audit).not.toHaveBeenCalled();
    });

    it('revokes only the active device owned by the stepped-up administrator and commits its redacted audit before clearing trust', async () => {
        const deviceId = 'private-selected-browser';
        const req = request({
            method: 'DELETE', params: { deviceId }, path: `/admin/trusted-devices/${deviceId}`,
            originalUrl: `/api/v1/auth/admin/trusted-devices/${deviceId}`,
        });
        mocks.tx.adminTrustedDevice.updateMany.mockResolvedValueOnce({ count: 1 });
        let committed = false;
        mocks.transaction.mockImplementationOnce(async (callback: (client: typeof mocks.tx) => unknown) => {
            const result = await callback(mocks.tx);
            committed = true;
            return result;
        });
        const res = response();
        const next = vi.fn();
        await stack('delete', '/admin/trusted-devices/:deviceId').at(-2)!(req, res, next);
        expect(next).toHaveBeenCalledOnce();
        await handler('delete', '/admin/trusted-devices/:deviceId')(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, data: { revoked: true } });
        expect(committed).toBe(true);
        expect(mocks.tx.adminTrustedDevice.updateMany).toHaveBeenCalledWith({
            where: { id: deviceId, adminUserId: 'admin-1', revokedAt: null },
            data: { revokedAt: expect.any(Date), revokeReason: 'user_revocation' },
        });
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_TRUSTED_DEVICE_REVOKE',
            request: expect.objectContaining({ path: '/admin/trusted-devices/:deviceId', params: {}, query: {} }),
            before: { active: true }, after: { active: false }, result: { outcome: 'success' },
        }), mocks.tx);
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(deviceId);
        expect(res.clearCookie).toHaveBeenCalledOnce();
        expect(res.clearCookie).toHaveBeenCalledWith('admin_trusted_device', expect.objectContaining({
            httpOnly: true, sameSite: 'strict', path: '/api',
        }));
        expect(mocks.audit.mock.invocationCallOrder[0]).toBeLessThan(res.clearCookie.mock.invocationCallOrder[0]);
    });

    it.each(['missing-device', 'foreign-owner', 'already-revoked']) (
        'withholds trusted-device revocation success for %s', async (scenario) => {
            const deviceId = 'private-target-browser';
            const devices = scenario === 'missing-device' ? [] : [{
                id: deviceId, adminUserId: scenario === 'foreign-owner' ? 'other-admin' : 'admin-1',
                revokedAt: scenario === 'already-revoked' ? new Date('2026-08-23T00:00:00.000Z') : null,
            }];
            mocks.tx.adminTrustedDevice.updateMany.mockImplementationOnce(async ({ where }) => ({
                count: devices.filter(device => device.id === where.id
                    && device.adminUserId === where.adminUserId && device.revokedAt === where.revokedAt).length,
            }));
            const res = response();
            await handler('delete', '/admin/trusted-devices/:deviceId')(
                request({ method: 'DELETE', params: { deviceId } }), res,
            );
            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('ADMIN_TRUSTED_DEVICE_NOT_FOUND');
            expect(res.body).not.toHaveProperty('data');
            expect(res.clearCookie).not.toHaveBeenCalled();
            expect(res.cookie).not.toHaveBeenCalled();
            expect(mocks.audit).not.toHaveBeenCalledWith(expect.objectContaining({ result: { outcome: 'success' } }), expect.anything());
        },
    );

    it('does not commit or clear browser trust when transactional revocation auditing fails', async () => {
        mocks.tx.adminTrustedDevice.updateMany.mockResolvedValueOnce({ count: 1 });
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        let committed = false;
        mocks.transaction.mockImplementationOnce(async (callback: (client: typeof mocks.tx) => unknown) => {
            const result = await callback(mocks.tx);
            committed = true;
            return result;
        });
        const res = response();
        await handler('delete', '/admin/trusted-devices/:deviceId')(
            request({ method: 'DELETE', params: { deviceId: 'private-target-browser' } }), res,
        );
        expect(mocks.tx.adminTrustedDevice.updateMany).toHaveBeenCalledOnce();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'ADMIN_TRUSTED_DEVICE_REVOKE' }), mocks.tx);
        expect(committed).toBe(false);
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(res.body).not.toHaveProperty('data');
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('returns a safe error and preserves browser trust when revocation persistence is unavailable', async () => {
        mocks.tx.adminTrustedDevice.updateMany.mockRejectedValueOnce(new Error('private database diagnostic'));
        const res = response();
        await handler('delete', '/admin/trusted-devices/:deviceId')(
            request({ method: 'DELETE', params: { deviceId: 'private-target-browser' } }), res,
        );
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_TRUSTED_DEVICE_REVOKE_FAILED');
        expect(JSON.stringify(res.body)).not.toContain('private database diagnostic');
        expect(res.body).not.toHaveProperty('data');
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated trusted-device mutation before entering its transaction', async () => {
        const res = response();
        await handler('delete', '/admin/trusted-devices/:deviceId')(
            request({ method: 'DELETE', adminUser: undefined, params: { deviceId: 'private-target-browser' } }), res,
        );
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_AUTH_REQUIRED');
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.tx.adminTrustedDevice.updateMany).not.toHaveBeenCalled();
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it.each(['recovery-session', 'stale-step-up', 'missing-session']) (
        'audits and redacts trusted-device %s denial before a mutation', async (scenario) => {
            const deviceId = 'private-denied-browser';
            const res = response();
            const next = vi.fn();
            await stack('delete', '/admin/trusted-devices/:deviceId').at(-2)!(request({
                method: 'DELETE', params: { deviceId }, path: `/admin/trusted-devices/${deviceId}`,
                originalUrl: `/api/v1/auth/admin/trusted-devices/${deviceId}`,
                ...(scenario === 'recovery-session' ? { adminAuthLevel: AdminAuthLevel.RECOVERY }
                    : scenario === 'missing-session' ? { adminSessionId: undefined }
                        : { adminStepUpAt: new Date(Date.now() - 11 * 60_000) }),
            }), res, next);
            const code = scenario === 'recovery-session' ? 'ADMIN_RECOVERY_RESTRICTED'
                : scenario === 'missing-session' ? 'ADMIN_SESSION_REQUIRED' : 'ADMIN_STEP_UP_REQUIRED';
            expect(res.statusCode).toBe(scenario === 'missing-session' ? 401 : 403);
            expect(res.body.error.code).toBe(code);
            expect(next).not.toHaveBeenCalled();
            expect(mocks.transaction).not.toHaveBeenCalled();
            expect(mocks.tx.adminTrustedDevice.updateMany).not.toHaveBeenCalled();
            expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
                action: 'ADMIN_TRUSTED_DEVICE_REVOKE',
                request: expect.objectContaining({ path: '/admin/trusted-devices/:deviceId', params: {} }),
                result: { outcome: 'denied', code },
            }));
            expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(deviceId);
        },
    );

    it.each(['missing-auth', 'inactive-admin', 'stale-existing-authenticator', 'storage-failure']) (
        'withholds authenticator setup material for %s', async (scenario) => {
            if (scenario === 'inactive-admin') mocks.tx.adminUser.findUnique.mockResolvedValueOnce(null);
            if (scenario === 'stale-existing-authenticator') mocks.tx.adminUser.findUnique.mockResolvedValueOnce({
                id: 'admin-1', email: 'admin@example.invalid', isActive: true, totpEnabled: true,
            });
            if (scenario === 'storage-failure') mocks.tx.adminUser.findUnique.mockRejectedValueOnce(new Error('private database diagnostic'));
            const res = response();
            await handler('post', '/admin/totp/setup')(request({
                ...(scenario === 'missing-auth' ? { adminSessionId: undefined }
                    : scenario === 'stale-existing-authenticator' ? { adminStepUpAt: new Date(Date.now() - 11 * 60_000) } : {}),
            }), res);
            const code = scenario === 'missing-auth' ? 'ADMIN_AUTH_REQUIRED'
                : scenario === 'inactive-admin' ? 'ADMIN_INACTIVE'
                    : scenario === 'stale-existing-authenticator' ? 'ADMIN_STEP_UP_REQUIRED' : 'ADMIN_TOTP_SETUP_FAILED';
            expect(res.statusCode).toBe(scenario === 'stale-existing-authenticator' ? 403 : scenario === 'storage-failure' ? 500 : 401);
            expect(res.body.error.code).toBe(code);
            expect(res.body).not.toHaveProperty('data');
            expect(mocks.createTotpEnrollment).not.toHaveBeenCalled();
            expect(mocks.tx.adminUser.update).not.toHaveBeenCalled();
        },
    );

    it.each(['invalid-challenge', 'stale-admin', 'invalid-code']) (
        'rejects authenticator login %s without granting a session or trust token', async (scenario) => {
            if (scenario === 'stale-admin') mocks.tx.adminUser.findFirst.mockResolvedValueOnce(null);
            if (scenario === 'invalid-code') mocks.verifyTotp.mockReturnValueOnce({ valid: false });
            const res = response();
            await handler('post', '/admin/login/totp')(request({ body: {
                challengeToken: scenario === 'invalid-challenge' ? 'invalid-mfa-token'.repeat(3) : issueAdminMfaChallenge({ id: 'admin-1', securityVersion: 1 }),
                totpCode: '123456', rememberDevice: true,
            } }), res);
            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe(scenario === 'invalid-code' ? 'ADMIN_TOTP_INVALID' : 'ADMIN_MFA_CHALLENGE_INVALID');
            expect(mocks.createAdminSession).not.toHaveBeenCalled();
            expect(mocks.tx.adminTrustedDevice.create).not.toHaveBeenCalled();
            expect(res.cookie).not.toHaveBeenCalled();
        },
    );

    // AUTHN-04: platform-admin sign-in leaves a durable audit record.
    describe('sign-in audit trail', () => {
        const PASSWORD = 'StrongPassword123!';
        const adminRow = async (overrides: Record<string, unknown> = {}) => ({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 1, isActive: true, passwordHash: await bcrypt.hash(PASSWORD, 4),
            totpEnabled: false, totpSecret: null, recoveryCodes: [],
            ...overrides,
        });
        const auditCalls = () => mocks.audit.mock.calls.map((call) => call[0]);
        const loginRequest = (overrides: Record<string, unknown> = {}) => request({
            adminUser: undefined, adminSessionId: undefined, adminAuthLevel: undefined,
            body: { email: 'admin@example.invalid', password: PASSWORD, turnstileToken: 'turnstile-token' },
            ...overrides,
        });

        it('audits a password-only sign-in with its session and auth level', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(await adminRow());
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'password-session', authLevel: 'PASSWORD' }, refreshToken: 'refresh-token',
            });
            const res = response();

            await handler('post', '/admin/login')(loginRequest(), res);

            expect(res.statusCode).toBe(200);
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1', email: 'admin@example.invalid', authLevel: 'PASSWORD' }),
                sessionId: 'password-session',
                action: 'ADMIN_LOGIN_PASSWORD',
                request: expect.objectContaining({ path: '/admin/login', params: {}, query: {} }),
                result: { outcome: 'success' },
            }));
        });

        it('audits a wrong password for an existing administrator without recording the password', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(await adminRow());
            const res = response();

            await handler('post', '/admin/login')(loginRequest({
                body: { email: 'admin@example.invalid', password: 'WrongPassword123!', turnstileToken: 't' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1' }),
                action: 'ADMIN_LOGIN_PASSWORD',
                result: { outcome: 'failure', code: 'INVALID_CREDENTIALS' },
            }));
            expect(JSON.stringify(auditCalls())).not.toContain('WrongPassword123!');
        });

        it('creates no audit row for an unknown email (no attacker-keyed rows)', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(null);
            const res = response();

            await handler('post', '/admin/login')(loginRequest({
                body: { email: 'nobody@example.invalid', password: PASSWORD, turnstileToken: 't' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(mocks.audit).not.toHaveBeenCalled();
        });

        it('does not audit a rate-limited refusal', async () => {
            mocks.checkLoginLimit.mockReturnValueOnce({ allowed: false, retryAfterMs: 1000 });
            const res = response();

            await handler('post', '/admin/login')(loginRequest(), res);

            expect(res.statusCode).toBe(429);
            expect(mocks.audit).not.toHaveBeenCalled();
        });

        it('audits a trusted-device sign-in inside the session transaction', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(await adminRow({ totpEnabled: true, totpSecret: 'encrypted-secret' }));
            mocks.tx.adminTrustedDevice.findUnique.mockResolvedValueOnce({
                id: 'trusted-1', adminUserId: 'admin-1', tokenHash: 'h', securityVersionAtIssue: 1,
                userAgent: null, userAgentHash: null, lastUsedAt: new Date(), revokedAt: null, revokeReason: null,
                expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date(),
            });
            mocks.tx.adminTrustedDevice.updateMany.mockResolvedValueOnce({ count: 1 });
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'trusted-session', authLevel: AdminAuthLevel.PASSWORD_TOTP }, refreshToken: 'refresh-token',
            });
            const res = response();

            await handler('post', '/admin/login')(loginRequest({
                cookies: { admin_trusted_device: 'A'.repeat(43) },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.trustedDevice).toBe(true);
            expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_TOTP }),
                sessionId: 'trusted-session',
                action: 'ADMIN_LOGIN_TRUSTED_DEVICE',
                result: { outcome: 'success' },
            }), mocks.tx);
            expect(JSON.stringify(auditCalls())).not.toContain('A'.repeat(43));
        });

        it('audits a TOTP sign-in in the session transaction without the code', async () => {
            const admin = await adminRow({ securityVersion: 4, totpEnabled: true, totpSecret: 'encrypted-secret', totpLastUsedStep: 100 });
            mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'totp-session', authLevel: AdminAuthLevel.PASSWORD_TOTP }, refreshToken: 'refresh-token',
            });
            const res = response();

            await handler('post', '/admin/login/totp')(loginRequest({
                body: { challengeToken: issueAdminMfaChallenge(admin), totpCode: '123456' },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_TOTP }),
                sessionId: 'totp-session',
                action: 'ADMIN_LOGIN_TOTP',
                result: { outcome: 'success' },
            }), mocks.tx);
            expect(JSON.stringify(auditCalls())).not.toContain('123456');
        });

        it('audits a failed TOTP code against the administrator named by the signed challenge', async () => {
            mocks.verifyTotp.mockReturnValueOnce({ valid: false });
            const res = response();

            await handler('post', '/admin/login/totp')(loginRequest({
                body: { challengeToken: issueAdminMfaChallenge({ id: 'admin-1', securityVersion: 1 }), totpCode: '654321' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('ADMIN_TOTP_INVALID');
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1' }),
                action: 'ADMIN_LOGIN_TOTP',
                result: { outcome: 'failure', code: 'ADMIN_TOTP_INVALID' },
            }));
            expect(JSON.stringify(auditCalls())).not.toContain('654321');
        });

        it('does not audit a TOTP attempt whose challenge token is not valid (administrator unknown)', async () => {
            const res = response();

            await handler('post', '/admin/login/totp')(loginRequest({
                body: { challengeToken: 'invalid-mfa-token'.repeat(3), totpCode: '123456' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(mocks.audit).not.toHaveBeenCalled();
        });

        it('keeps the TOTP failure response when the failure audit cannot be written', async () => {
            mocks.verifyTotp.mockReturnValueOnce({ valid: false });
            mocks.audit.mockRejectedValueOnce(new Error('audit database unavailable'));
            const res = response();

            await handler('post', '/admin/login/totp')(loginRequest({
                body: { challengeToken: issueAdminMfaChallenge({ id: 'admin-1', securityVersion: 1 }), totpCode: '654321' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(res.body.error.code).toBe('ADMIN_TOTP_INVALID');
        });

        it('withholds a TOTP session when its success audit cannot be persisted', async () => {
            const admin = await adminRow({ securityVersion: 4, totpEnabled: true, totpSecret: 'encrypted-secret', totpLastUsedStep: 100 });
            mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'totp-session', authLevel: AdminAuthLevel.PASSWORD_TOTP }, refreshToken: 'refresh-token',
            });
            mocks.audit.mockRejectedValueOnce(new Error('audit database unavailable'));
            const res = response();

            await handler('post', '/admin/login/totp')(loginRequest({
                body: { challengeToken: issueAdminMfaChallenge(admin), totpCode: '123456' },
            }), res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
            expect(res.cookie).not.toHaveBeenCalled();
            expect(mocks.recordMfaFailure).not.toHaveBeenCalled();
        });

        it('audits break-glass recovery-code use on the challenge endpoint', async () => {
            const admin = await adminRow({ securityVersion: 4, totpEnabled: true, recoveryCodes: [{ id: 'recovery-1', codeHash: 'hash-1' }] });
            mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'recovery-session', authLevel: AdminAuthLevel.RECOVERY }, refreshToken: 'refresh-token',
            });
            const res = response();

            await handler('post', '/admin/login/recovery/verify')(loginRequest({
                body: { challengeToken: issueAdminMfaChallenge(admin), recoveryCode: 'AAAA-BBBB-CCCC-DDDD' },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1', authLevel: AdminAuthLevel.RECOVERY }),
                sessionId: 'recovery-session',
                action: 'ADMIN_LOGIN_RECOVERY',
                request: expect.objectContaining({ path: '/admin/login/recovery/verify' }),
                result: { outcome: 'success' },
            }), mocks.tx);
            expect(JSON.stringify(auditCalls())).not.toContain('AAAA-BBBB-CCCC-DDDD');
        });

        it('audits an invalid recovery code on the challenge endpoint', async () => {
            const admin = await adminRow({ securityVersion: 4, totpEnabled: true, recoveryCodes: [] });
            mocks.tx.adminUser.findFirst.mockResolvedValueOnce(admin);
            mocks.findRecoveryCode.mockResolvedValueOnce(null);
            const res = response();

            await handler('post', '/admin/login/recovery/verify')(loginRequest({
                body: { challengeToken: issueAdminMfaChallenge(admin), recoveryCode: 'ZZZZ-YYYY-XXXX-WWWW' },
            }), res);

            expect(res.statusCode).toBe(401);
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1' }),
                action: 'ADMIN_LOGIN_RECOVERY',
                result: { outcome: 'failure', code: 'RECOVERY_CODE_INVALID' },
            }));
            expect(JSON.stringify(auditCalls())).not.toContain('ZZZZ-YYYY-XXXX-WWWW');
        });

        it('audits recovery-code use and failure on the password + recovery endpoint', async () => {
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(await adminRow({ recoveryCodes: [{ id: 'recovery-1', codeHash: 'hash-1' }] }));
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'recovery-session', authLevel: AdminAuthLevel.RECOVERY }, refreshToken: 'refresh-token',
            });
            const okRes = response();
            await handler('post', '/admin/login/recovery')(loginRequest({
                body: { email: 'admin@example.invalid', password: PASSWORD, recoveryCode: 'CODE-ONE-TIME' },
            }), okRes);

            expect(okRes.statusCode).toBe(200);
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1', authLevel: AdminAuthLevel.RECOVERY }),
                sessionId: 'recovery-session',
                action: 'ADMIN_LOGIN_RECOVERY',
                request: expect.objectContaining({ path: '/admin/login/recovery' }),
                result: { outcome: 'success' },
            }));

            mocks.audit.mockClear();
            mocks.tx.adminUser.findUnique.mockResolvedValueOnce(await adminRow());
            mocks.findRecoveryCode.mockResolvedValueOnce(null);
            const badRes = response();
            await handler('post', '/admin/login/recovery')(loginRequest({
                body: { email: 'admin@example.invalid', password: PASSWORD, recoveryCode: 'CODE-WRONG-ONE' },
            }), badRes);

            expect(badRes.statusCode).toBe(401);
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                action: 'ADMIN_LOGIN_RECOVERY',
                result: { outcome: 'failure', code: 'RECOVERY_CODE_INVALID' },
            }));
            expect(JSON.stringify(auditCalls())).not.toContain('CODE-WRONG-ONE');
        });

        it('audits a passkey sign-in', async () => {
            mocks.createAdminSession.mockResolvedValueOnce({
                session: { id: 'passkey-session', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN }, refreshToken: 'refresh-token',
            });
            const res = response();

            await handler('post', '/admin/login/passkey/verify')(loginRequest({
                body: { loginId: 'challenge-id', response: { id: 'credential' } },
            }), res);

            expect(res.statusCode).toBe(200);
            expect(auditCalls()).toContainEqual(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1', authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN }),
                sessionId: 'passkey-session',
                action: 'ADMIN_LOGIN_PASSKEY',
                result: { outcome: 'success' },
            }));
            expect(JSON.stringify(auditCalls())).not.toContain('credential');
        });
    });
});
