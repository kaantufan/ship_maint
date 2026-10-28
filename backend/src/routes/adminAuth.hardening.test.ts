import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel } from '@prisma/client';

const mocks = vi.hoisted(() => {
    const tx = {
        adminUser: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
        adminRecoveryCode: { updateMany: vi.fn() },
        adminTrustedDevice: { create: vi.fn() },
    };
    return {
        tx,
        config: { adminJwtSecret: 'admin-jwt-secret-that-is-long-enough-for-tests', nodeEnv: 'test' },
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        compare: vi.fn(),
        createAdminSession: vi.fn(),
        verifyTurnstile: vi.fn(),
        verifyTotp: vi.fn(),
        findRecoveryCode: vi.fn(),
        verifyAuthentication: vi.fn(),
    };
});

vi.mock('../config', () => ({ config: mocks.config }));
vi.mock('../config/database', () => ({
    prisma: {
        $transaction: mocks.transaction,
        adminUser: mocks.tx.adminUser,
        adminRecoveryCode: mocks.tx.adminRecoveryCode,
        adminTrustedDevice: mocks.tx.adminTrustedDevice,
    },
}));
vi.mock('bcryptjs', async () => {
    const imported = await vi.importActual<Record<string, unknown>>('bcryptjs');
    const actual = (imported.default ?? imported) as typeof import('bcryptjs');
    mocks.compare.mockImplementation(actual.compare);
    const wrapped = { ...actual, compare: mocks.compare };
    return { ...wrapped, default: wrapped };
});
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: vi.fn() }));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/adminSessionService', () => ({
    createAdminSession: mocks.createAdminSession, rotateRefreshToken: vi.fn(),
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: mocks.verifyTurnstile }));
vi.mock('../services/adminTotpService', async () => {
    const actual = await vi.importActual<typeof import('../services/adminTotpService')>('../services/adminTotpService');
    return { ...actual, verifyAdminTotp: mocks.verifyTotp, findMatchingAdminRecoveryCode: mocks.findRecoveryCode };
});
vi.mock('../services/adminPasskeyService', () => ({
    createAdminAuthenticationChallenge: vi.fn(),
    createAdminPasskeyRegistrationOptions: vi.fn(),
    verifyAdminAuthentication: mocks.verifyAuthentication,
    verifyAdminPasskeyRegistration: vi.fn(),
}));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn() } }));

import router from './adminAuth';
import {
    ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL,
    ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP,
    checkAdminLoginLimit,
    resetAdminRateLimitsForTesting,
} from '../services/adminRateLimitService';

const PASSWORD = 'StrongPassword123!';
const SHORT_PASSWORD = 'Short1!pass'; // 11 characters

