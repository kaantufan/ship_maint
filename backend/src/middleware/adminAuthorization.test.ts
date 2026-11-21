import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Response } from 'express';
import { AdminRole } from '@prisma/client';
import { createMockNext, createMockReq, createMockRes } from '../__tests__/helpers';
import type { MockResponse } from '../__tests__/helpers/mockExpress';

function createMiddlewareResponse(): Response & MockResponse {
    return Object.assign(Object.create(express.response), createMockRes());
}

const auditMocks = vi.hoisted(() => ({
    write: vi.fn(),
    loggerError: vi.fn(),
}));

vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: auditMocks.write }));
vi.mock('../config/logger', () => ({ default: { error: auditMocks.loggerError } }));

import {
    DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS,
    requireAuditedAdminPermission,
    requireAuditedAdminStepUp,
    requireAdminPermission,
    requireAdminStepUp,
    requireNonRecoveryAdminSession,
} from './adminAuthorization';

function buildAdminRequest(overrides: Record<string, unknown> = {}) {
    return createMockReq({
        adminUser: {
            id: 'admin-1',
            email: 'admin@neryth.com',
            name: 'Admin User',
            role: AdminRole.SUPER_ADMIN,
        },
        adminSessionId: 'session-1',
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        adminStepUpAt: new Date('2026-07-15T12:05:00.000Z'),
        ...overrides,
    });
}

describe('requireAdminPermission', () => {
    it('returns 401 when the request has no authenticated admin context', () => {
        const middleware = requireAdminPermission('tenant.read');
        const req = createMockReq();
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(401);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'ADMIN_AUTH_REQUIRED',
                message: 'Admin authentication is required.',
            },
        });
    });

    it('denies by default when the admin role lacks the requested permission', () => {
        const middleware = requireAdminPermission('security.manage');
        const req = buildAdminRequest({
            adminUser: {
                id: 'admin-2',
                email: 'support@neryth.com',
                name: 'Support User',
                role: AdminRole.PLATFORM_SUPPORT,
            },
        });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
    });

    it('allows the request when the admin role has the requested permission', () => {
        const middleware = requireAdminPermission('security.manage');
        const req = buildAdminRequest();
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(200);
    });
});

describe('audited mutation authorization gates', () => {
    beforeEach(() => {
        auditMocks.write.mockReset();
        auditMocks.write.mockResolvedValue({ id: 'audit-1' });
        auditMocks.loggerError.mockReset();
    });

    it('durably audits an authenticated permission denial before preserving the 403 contract', async () => {
        const middleware = requireAuditedAdminPermission('security.manage', 'SECURITY_MUTATION');
        const req = buildAdminRequest({
            method: 'POST',
            path: '/security/mutation',
            originalUrl: '/api/admin/security/mutation',
            body: { password: 'must-not-be-audited' },
            adminUser: {
                id: 'admin-2', email: 'support@neryth.com', name: 'Support', role: AdminRole.PLATFORM_SUPPORT,
            },
        });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        await middleware(req, res, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
        expect(next).not.toHaveBeenCalled();
        expect(auditMocks.write).toHaveBeenCalledWith(expect.objectContaining({
            action: 'SECURITY_MUTATION',
            result: { outcome: 'denied', code: 'ADMIN_PERMISSION_DENIED' },
            target: expect.objectContaining({ metadata: { permission: 'security.manage' } }),
        }));
        expect(JSON.stringify(auditMocks.write.mock.calls)).not.toContain('must-not-be-audited');
    });

    it('audits step-up denial before responding and preserves denial semantics if audit persistence is unavailable', async () => {
        auditMocks.write.mockRejectedValueOnce(new Error('database unavailable'));
        const middleware = requireAuditedAdminStepUp('TENANT_MUTATION');
        const req = buildAdminRequest({ adminAuthLevel: 'PASSWORD_TOTP', adminStepUpAt: undefined });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        await middleware(req, res as any, next);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
        expect(next).not.toHaveBeenCalled();
        expect(auditMocks.write).toHaveBeenCalledOnce();
        expect(auditMocks.loggerError).toHaveBeenCalledWith('Admin authorization denial audit failed', expect.objectContaining({
            action: 'TENANT_MUTATION', code: 'ADMIN_STEP_UP_REQUIRED', adminUserId: 'admin-1',
        }));
        expect(JSON.stringify(auditMocks.loggerError.mock.calls)).not.toContain('database unavailable');
    });

    it('does not invent an AdminAuditLog actor for unauthenticated denials', async () => {
        const middleware = requireAuditedAdminPermission('tenant.manage', 'TENANT_MUTATION');
        const req = createMockReq();
        const res = createMockRes();
        const { next } = createMockNext();

        await middleware(req, res as any, next);

        expect(res.statusCode).toBe(401);
        expect(auditMocks.write).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
    });

    it('rejects a password-only session at the audited mutation gate', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-15T12:10:00.000Z'));
        const middleware = requireAuditedAdminStepUp('TENANT_MUTATION');
        const req = buildAdminRequest({
            adminAuthLevel: 'PASSWORD',
            adminStepUpAt: new Date('2026-07-15T12:09:00.000Z'),
        });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        await middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
        expect(auditMocks.write).toHaveBeenCalledOnce();
        vi.useRealTimers();
    });
});

