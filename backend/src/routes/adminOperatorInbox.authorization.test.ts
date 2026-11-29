import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Real authenticateAdmin: the secrets must exist before the config module loads.
const secrets = vi.hoisted(() => {
    const tenant = 'tenant-secret-for-operator-inbox-tests-0123456789';
    const admin = 'admin-secret-for-operator-inbox-tests-0123456789';
    process.env.JWT_SECRET = tenant;
    process.env.ADMIN_JWT_SECRET = admin;
    return { tenant, admin };
});

const db = vi.hoisted(() => {
    const untouched = () => vi.fn(() => { throw new Error('operator data must not be read'); });
    return {
        errorTrackingLog: { groupBy: untouched(), findMany: untouched(), findFirst: untouched(), aggregate: untouched() },
        supportThread: { count: untouched(), findMany: untouched() },
        feedback: { count: untouched(), findMany: untouched(), findFirst: untouched() },
        adminUser: { findUnique: untouched() },
        adminSession: { findUnique: untouched(), findFirst: untouched() },
        $transaction: untouched(),
        $queryRaw: untouched(),
    };
});

vi.mock('../config/database', () => ({ prisma: db }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import apiRouter from './index';

const ID = '11111111-1111-4111-8111-111111111111';
const ENDPOINTS: Array<[string, string]> = [
    ['GET', '/api/v1/admin/errors/summary'],
    ['GET', '/api/v1/admin/errors/groups'],
    ['GET', `/api/v1/admin/errors/${ID}`],
    ['GET', '/api/admin/errors/groups'],
    ['GET', '/api/v1/admin/support/summary'],
    ['GET', '/api/v1/admin/support/threads'],
    ['PATCH', `/api/v1/admin/support/feedback/${ID}`],
    ['GET', '/api/v1/admin/analytics/feedback?status=NEW'],
    ['GET', '/api/health/detailed'],
];

function tenantToken(role: string, secret = secrets.tenant, extra: Record<string, unknown> = {}) {
    return jwt.sign({ userId: 'user-1', companyId: 'company-1', role, type: 'access', ...extra }, secret, { algorithm: 'HS256', expiresIn: '5m' });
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

async function call(method: string, path: string, token?: string) {
    const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: method === 'PATCH' ? JSON.stringify({ status: 'RESOLVED' }) : undefined,
    });
    return response.status;
}

describe('operator inbox, error reports and release identity are operator-only', () => {
    it.each(ENDPOINTS)('rejects an unauthenticated %s %s', async (method, path) => {
        expect(await call(method, path)).toBe(401);
    });

    it.each(['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'])('rejects a tenant %s session on every new endpoint', async (role) => {
        for (const [method, path] of ENDPOINTS) {
            expect(await call(method, path, tenantToken(role))).toBe(401);
        }
    });

    it('rejects a tenant-shaped token even when it is signed with the admin secret', async () => {
        const forged = tenantToken('ADMIN', secrets.admin, {});
        const forgedWithClaims = jwt.sign(
            { userId: 'user-1', companyId: 'company-1', role: 'ADMIN', type: 'access' },
            secrets.admin,
            { algorithm: 'HS256', issuer: 'neryth-admin', audience: 'neryth-admin-api', expiresIn: '5m' },
        );
        for (const [method, path] of ENDPOINTS) {
            expect(await call(method, path, forged)).toBe(401);
            expect(await call(method, path, forgedWithClaims)).toBe(401);
        }
    });

    it('never touched operator data while rejecting', () => {
        for (const model of [db.errorTrackingLog, db.supportThread, db.feedback]) {
            for (const fn of Object.values(model)) expect(fn).not.toHaveBeenCalled();
        }
        expect(db.$queryRaw).not.toHaveBeenCalled();
    });
});
