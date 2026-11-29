import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Real operator middleware end to end (authenticateAdmin, requireNonRecoveryAdminSession,
 * requireAdminBootstrapEnrollment, then the route permission). Each case answers with a
 * code that only one layer produces, so removing any single layer fails a test here.
 */
const secrets = vi.hoisted(() => {
    const admin = 'admin-secret-for-operator-session-tests-0123456789';
    process.env.JWT_SECRET = 'tenant-secret-for-operator-session-tests-0123456789';
    process.env.ADMIN_JWT_SECRET = admin;
    return { admin };
});

const db = vi.hoisted(() => {
    const future = new Date(Date.now() + 60 * 60 * 1000);
    const state = { role: 'SUPER_ADMIN', authLevel: 'PASSWORD_TOTP', recoveryCodes: 16, totpEnabled: true, stepUpAt: null as Date | null };
    return {
        state,
        adminSession: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
                id: where.id, adminUserId: 'admin-1', authLevel: state.authLevel, revokedAt: null,
                idleExpiresAt: future, absoluteExpiresAt: future, stepUpAt: state.stepUpAt,
            })),
        },
        adminUser: {
            findUnique: vi.fn(async () => ({ id: 'admin-1', email: 'op@example.invalid', name: 'Operator', role: state.role, isActive: true, securityVersion: 1 })),
            findFirst: vi.fn(async () => ({ totpEnabled: state.totpEnabled, totpSecret: state.totpEnabled ? 'enc:v1:secret' : null })),
        },
        adminRecoveryCode: { count: vi.fn(async () => state.recoveryCodes) },
        errorTrackingLog: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null), aggregate: vi.fn() },
        supportThread: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
        feedback: { count: vi.fn(async () => 0) },
        company: { findMany: vi.fn(async () => []) },
        adminAuditLog: { create: vi.fn(async (_args: { data: { action: string; result?: unknown } }) => ({ id: 'audit-1' })) },
        tx: {
            feedback: {
                findFirst: vi.fn(async () => ({ id: '11111111-1111-4111-8111-111111111111', companyId: 'company-1', userId: 'user-1', status: 'NEW' })),
                updateMany: vi.fn(async () => ({ count: 1 })),
            },
            adminAuditLog: { create: vi.fn(async (_args: { data: { action: string; result?: unknown } }) => ({ id: 'audit-2' })) },
        },
        $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(db.tx)),
        $queryRaw: vi.fn(async () => []),
    };
});

vi.mock('../config/database', () => ({ prisma: db }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import apiRouter from './index';

const ID = '11111111-1111-4111-8111-111111111111';
const ERROR_ENDPOINTS = ['/api/v1/admin/errors/summary', '/api/v1/admin/errors/groups', `/api/v1/admin/errors/${ID}`];
// The detailed health route carries the release and queue state; it is read with the error summary.
const HEALTH_ENDPOINT = '/api/health/detailed';
const SECURITY_READ_ENDPOINTS = [...ERROR_ENDPOINTS, HEALTH_ENDPOINT];
const ALL_ENDPOINTS = [...SECURITY_READ_ENDPOINTS, '/api/v1/admin/support/summary'];

function adminToken(authLevel: string) {
    return jwt.sign(
        { type: 'admin', adminId: 'admin-1', sid: 'session-1', securityVersion: 1, authLevel },
        secrets.admin,
        { algorithm: 'HS256', issuer: 'neryth-admin', audience: 'neryth-admin-api', expiresIn: '5m' },
    );
}

let baseUrl = '';
beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api', apiRouter);
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return () => new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(db.state, { role: 'SUPER_ADMIN', authLevel: 'PASSWORD_TOTP', recoveryCodes: 16, totpEnabled: true, stepUpAt: null });
});

async function call(path: string, token?: string, method = 'GET', payload?: unknown) {
    const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    if (response.status === 204) return { status: 204, body: {} as { error?: string | { code?: string } } };
    return { status: response.status, body: await response.json() as { error?: string | { code?: string } } };
}

const code = (body: { error?: string | { code?: string } }) => (typeof body.error === 'object' ? body.error.code : body.error);