function stack(path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods.post);
    if (!layer) throw new Error(`Missing POST ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

/** Runs the route's express-validator chains, then its handler. */
async function invoke(path: string, req: any) {
    const handlers = stack(path);
    for (const validator of handlers.slice(0, -1)) {
        if (typeof validator.run === 'function') await validator.run(req);
    }
    const res = response();
    await handlers.at(-1)(req, res);
    return res;
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        method: 'POST', path: '/admin/login', originalUrl: '/api/v1/auth/admin/login',
        params: {}, query: {}, body: {}, headers: {}, cookies: {}, ip: '203.0.113.10', requestId: 'request-1',
        get: vi.fn(() => undefined),
        ...overrides,
    } as any;
}

function response() {
    const res: any = {
        statusCode: 200, body: undefined,
        status: vi.fn((statusCode: number) => { res.statusCode = statusCode; return res; }),
        json: vi.fn((body: unknown) => { res.body = body; return res; }),
        cookie: vi.fn(() => res), clearCookie: vi.fn(() => res),
    };
    return res;
}

let passwordHash: string;

beforeEach(async () => {
    vi.clearAllMocks();
    resetAdminRateLimitsForTesting();
    mocks.config.nodeEnv = 'test';
    passwordHash ??= await bcrypt.hash(PASSWORD, 4);
    mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
    mocks.verifyTurnstile.mockResolvedValue({ success: true });
    mocks.tx.adminUser.findUnique.mockResolvedValue({
        id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
        securityVersion: 1, isActive: true, totpEnabled: false, passwordHash, recoveryCodes: [{ id: 'recovery-1', codeHash: 'hash-1' }],
    });
    mocks.tx.adminUser.updateMany.mockResolvedValue({ count: 1 });
    mocks.tx.adminUser.update.mockResolvedValue({ id: 'admin-1' });
    mocks.tx.adminRecoveryCode.updateMany.mockResolvedValue({ count: 1 });
    mocks.createAdminSession.mockResolvedValue({
        session: { id: 'session-1', authLevel: AdminAuthLevel.PASSWORD_TOTP }, refreshToken: 'refresh-token',
    });
    mocks.verifyTotp.mockReturnValue({ valid: true, timeStep: 101 });
    mocks.findRecoveryCode.mockResolvedValue({ id: 'recovery-1', codeHash: 'hash-1' });
    mocks.verifyAuthentication.mockResolvedValue({ adminUserId: 'admin-1', credentialId: 'credential-row', newCounter: 1 });
});

describe('N-3: admin password checks do constant bcrypt work', () => {
    it.each(['/admin/login', '/admin/login/recovery'])('compares against a dummy hash when the administrator does not exist on %s', async (path) => {
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce(null);
        const res = await invoke(path, request({ body: { email: 'missing@example.invalid', password: PASSWORD, recoveryCode: 'CODE-ONE-TIME' } }));
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
        expect(mocks.compare).toHaveBeenCalledTimes(1);
        expect(mocks.compare).toHaveBeenCalledWith(PASSWORD, expect.stringMatching(/^\$2a\$12\$.{53}$/));
    });

    it.each(['/admin/login', '/admin/login/recovery'])('still runs bcrypt for an inactive administrator on %s', async (path) => {
        mocks.tx.adminUser.findUnique.mockResolvedValueOnce({ id: 'admin-1', isActive: false, passwordHash, recoveryCodes: [] });
        const res = await invoke(path, request({ body: { email: 'admin@example.invalid', password: PASSWORD, recoveryCode: 'CODE-ONE-TIME' } }));
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
        expect(mocks.compare).toHaveBeenCalledWith(PASSWORD, passwordHash);
        expect(mocks.createAdminSession).not.toHaveBeenCalled();
    });
});

describe('O-4: short passwords get the generic credential response', () => {
    it.each(['/admin/login', '/admin/login/recovery'])('returns INVALID_CREDENTIALS, not INVALID_INPUT, for an 11-character password on %s', async (path) => {
        const res = await invoke(path, request({ body: { email: 'admin@example.invalid', password: SHORT_PASSWORD, recoveryCode: 'CODE-ONE-TIME' } }));
        expect(res.statusCode).toBe(401);
        expect(res.body.error).toEqual({ code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' });
        expect(mocks.verifyTurnstile).toHaveBeenCalled();
        expect(mocks.compare).toHaveBeenCalledTimes(1);
    });

    it('never authenticates a short password even when it matches the stored hash, and counts the failure', async () => {
        const shortHash = await bcrypt.hash(SHORT_PASSWORD, 4);
        mocks.tx.adminUser.findUnique.mockResolvedValue({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 1, isActive: true, totpEnabled: false, passwordHash: shortHash,
        });
        for (let attempt = 0; attempt < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL_IP; attempt += 1) {
            const res = await invoke('/admin/login', request({ body: { email: 'admin@example.invalid', password: SHORT_PASSWORD } }));
            expect(res.statusCode).toBe(401);
        }
        expect(mocks.createAdminSession).not.toHaveBeenCalled();
        expect((await checkAdminLoginLimit('admin@example.invalid', '203.0.113.10')).allowed).toBe(false);
    });

    it.each([
        ['missing', {}],
        ['empty', { password: '' }],
        ['non-string', { password: 12345678901234 }],
        ['over 72 bytes', { password: `Aa1${'x'.repeat(70)}` }],
    ])('keeps request-shape validation for a %s password', async (_label, passwordField) => {
        const res = await invoke('/admin/login', request({ body: { email: 'admin@example.invalid', ...passwordField } }));
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_INPUT');
        expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
    });
});

describe('N-6: every admin login step requires the admin domain in production', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
        ['/admin/login', { email: 'admin@example.invalid', password: PASSWORD }],
        ['/admin/login/recovery', { email: 'admin@example.invalid', password: PASSWORD, recoveryCode: 'CODE-ONE-TIME' }],
        ['/admin/login/totp', { challengeToken: 'x'.repeat(64), totpCode: '123456' }],
        ['/admin/login/recovery/verify', { challengeToken: 'x'.repeat(64), recoveryCode: 'AAAA-BBBB-CCCC-DDDD' }],
        ['/admin/login/passkey/verify', { loginId: '6f1c1f8e-6a4e-4b8a-9f43-1d7c5d2b9a10', response: { id: 'credential' } }],
    ];

    it.each(cases)('rejects %s off the admin domain before any credential work', async (path, body) => {
        mocks.config.nodeEnv = 'production';
        const res = await invoke(path, request({ body, isAdminDomain: false }));
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_DOMAIN_REQUIRED');
        expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
        expect(mocks.compare).not.toHaveBeenCalled();
        expect(mocks.tx.adminUser.findUnique).not.toHaveBeenCalled();
        expect(mocks.tx.adminUser.findFirst).not.toHaveBeenCalled();
        expect(mocks.verifyAuthentication).not.toHaveBeenCalled();
        expect(mocks.createAdminSession).not.toHaveBeenCalled();
    });

    it('lets the recovery login proceed on the admin domain', async () => {
        mocks.config.nodeEnv = 'production';
        const res = await invoke('/admin/login/recovery', request({
            isAdminDomain: true,
            body: { email: 'admin@example.invalid', password: PASSWORD, recoveryCode: 'CODE-ONE-TIME' },
        }));
        // No Redis in this process: the production attempt store fails closed.
        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('ADMIN_AUTH_UNAVAILABLE');
    });
});

describe('admin attempt store fails closed in production', () => {
    it('refuses password login without Redis before bot verification or bcrypt', async () => {
        mocks.config.nodeEnv = 'production';
        const res = await invoke('/admin/login', request({ isAdminDomain: true, body: { email: 'admin@example.invalid', password: PASSWORD } }));
        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('ADMIN_AUTH_UNAVAILABLE');
        expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
        expect(mocks.compare).not.toHaveBeenCalled();
    });
});

describe('O-5: per-administrator cross-IP password cap', () => {
    it('locks the administrator email on a fresh IP after credential failures from many IPs', async () => {
        for (let index = 0; index < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL; index += 1) {
            const res = await invoke('/admin/login', request({ ip: `198.51.100.${index}`, body: { email: 'admin@example.invalid', password: 'WrongPassword123!' } }));
            expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
        }
        mocks.verifyTurnstile.mockClear();
        const res = await invoke('/admin/login', request({ ip: '192.0.2.77', body: { email: 'admin@example.invalid', password: PASSWORD } }));
        expect(res.statusCode).toBe(429);
        expect(res.body.error.code).toBe('ADMIN_LOGIN_RATE_LIMITED');
        expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
    });

    it('does not let callers who fail bot verification lock the administrator out', async () => {
        mocks.verifyTurnstile.mockResolvedValue({ success: false });
        for (let index = 0; index < ADMIN_LOGIN_MAX_FAILURES_PER_EMAIL * 2; index += 1) {
            const res = await invoke('/admin/login', request({ ip: `198.51.100.${index}`, body: { email: 'admin@example.invalid', password: PASSWORD } }));
            expect(res.body.error.code).toBe('TURNSTILE_FAILED');
        }
        mocks.verifyTurnstile.mockResolvedValue({ success: true });
        const res = await invoke('/admin/login', request({ ip: '192.0.2.77', body: { email: 'admin@example.invalid', password: PASSWORD } }));
        expect(res.statusCode).toBe(200);
    });
});
