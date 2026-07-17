import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel } from '@prisma/client';

const mocks = vi.hoisted(() => {
    const prisma = {
        adminUser: { findUnique: vi.fn() },
        adminWebAuthnCredential: {
            count: vi.fn(),
            deleteMany: vi.fn(),
            findMany: vi.fn(),
        },
        adminRecoveryCode: {
            updateMany: vi.fn(),
            deleteMany: vi.fn(),
            createMany: vi.fn(),
            findMany: vi.fn(),
        },
        adminSession: {
            findUnique: vi.fn(),
            findFirst: vi.fn(),
            findMany: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
        },
        adminAuditLog: { create: vi.fn() },
        $transaction: vi.fn(),
    };
    return {
        prisma,
        bcryptCompare: vi.fn(),
        bcryptHash: vi.fn(),
        verifyTurnstile: vi.fn(),
        createAdminSession: vi.fn(),
        revokeAllAdminSessions: vi.fn(),
        revokeSession: vi.fn(),
        rotateRefreshToken: vi.fn(),
        createAdminAuthenticationChallenge: vi.fn(),
        createAdminPasskeyRegistrationOptions: vi.fn(),
        discardAdminAuthenticationChallenge: vi.fn(),
        discardAdminRegistrationChallenge: vi.fn(),
        verifyAdminAuthentication: vi.fn(),
        verifyAdminPasskeyRegistration: vi.fn(),
        checkAdminLoginLimit: vi.fn(),
        clearAdminLoginFailures: vi.fn(),
        recordAdminLoginFailure: vi.fn(),
    };
});

vi.mock('../config', () => ({
    config: {
        adminJwtSecret: 'admin-jwt-secret-that-is-long-enough-for-tests',
        nodeEnv: 'test',
        jwtSecret: 'separate-user-jwt-secret',
    },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('bcryptjs', () => ({
    default: { compare: mocks.bcryptCompare, hash: mocks.bcryptHash },
}));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    requireAdminStepUp: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: mocks.verifyTurnstile }));
vi.mock('../services/adminSessionService', () => ({
    createAdminSession: mocks.createAdminSession,
    revokeAllAdminSessions: mocks.revokeAllAdminSessions,
    revokeSession: mocks.revokeSession,
    rotateRefreshToken: mocks.rotateRefreshToken,
}));
vi.mock('../services/adminPasskeyService', () => ({
    createAdminAuthenticationChallenge: mocks.createAdminAuthenticationChallenge,
    createAdminPasskeyRegistrationOptions: mocks.createAdminPasskeyRegistrationOptions,
    discardAdminAuthenticationChallenge: mocks.discardAdminAuthenticationChallenge,
    discardAdminRegistrationChallenge: mocks.discardAdminRegistrationChallenge,
    verifyAdminAuthentication: mocks.verifyAdminAuthentication,
    verifyAdminPasskeyRegistration: mocks.verifyAdminPasskeyRegistration,
}));
vi.mock('../services/adminRateLimitService', () => ({
    checkAdminLoginLimit: mocks.checkAdminLoginLimit,
    clearAdminLoginFailures: mocks.clearAdminLoginFailures,
    recordAdminLoginFailure: mocks.recordAdminLoginFailure,
}));

import router, { issueAdminAccessToken } from './adminAuth';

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
});

function routeHandlers(method: string, path: string): Array<(...args: any[]) => unknown> {
    const layer = (router as any).stack.find((entry: any) => (
        entry.route?.path === path && entry.route.methods[method]
    ));
    if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

async function runRoute(method: string, path: string, req: any, res: any): Promise<void> {
    const handlers = routeHandlers(method, path);
    const dispatch = async (index: number): Promise<void> => {
        if (index >= handlers.length) return;
        await new Promise<void>((resolve, reject) => {
            let advanced = false;
            const next = (error?: unknown) => {
                if (advanced) return;
                advanced = true;
                if (error) reject(error);
                else dispatch(index + 1).then(resolve, reject);
            };
            Promise.resolve(handlers[index](req, res, next)).then(() => {
                if (!advanced) resolve();
            }, reject);
        });
    };
    await dispatch(0);
}

function buildRequest(overrides: Record<string, unknown> = {}) {
    return {
        body: {},
        params: {},
        query: {},
        cookies: {},
        headers: { 'user-agent': 'Vitest' },
        socket: { remoteAddress: '127.0.0.1' },
        ip: '127.0.0.1',
        method: 'POST',
        hostname: 'admin.example.test',
        isAdminDomain: true,
        requestId: '22222222-2222-4222-8222-222222222222',
        ...overrides,
    };
}

function buildResponse() {
    const res: any = {
        statusCode: 200,
        body: undefined,
        cookie: vi.fn(),
        clearCookie: vi.fn(),
    };
    res.status = vi.fn((statusCode: number) => {
        res.statusCode = statusCode;
        return res;
    });
    res.json = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    return res;
}

function installStatefulRollback<T extends Record<string, unknown>>(durableState: T): void {
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.prisma) => unknown) => {
        const snapshot = structuredClone(durableState);
        try {
            return await callback(mocks.prisma);
        } catch (error) {
            for (const key of Object.keys(durableState)) {
                delete durableState[key];
            }
            Object.assign(durableState, snapshot);
            throw error;
        }
    });
}

