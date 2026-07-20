import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAuthLevel } from '@prisma/client';

const mocks = vi.hoisted(() => {
    const tx = {
        adminSession: {
            findFirst: vi.fn(),
            findUnique: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
        },
        adminUser: { findFirst: vi.fn(), findUnique: vi.fn() },
        adminWebAuthnCredential: { deleteMany: vi.fn() },
        adminRecoveryCode: { deleteMany: vi.fn(), createMany: vi.fn() },
    };
    return {
        tx,
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        audit: vi.fn(),
        verifyAuthentication: vi.fn(),
        verifyRegistration: vi.fn(),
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
    },
}));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdminStepUp: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/adminPasskeyService', () => ({
    createAdminAuthenticationChallenge: vi.fn(),
    createAdminPasskeyRegistrationOptions: vi.fn(),
    verifyAdminAuthentication: mocks.verifyAuthentication,
    verifyAdminPasskeyRegistration: mocks.verifyRegistration,
}));
vi.mock('../services/adminSessionService', () => ({
    createAdminSession: vi.fn(), rotateRefreshToken: vi.fn(),
}));
vi.mock('../services/adminRateLimitService', () => ({
    checkAdminLoginLimit: vi.fn(() => ({ allowed: true })),
    clearAdminLoginFailures: vi.fn(), recordAdminLoginFailure: vi.fn(),
}));
vi.mock('../services/turnstileService', () => ({ verifyTurnstile: vi.fn() }));

import router from './adminAuth';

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
            securityVersion: 1, isActive: true,
        });
        mocks.tx.adminUser.findUnique.mockResolvedValue({
            id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN',
            securityVersion: 1, isActive: true,
        });
        mocks.tx.adminWebAuthnCredential.deleteMany.mockResolvedValue({ count: 1 });
        mocks.tx.adminRecoveryCode.deleteMany.mockResolvedValue({ count: 3 });
        mocks.tx.adminRecoveryCode.createMany.mockResolvedValue({ count: 10 });
        mocks.verifyAuthentication.mockResolvedValue({
            adminUserId: 'admin-1', credentialId: 'credential-row', newCounter: 1,
        });
        mocks.verifyRegistration.mockResolvedValue({ id: 'credential-row', adminUserId: 'admin-1' });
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
        await handler('post', '/admin/recovery-codes/regenerate')(request(), recoveryRes);

        expect(recoveryRes.body.data.codes).toHaveLength(10);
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

    it('does not audit validation-only challenge option generation', async () => {
        await handler('post', '/admin/passkeys/options')(request(), response());
        await handler('post', '/admin/session/step-up/options')(request(), response());
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.audit).not.toHaveBeenCalled();
    });
});
