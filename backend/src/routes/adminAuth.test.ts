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
    });
});
