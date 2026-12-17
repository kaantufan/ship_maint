import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    prisma: { systemStatusEntry: { findMany: vi.fn(), updateMany: vi.fn() } },
    audit: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));

import router from './adminSystemStatus';

type RouteLayer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } };

function stack(method: string, path: string): Function[] {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer?.route) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry) => entry.handle);
}

/** Runs the whole route chain (permission gate, validators, handler) like Express would. */
async function run(method: string, path: string, overrides: Record<string, unknown> = {}, role = 'SUPER_ADMIN') {
    const req = createMockReq({
        method: method.toUpperCase(),
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role },
        adminSessionId: 'session-1',
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        requestId: 'request-1',
        ...overrides,
    } as Parameters<typeof createMockReq>[0]);
    const res = createMockRes();
    // The shared mock response has no send(); a 204 ends with it.
    (res as unknown as { send: () => unknown }).send = () => res;
    for (const handle of stack(method, path)) {
        let proceed = false;
        await handle(req, res, () => { proceed = true; });
        if (!proceed) break;
    }
    return res;
}

const fresh = new Date();
const entry = (key: string, patch: Record<string, unknown> = {}) => ({
    key, status: 'OK', detail: { parts: { api: 'OK' }, values: {} }, openedAt: null, lastSeenAt: null, lastOkAt: fresh, lastCheckedAt: fresh,
    occurrences: 0, reopenCount: 0, seenAt: null, seenById: 'admin-1', resolvedAt: null, emailedAt: null, ...patch,
});

describe('admin system status', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.prisma.systemStatusEntry.findMany.mockResolvedValue([entry('host-access', { status: 'FAIL', detail: { parts: { api: 'FAIL' }, values: {} } })]);
        mocks.prisma.systemStatusEntry.updateMany.mockResolvedValue({ count: 1 });
    });

    it.each([['SUPER_ADMIN', 200], ['PLATFORM_ADMIN', 200], ['PLATFORM_SUPPORT', 403]])('GET as %s answers %i', async (role, status) => {
        const res = await run('get', '/', {}, role);
        expect(res.statusCode).toBe(status);
        if (status === 403) expect(mocks.prisma.systemStatusEntry.findMany).not.toHaveBeenCalled();
    });

    it('answers 401 without an admin user', async () => {
        expect((await run('get', '/', { adminUser: undefined })).statusCode).toBe(401);
    });

    it('returns names, levels, counters and timestamps only: no tenant, e-mail, actor or raw message', async () => {
        const res = await run('get', '/');
        const data = res.body.data;
        expect(data.overall).toBe('FAIL');
        expect(data.unseen).toBe(1);
        expect(data.checks.find((check: { key: string }) => check.key === 'host-access')).toMatchObject({ status: 'FAIL', parts: { api: 'FAIL' }, group: 'app' });
        const keys = new Set(Object.keys(data.checks[0]));
        expect([...keys].sort()).toEqual([
            'group', 'key', 'lastCheckedAt', 'lastOkAt', 'lastSeenAt', 'occurrences', 'openedAt', 'parts', 'reopenCount', 'resolvedAt', 'seenAt', 'stale', 'status', 'values',
        ]);
        const text = JSON.stringify(res.body);
        for (const forbidden of ['companyId', 'tenant', 'seenById', 'admin-1', 'message', '@']) expect(text).not.toContain(forbidden);
    });

    it('reports query failures without leaking details', async () => {
        mocks.prisma.systemStatusEntry.findMany.mockRejectedValue(new Error('relation "system_status_entries" does not exist'));
        const res = await run('get', '/');
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({ error: { code: 'SYSTEM_STATUS_QUERY_FAILED', message: 'System status could not be loaded.' } });
    });

    it('marks the given keys as seen and audits the read-only action', async () => {
        const res = await run('post', '/seen', { body: { keys: ['host-access'] } });
        expect(res.statusCode).toBe(204);
        expect(mocks.prisma.systemStatusEntry.updateMany.mock.calls[0][0].where).toMatchObject({ key: { in: ['host-access'] } });
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'SYSTEM_STATUS_SEEN',
            actor: expect.objectContaining({ id: 'admin-1', role: 'SUPER_ADMIN' }),
            target: expect.objectContaining({ metadata: { keys: ['host-access'], changed: 1 } }),
        }));
    });

    it('marks every unseen entry when no keys are given', async () => {
        expect((await run('post', '/seen', { body: {} })).statusCode).toBe(204);
        expect(mocks.prisma.systemStatusEntry.updateMany.mock.calls[0][0].where).toEqual({ status: { not: 'OK' }, seenAt: null });
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ target: expect.objectContaining({ metadata: { keys: 'all', changed: 1 } }) }));
    });

    it.each([
        ['an unknown key', { keys: ['error-abcdef123456'] }],
        ['a non-array', { keys: 'host-access' }],
        ['a non-string', { keys: [5] }],
        ['more than 50 keys', { keys: Array.from({ length: 51 }, () => 'host-access') }],
    ])('rejects %s with 400 and writes nothing', async (_label, payload) => {
        const res = await run('post', '/seen', { body: payload });
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_SYSTEM_STATUS_REQUEST');
        expect(mocks.prisma.systemStatusEntry.updateMany).not.toHaveBeenCalled();
    });

    it('denies the support role on seen', async () => {
        expect((await run('post', '/seen', { body: {} }, 'PLATFORM_SUPPORT')).statusCode).toBe(403);
        expect(mocks.prisma.systemStatusEntry.updateMany).not.toHaveBeenCalled();
    });

    it('still answers when the audit cannot be written, and logs the gap', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit store down'));
        expect((await run('post', '/seen', { body: {} })).statusCode).toBe(204);
        expect(mocks.logger.error).toHaveBeenCalledWith('Admin system-status audit failed', expect.any(Object));
    });

    it('reports update failures without leaking details', async () => {
        mocks.prisma.systemStatusEntry.updateMany.mockRejectedValue(new Error('db down'));
        const res = await run('post', '/seen', { body: {} });
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('SYSTEM_STATUS_UPDATE_FAILED');
    });
});