describe('operator inbox and error reports behind the real operator middleware', () => {
    it.each(ALL_ENDPOINTS)('no token is rejected by authenticateAdmin itself (%s)', async (path) => {
        const { status, body } = await call(path);
        expect(status).toBe(401);
        // The route permission gate would answer ADMIN_AUTH_REQUIRED; this text comes only from the mount guard.
        expect(code(body)).toBe('No token provided');
    });

    it.each(ALL_ENDPOINTS)('a recovery-code session is stopped by requireNonRecoveryAdminSession (%s)', async (path) => {
        db.state.authLevel = 'RECOVERY';
        const { status, body } = await call(path, adminToken('RECOVERY'));
        expect(status).toBe(403);
        expect(code(body)).toBe('ADMIN_RECOVERY_RESTRICTED');
    });

    it.each(ALL_ENDPOINTS)('a password-only session is stopped by the bootstrap enrollment guard (%s)', async (path) => {
        db.state.authLevel = 'PASSWORD';
        const { status, body } = await call(path, adminToken('PASSWORD'));
        expect(status).toBe(403);
        expect(code(body)).toBe('ADMIN_MFA_ENROLLMENT_REQUIRED');
    });

    it('an authenticator session without the full recovery-code set is stopped too', async () => {
        db.state.recoveryCodes = 3;
        const { status, body } = await call('/api/v1/admin/errors/summary', adminToken('PASSWORD_TOTP'));
        expect(status).toBe(403);
        expect(code(body)).toBe('ADMIN_MFA_ENROLLMENT_REQUIRED');
    });

    it.each(SECURITY_READ_ENDPOINTS)('a fully enrolled PLATFORM_SUPPORT session is refused by the route permission (%s)', async (path) => {
        db.state.role = 'PLATFORM_SUPPORT';
        const { status, body } = await call(path, adminToken('PASSWORD_TOTP'));
        expect(status).toBe(403);
        expect(code(body)).toBe('ADMIN_PERMISSION_DENIED');
        expect(db.errorTrackingLog.groupBy).not.toHaveBeenCalled();
        expect(db.errorTrackingLog.findFirst).not.toHaveBeenCalled();
        expect(db.$queryRaw).not.toHaveBeenCalled();
    });

    it('PLATFORM_SUPPORT reads the support summary scoped to its own assignments, without the feedback count', async () => {
        db.state.role = 'PLATFORM_SUPPORT';
        const { status, body } = await call('/api/v1/admin/support/summary', adminToken('PASSWORD_TOTP'));
        expect(status).toBe(200);
        expect(body).toEqual({ data: { openThreads: 0, unreadThreads: 0, newFeedback: null } });
        for (const [args] of db.supportThread.count.mock.calls as unknown as Array<[{ where: Record<string, unknown> }]>) {
            expect(args.where.assignedAdminId).toBe('admin-1');
        }
        expect(db.feedback.count).not.toHaveBeenCalled();
    });

    it('a fully enrolled SUPER_ADMIN passes every layer', async () => {
        db.state.authLevel = 'PASSWORD_WEBAUTHN';
        for (const path of ['/api/v1/admin/errors/summary', '/api/v1/admin/errors/groups', '/api/v1/admin/support/summary']) {
            expect((await call(path, adminToken('PASSWORD_WEBAUTHN'))).status).toBe(200);
        }
        expect((await call(`/api/v1/admin/errors/${ID}`, adminToken('PASSWORD_WEBAUTHN'))).status).toBe(404);
    });

    it.each(['SUPER_ADMIN', 'PLATFORM_ADMIN'])('a fully enrolled %s reads the detailed health with the release', async (role) => {
        db.state.role = role;
        const { status, body } = await call(HEALTH_ENDPOINT, adminToken('PASSWORD_TOTP'));
        expect(status).toBe(200);
        expect(body).toMatchObject({ status: 'ok', release: { sha: null, builtAt: null }, database: { status: 'ok' } });
    });
});

describe('feedback status change behind the real permission and step-up chain', () => {
    const feedbackPath = `/api/v1/admin/support/feedback/${ID}`;
    const audited = (action: string) => [...db.adminAuditLog.create.mock.calls, ...db.tx.adminAuditLog.create.mock.calls]
        .map(([args]) => args.data)
        .filter((data) => data.action === action);

    it('a session without a fresh step-up is refused with the step-up code, and the denial is audited', async () => {
        const { status, body } = await call(feedbackPath, adminToken('PASSWORD_TOTP'), 'PATCH', { status: 'RESOLVED' });
        expect(status).toBe(403);
        expect(code(body)).toBe('ADMIN_STEP_UP_REQUIRED');
        expect(audited('FEEDBACK_UPDATE')).toEqual([expect.objectContaining({ result: { outcome: 'denied', code: 'ADMIN_STEP_UP_REQUIRED' } })]);
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('a stepped-up PLATFORM_SUPPORT session is denied by the handler and the denial is audited', async () => {
        Object.assign(db.state, { role: 'PLATFORM_SUPPORT', stepUpAt: new Date() });
        const { status, body } = await call(feedbackPath, adminToken('PASSWORD_TOTP'), 'PATCH', { status: 'RESOLVED' });
        expect(status).toBe(403);
        expect(code(body)).toBe('ADMIN_PERMISSION_DENIED');
        expect(audited('FEEDBACK_UPDATE')).toEqual([expect.objectContaining({ result: { outcome: 'denied', code: 'ADMIN_PERMISSION_DENIED' } })]);
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('a stepped-up SUPER_ADMIN changes the status, audited in the same transaction', async () => {
        db.state.stepUpAt = new Date();
        const { status } = await call(feedbackPath, adminToken('PASSWORD_TOTP'), 'PATCH', { status: 'RESOLVED' });
        expect(status).toBe(204);
        expect(db.tx.feedback.updateMany).toHaveBeenCalledWith({ where: { id: ID, companyId: 'company-1' }, data: { status: 'RESOLVED' } });
        expect(db.tx.adminAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'FEEDBACK_UPDATE' }) }));
    });
});