describe('adminAuth route security boundaries', () => {
    const adminId = '11111111-1111-4111-8111-111111111111';
    const sessionId = '33333333-3333-4333-8333-333333333333';

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.$transaction.mockImplementation((callback: (tx: typeof mocks.prisma) => unknown) => callback(mocks.prisma));
        mocks.prisma.adminAuditLog.create.mockResolvedValue({ id: 'audit-1' });
        mocks.bcryptCompare.mockResolvedValue(true);
        mocks.bcryptHash.mockResolvedValue('hashed-code');
        mocks.verifyTurnstile.mockResolvedValue({ success: true });
        mocks.checkAdminLoginLimit.mockReturnValue({ allowed: true });
        mocks.prisma.adminWebAuthnCredential.count.mockResolvedValue(0);
        mocks.createAdminSession.mockResolvedValue({
            session: { id: sessionId, authLevel: AdminAuthLevel.RECOVERY },
            refreshToken: 'a'.repeat(64),
        });
        delete process.env.ADMIN_PASSKEY_ENFORCEMENT_MODE;
    });

    it.each([
        ['post', '/admin/session/refresh', { injected: true }],
        ['post', '/admin/session/logout', { refreshToken: 'body-token' }],
        ['post', '/admin/session/logout-all', { all: true }],
        ['post', '/admin/session/step-up/options', { response: {} }],
        ['post', '/admin/passkeys/options', { name: 'unexpected' }],
        ['post', '/admin/recovery-codes/regenerate', { codes: ['unexpected'] }],
    ])('rejects non-empty input for %s %s before mutation', async (method, path, body) => {
        const req = buildRequest({
            body,
            adminUser: { id: adminId, email: 'admin@example.test', role: 'PLATFORM_ADMIN' },
            adminSessionId: sessionId,
            adminAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        const res = buildResponse();

        await runRoute(method, path, req, res);

        expect(res.statusCode).toBe(400);
        expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
        expect(mocks.rotateRefreshToken).not.toHaveBeenCalled();
        expect(mocks.createAdminAuthenticationChallenge).not.toHaveBeenCalled();
        expect(mocks.createAdminPasskeyRegistrationOptions).not.toHaveBeenCalled();
    });

    it('rejects malformed passkey enrollment before cryptographic or database mutation', async () => {
        const req = buildRequest({
            body: { loginId: 'not-a-uuid', response: 'not-an-object' },
            adminUser: { id: adminId, email: 'admin@example.test', role: 'PLATFORM_ADMIN' },
            adminSessionId: sessionId,
        });
        const res = buildResponse();

        await runRoute('post', '/admin/passkeys/verify', req, res);

        expect(res.statusCode).toBe(400);
        expect(mocks.verifyAdminPasskeyRegistration).not.toHaveBeenCalled();
        expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    });

    it('sets the admin access token only as an httpOnly cookie', async () => {
        mocks.prisma.adminUser.findUnique.mockResolvedValue({
            id: adminId,
            email: 'admin@example.test',
            name: 'Admin',
            role: 'PLATFORM_ADMIN',
            isActive: true,
            securityVersion: 4,
        });
        const req = buildRequest({
            body: { email: 'admin@example.test', password: 'correct-password' },
        });
        const res = buildResponse();

        await runRoute('post', '/admin/login', req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data).not.toHaveProperty('accessToken');
        expect(res.cookie).toHaveBeenCalledWith(
            'admin_access_token',
            expect.any(String),
            expect.objectContaining({ httpOnly: true, sameSite: 'strict', path: '/api' }),
        );
        expect(JSON.stringify(mocks.prisma.adminAuditLog.create.mock.calls[0])).not.toContain('correct-password');
        expect(JSON.stringify(mocks.prisma.adminAuditLog.create.mock.calls[0])).not.toContain('a'.repeat(64));
    });

    it('fails recovery-code regeneration when the atomic audit write fails without leaking codes', async () => {
        const durableState = { recoveryCodes: ['existing-code'] };
        installStatefulRollback(durableState);
        mocks.prisma.adminRecoveryCode.deleteMany.mockImplementation(async () => {
            durableState.recoveryCodes = [];
            return { count: 1 };
        });
        mocks.prisma.adminRecoveryCode.createMany.mockImplementation(async () => {
            durableState.recoveryCodes.push('hashed-code');
            return { count: 10 };
        });
        mocks.prisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        const req = buildRequest({
            body: {},
            adminUser: { id: adminId, email: 'admin@example.test', role: 'PLATFORM_ADMIN' },
            adminSessionId: sessionId,
            adminAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        const res = buildResponse();

        await expect(runRoute('post', '/admin/recovery-codes/regenerate', req, res))
            .rejects.toThrow('audit unavailable');

        expect(mocks.prisma.adminRecoveryCode.createMany).toHaveBeenCalledOnce();
        const auditPayload = JSON.stringify(mocks.prisma.adminAuditLog.create.mock.calls[0]);
        expect(auditPayload).not.toContain('hashed-code');
        expect(auditPayload).not.toContain('codes');
        expect(res.json).not.toHaveBeenCalled();
        expect(durableState.recoveryCodes).toEqual(['existing-code']);
    });

    it('rolls back recovery-code consumption and session creation when login audit persistence fails', async () => {
        const durableState = { recoveryCodeUsed: false, sessions: 0 };
        installStatefulRollback(durableState);
        mocks.prisma.adminUser.findUnique.mockResolvedValue({
            id: adminId,
            email: 'admin@example.test',
            name: 'Admin',
            role: 'PLATFORM_ADMIN',
            isActive: true,
            securityVersion: 4,
            passwordHash: 'hash',
            recoveryCodes: [{ id: 'recovery-1', codeHash: 'recovery-hash', usedAt: null }],
        });
        mocks.prisma.adminRecoveryCode.updateMany.mockImplementation(async () => {
            durableState.recoveryCodeUsed = true;
            return { count: 1 };
        });
        mocks.createAdminSession.mockImplementation(async () => {
            durableState.sessions += 1;
            return {
                session: { id: sessionId, authLevel: AdminAuthLevel.RECOVERY },
                refreshToken: 'a'.repeat(64),
            };
        });
        mocks.prisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        const req = buildRequest({
            body: {
                email: 'admin@example.test',
                password: 'correct-password',
                recoveryCode: 'RECOVERY-CODE',
            },
        });
        const res = buildResponse();

        await runRoute('post', '/admin/login/recovery', req, res);

        expect(res.statusCode).toBe(401);
        expect(mocks.prisma.adminRecoveryCode.updateMany).toHaveBeenCalledOnce();
        expect(mocks.createAdminSession).toHaveBeenCalledOnce();
        expect(durableState).toEqual({ recoveryCodeUsed: false, sessions: 0 });
        expect(res.cookie).not.toHaveBeenCalled();
    });

    it('rolls back passkey counter and session creation when login audit persistence fails', async () => {
        const durableState = { passkeyCounter: 0, sessions: 0 };
        installStatefulRollback(durableState);
        mocks.verifyAdminAuthentication.mockImplementation(async () => {
            durableState.passkeyCounter += 1;
            return { adminUserId: adminId, credentialId: 'credential-1', newCounter: 1 };
        });
        mocks.prisma.adminUser.findUnique.mockResolvedValue({
            id: adminId,
            email: 'admin@example.test',
            name: 'Admin',
            role: 'PLATFORM_ADMIN',
            isActive: true,
            securityVersion: 4,
        });
        mocks.createAdminSession.mockImplementation(async () => {
            durableState.sessions += 1;
            return {
                session: { id: sessionId, authLevel: AdminAuthLevel.PASSWORD_WEBAUTHN },
                refreshToken: 'a'.repeat(64),
            };
        });
        mocks.prisma.adminAuditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));
        const req = buildRequest({
            body: {
                loginId: '44444444-4444-4444-8444-444444444444',
                response: { id: 'credential-1' },
            },
        });
        const res = buildResponse();

        await runRoute('post', '/admin/login/passkey/verify', req, res);

        expect(res.statusCode).toBe(401);
        expect(durableState).toEqual({ passkeyCounter: 0, sessions: 0 });
        expect(res.cookie).not.toHaveBeenCalled();
    });

    it('returns a retryable refresh conflict without clearing server-authoritative cookies', async () => {
        mocks.rotateRefreshToken.mockResolvedValue({
            rotated: false,
            reused: false,
            reason: 'concurrent_refresh',
            session: { id: sessionId, revokedAt: null },
        });
        const req = buildRequest({
            body: {},
            cookies: {
                admin_session_id: sessionId,
                admin_refresh_token: 'a'.repeat(64),
            },
        });
        const res = buildResponse();

        await runRoute('post', '/admin/session/refresh', req, res);

        expect(res.statusCode).toBe(409);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'ADMIN_REFRESH_CONFLICT',
                message: 'Another admin session refresh completed. Retry with the current cookie.',
            },
        });
        expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it.each([
        ['login', '/admin/login', 500],
        ['step-up', '/admin/session/step-up/options', 400],
        ['registration', '/admin/passkeys/options', 400],
    ])('does not leave an unaudited %s challenge even when discard compensation is unavailable', async (kind, path, expectedStatus) => {
        let challengeStored = false;
        mocks.prisma.adminAuditLog.create.mockRejectedValue(new Error('audit unavailable'));
        mocks.discardAdminAuthenticationChallenge.mockRejectedValue(new Error('discard unavailable'));
        mocks.discardAdminRegistrationChallenge.mockRejectedValue(new Error('discard unavailable'));
        mocks.prisma.adminUser.findUnique.mockResolvedValue({
            id: adminId,
            email: 'admin@example.test',
            name: 'Admin',
            role: 'PLATFORM_ADMIN',
            isActive: true,
            securityVersion: 4,
            passwordHash: 'hash',
        });
        mocks.prisma.adminWebAuthnCredential.count.mockResolvedValue(1);
        mocks.createAdminAuthenticationChallenge.mockImplementation(async (_adminId: string, auditGate?: () => Promise<void>) => {
            await auditGate?.();
            challengeStored = true;
            return { loginId: '44444444-4444-4444-8444-444444444444', options: {} };
        });
        mocks.createAdminPasskeyRegistrationOptions.mockImplementation(async (_admin: unknown, _sessionId: string, auditGate?: () => Promise<void>) => {
            await auditGate?.();
            challengeStored = true;
            return { loginId: '55555555-5555-4555-8555-555555555555', options: {} };
        });
        const req = buildRequest({
            body: kind === 'login'
                ? { email: 'admin@example.test', password: 'correct-password' }
                : {},
            adminUser: { id: adminId, email: 'admin@example.test', role: 'PLATFORM_ADMIN' },
            adminSessionId: sessionId,
            adminAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        const res = buildResponse();

        await runRoute('post', path, req, res);

        expect(res.statusCode).toBe(expectedStatus);
        expect(challengeStored).toBe(false);
        expect(mocks.discardAdminAuthenticationChallenge).not.toHaveBeenCalled();
        expect(mocks.discardAdminRegistrationChallenge).not.toHaveBeenCalled();
        expect(res.body?.success).toBe(false);
    });

    it('records a truthful attempted challenge audit when challenge storage fails', async () => {
        mocks.createAdminAuthenticationChallenge.mockRejectedValueOnce(new Error('redis unavailable'));
        const req = buildRequest({
            body: {},
            adminUser: { id: adminId, email: 'admin@example.test', role: 'PLATFORM_ADMIN' },
            adminSessionId: sessionId,
            adminAuthLevel: AdminAuthLevel.PASSWORD_WEBAUTHN,
        });
        const res = buildResponse();

        await runRoute('post', '/admin/session/step-up/options', req, res);

        expect(res.statusCode).toBe(400);
        expect(mocks.prisma.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                action: 'ADMIN_STEP_UP_CHALLENGE_REQUESTED',
                result: { status: 'attempted' },
            }),
        }));
        expect(res.body?.success).toBe(false);
    });
});
