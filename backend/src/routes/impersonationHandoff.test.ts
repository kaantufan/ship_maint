import express from 'express';
import http from 'http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    config: { nodeEnv: 'development', jwtSecret: 'test-secret-key-at-least-16-chars', appUrl: 'https://app.neryth.test' },
    activityCreate: vi.fn(),
}));
vi.mock('../config/database', () => ({ prisma: { activityLog: { create: mocks.activityCreate } } }));

vi.mock('../config', () => ({ config: mocks.config }));
vi.mock('../queues', () => ({ getRedisConnection: () => null }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import router from './impersonationHandoff';
import { issueImpersonationHandoff } from '../services/impersonationHandoffService';

const grant = {
    godAdminId: 'god-1',
    godSecurityVersion: 2,
    companyId: 'company-1',
    companyName: 'Acme',
    user: { id: 'user-1', email: 'admin@acme.test', name: 'Acme Admin', role: 'ADMIN', companyId: 'company-1' },
};
let server: http.Server | undefined;

async function start(host: { isAdminDomain?: boolean; tenantId?: string } = {}): Promise<string> {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.isAdminDomain = host.isAdminDomain;
        req.tenantId = host.tenantId;
        next();
    });
    app.use('/impersonation', router);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/impersonation/exchange`;
}

const exchange = (url: string, code: unknown) => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }),
});

type Body = { data: Record<string, unknown>; error: { code: string } };
const readJson = (res: globalThis.Response) => res.json() as Promise<Body>;

afterEach(async () => {
    mocks.activityCreate.mockReset();
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
});

describe('POST /auth/impersonation/exchange', () => {
    it('trades a code once for an impersonation token and refuses the replay', async () => {
        const url = await start();
        const { code } = await issueImpersonationHandoff(grant);

        const first = await exchange(url, code);
        expect(first.status).toBe(200);
        expect(first.headers.get('cache-control')).toBe('no-store');
        const body = await readJson(first);
        expect(body.data).toMatchObject({ user: grant.user, companyName: 'Acme', expiresIn: '15m' });
        expect(typeof body.data.token).toBe('string');

        const replay = await exchange(url, code);
        expect(replay.status).toBe(401);
        expect((await readJson(replay)).error.code).toBe('IMPERSONATION_HANDOFF_INVALID');
        // D-9: one tenant row, written when access actually starts, as Neryth support and without operator identifiers.
        expect(mocks.activityCreate).toHaveBeenCalledOnce();
        const row = mocks.activityCreate.mock.calls[0][0].data;
        expect(row).toMatchObject({
            companyId: 'company-1', userId: null, userNameSnapshot: 'Neryth support', ipAddress: null,
            eventCode: 'SUPPORT_ACCESS_STARTED', entityType: 'User', entityId: 'user-1', entityLabel: 'Acme Admin', outcome: 'SUCCESS',
        });
        expect(JSON.stringify(row)).not.toContain('god-1');
        expect(JSON.stringify(row)).not.toContain('127.0.0.1');
    });

    it('never mints a tenant token on the admin host', async () => {
        const url = await start({ isAdminDomain: true });
        const { code } = await issueImpersonationHandoff(grant);

        const res = await exchange(url, code);

        expect(res.status).toBe(403);
        expect((await readJson(res)).error.code).toBe('IMPERSONATION_WRONG_HOST');
        expect(mocks.activityCreate).not.toHaveBeenCalled();
    });

    it('rejects a code opened on another tenant host and leaves it spent', async () => {
        const url = await start({ tenantId: 'company-2' });
        const { code } = await issueImpersonationHandoff(grant);

        const res = await exchange(url, code);
        expect(res.status).toBe(403);
        expect((await readJson(res)).error.code).toBe('IMPERSONATION_TENANT_MISMATCH');
        expect((await exchange(url, code)).status).toBe(401);
        // Neither a refused nor an unknown code is reported to either tenant as access.
        expect(mocks.activityCreate).not.toHaveBeenCalled();
    });

    it('fails closed with 503 when the production handoff store is missing', async () => {
        const url = await start();
        mocks.config.nodeEnv = 'production';
        try {
            const res = await exchange(url, 'a'.repeat(43));
            expect(res.status).toBe(503);
            expect((await readJson(res)).error.code).toBe('IMPERSONATION_HANDOFF_UNAVAILABLE');
        } finally {
            mocks.config.nodeEnv = 'development';
        }
    });
});