describe('requireAdminStepUp', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-15T12:10:00.000Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('returns 401 when the request has no authenticated admin context', () => {
        const middleware = requireAdminStepUp();
        const req = createMockReq();
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_AUTH_REQUIRED');
    });

    it('returns 401 when the admin session context is missing', () => {
        const middleware = requireAdminStepUp();
        const req = buildAdminRequest({ adminSessionId: undefined });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(401);
        expect(res.body.error.code).toBe('ADMIN_SESSION_REQUIRED');
    });

    it('blocks recovery sessions even if they have a session id', () => {
        const middleware = requireAdminStepUp();
        const req = buildAdminRequest({
            adminAuthLevel: 'RECOVERY',
            adminStepUpAt: new Date('2026-07-15T12:09:00.000Z'),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_RECOVERY_RESTRICTED');
    });

    it('requires a WebAuthn-backed step-up timestamp', () => {
        const middleware = requireAdminStepUp();
        const req = buildAdminRequest({
            adminAuthLevel: 'PASSWORD_TOTP',
            adminStepUpAt: undefined,
        });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    });

    it('rejects stale step-up timestamps older than 10 minutes by default', () => {
        const middleware = requireAdminStepUp();
        const req = buildAdminRequest({
            adminStepUpAt: new Date(Date.now() - DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS - 1),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    });

    it('accepts a fresh WebAuthn step-up within the default 10 minute window', () => {
        const middleware = requireAdminStepUp();
        const req = buildAdminRequest({
            adminStepUpAt: new Date(Date.now() - DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS + 1),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
    });

    it('rejects a fresh password-only session without a second factor', () => {
        const middleware = requireAdminStepUp();
        const req = buildAdminRequest({
            adminAuthLevel: 'PASSWORD',
            adminStepUpAt: new Date(Date.now() - DEFAULT_ADMIN_STEP_UP_MAX_AGE_MS + 1),
        });
        const res = createMiddlewareResponse();
        const { next } = createMockNext();

        middleware(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    });

    it('honors a tighter custom maxAge override', () => {
        const middleware = requireAdminStepUp({ maxAgeMs: 60_000 });
        const req = buildAdminRequest({
            adminStepUpAt: new Date(Date.now() - 60_001),
        });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
    });
});

describe('requireNonRecoveryAdminSession', () => {
    it('allows the safe admin profile endpoint for recovery sessions', () => {
        const middleware = requireNonRecoveryAdminSession;
        const req = createMockReq({ path: '/me', adminAuthLevel: 'RECOVERY' });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(200);
    });

    it('keeps every other admin endpoint blocked for recovery sessions', () => {
        const middleware = requireNonRecoveryAdminSession;
        const req = createMockReq({ path: '/dashboard', adminAuthLevel: 'RECOVERY' });
        const res = createMockRes();
        const { next } = createMockNext();

        middleware(req, res as any, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_RECOVERY_RESTRICTED');
    });
});
