import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    prisma: {
        errorTrackingLog: {
            groupBy: vi.fn(),
            findMany: vi.fn(),
            findFirst: vi.fn(),
            aggregate: vi.fn(),
        },
        company: { findMany: vi.fn() },
        user: { findUnique: vi.fn() },
    },
    audit: vi.fn(),
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));

import router from './adminErrors';
import { sanitizeErrorText } from '../utils/errorTextRedaction';

const RELEASE = 'a'.repeat(40);
const XSS_MESSAGE = '<img src=x onerror=alert(1)> failed for owner@acme.test';
const XSS_STACK = 'Error: boom\n    at javascript:alert(document.cookie) (https://app.neryth.test/assets/app.js?token=secret-token&v=3:1:2)';

type RouteLayer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } };

function stack(method: string, path: string): Function[] {
    const layer = (router as unknown as { stack: RouteLayer[] }).stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer?.route) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry) => entry.handle);
}

/** Runs the whole route chain (permission gate, validators, handler) like Express would. */
async function run(method: string, path: string, overrides: Record<string, unknown> = {}) {
    const req = createMockReq({
        method: method.toUpperCase(),
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN' },
        adminSessionId: 'session-1',
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        requestId: 'request-1',
        ...overrides,
    } as Parameters<typeof createMockReq>[0]);
    const res = createMockRes();
    for (const handle of stack(method, path)) {
        let proceed = false;
        await handle(req, res, () => { proceed = true; });
        if (!proceed) break;
    }
    return res;
}

describe('sanitizeErrorText', () => {
    it('redacts token-like query values in every URL, masks e-mails and truncates', () => {
        const text = sanitizeErrorText(XSS_STACK, 5000)!;
        expect(text).toContain('token=[REDACTED]');
        expect(text).toContain('v=3:1:2');
        expect(text).not.toContain('secret-token');
        expect(sanitizeErrorText(XSS_MESSAGE, 500)).toBe('<img src=x onerror=alert(1)> failed for [email]');
        expect(sanitizeErrorText('x'.repeat(20), 10)).toBe(`${'x'.repeat(10)}…`);
        expect(sanitizeErrorText(null, 10)).toBeNull();
        expect(sanitizeErrorText('', 10)).toBeNull();
    });

    const JWT_SAMPLE = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJlLXZhbHVl';
    const OPAQUE = 'a3f9c1d27b8e4f6091ab2c3d4e5f60718293a4b5c6d7e8f9';
    // [label, input, expected output]
    const cases: Array<[string, string, string]> = [
        // Already handled before this change; must keep working.
        ['query token', 'GET /reset?token=abc123&lang=tr', 'GET /reset?token=[REDACTED]&lang=tr'],
        ['camelCase query', 'GET /x?accessToken=abc&inviteToken=def&page=2', 'GET /x?accessToken=[REDACTED]&inviteToken=[REDACTED]&page=2'],
        ['&amp; split', '/a?x=1&amp;jwt=abc', '/a?x=1&amp;jwt=[REDACTED]'],
        ['valued fragment', 'https://app.neryth.test/impersonate#code=one-time-code', 'https://app.neryth.test/impersonate#[REDACTED]'],
        ['plain e-mail', 'failed for owner@acme.test', 'failed for [email]'],
        ['%40 e-mail', 'user owner%40acme.test failed', 'user [email] failed'],
        ['issue number stays', 'Issue #42 at app.js:1:2', 'Issue #42 at app.js:1:2'],
        ['asset version stays', 'at https://app.neryth.test/app.js?v=3:1:2', 'at https://app.neryth.test/app.js?v=3:1:2'],
        ['scoped package stays', 'at node_modules/@sentry/react/index.js', 'at node_modules/@sentry/react/index.js'],
        ['package version stays', 'react@18.3.1 failed', 'react@18.3.1 failed'],
        ['uuid path stays', '/api/v1/work-orders/11111111-1111-4111-8111-111111111111', '/api/v1/work-orders/11111111-1111-4111-8111-111111111111'],
        // New shapes.
        ['bare JWT', `token was ${JWT_SAMPLE} expired`, 'token was [REDACTED] expired'],
        ['Authorization header', `Authorization: Bearer ${JWT_SAMPLE}`, 'Authorization: [REDACTED] [REDACTED]'],
        ['bearer alone', 'sent Bearer abcdefgh12345678 upstream', 'sent Bearer [REDACTED] upstream'],
        ['JSON token', '{"token":"abc123","page":2}', '{"token":"[REDACTED]","page":2}'],
        ['JSON password', '{"password": "hunter22"}', '{"password": "[REDACTED]"}'],
        ['JSON secret', "{'secret':'s3cr3t'}", "{'secret':'[REDACTED]'}"],
        ['Prisma argument dump', 'Invalid `prisma.user.update()` invocation: data: { passwordHash: "$2b$10$abcdef", name: "Ada" }', 'Invalid `prisma.user.update()` invocation: data: { passwordHash: "[REDACTED]", name: "Ada" }'],
        ['opaque path segment', `GET /invite/${OPAQUE}/accept`, 'GET /invite/[REDACTED]/accept'],
        ['fragment without =', 'https://app.neryth.test/verify#abcdef', 'https://app.neryth.test/verify#[REDACTED]'],
        ['?pass=', '/login?user=a&pass=hunter2', '/login?user=a&pass=[REDACTED]'],
        ['?pwd=', '/login?pwd=hunter2', '/login?pwd=[REDACTED]'],
        ['%2540 e-mail', 'invite owner%2540acme.test failed', 'invite [email] failed'],
        ['fullwidth at', 'mail owner＠acme.test bounced', 'mail [email] bounced'],
        ['&#64; e-mail', 'mail owner&#64;acme.test bounced', 'mail [email] bounced'],
        ['IDN domain', 'mail ali@şirket.com.tr bounced', 'mail [email] bounced'],
        ['localhost', 'mail root@localhost bounced', 'mail [email] bounced'],
        ['bidi override', 'file ‮txt.exe‬ and ⁦x⁩', 'file txt.exe and x'],
        ['C0 and C1 controls', 'a\u0000b\u0007c\u001Bd\u0085e\re', 'abcdee'],
        ['tab and newline stay', 'line 1\n\tline 2', 'line 1\n\tline 2'],
    ];

    it.each(cases)('%s', (_label, input, expected) => {
        expect(sanitizeErrorText(input, 5000)).toBe(expected);
    });

    it('stays fast on long hostile input', () => {
        const started = Date.now();
        for (const filler of ['a', '-', 'tokena', 'x@', '/a']) sanitizeErrorText(filler.repeat(20_000), 5000);
        expect(Date.now() - started).toBeLessThan(2000);
    });

    it('returns null when only control characters were present', () => {
        expect(sanitizeErrorText('‮\u0000', 10)).toBeNull();
    });
});

describe('admin error reports', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.prisma.company.findMany.mockResolvedValue([{ id: 'company-1', name: 'Acme Marine' }]);
        mocks.prisma.user.findUnique.mockResolvedValue({ id: 'user-1', name: 'Deck Officer' });
    });

    it('keeps the support role out of every error-report read', async () => {
        for (const path of ['/summary', '/groups', '/:id']) {
            const res = await run('get', path, {
                adminUser: { id: 'admin-2', email: 'support@example.invalid', name: 'Support', role: 'PLATFORM_SUPPORT' },
                params: { id: '11111111-1111-4111-8111-111111111111' },
            });
            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
        }
        expect(mocks.prisma.errorTrackingLog.groupBy).not.toHaveBeenCalled();
        expect(mocks.prisma.errorTrackingLog.findFirst).not.toHaveBeenCalled();
    });

    it('rejects a request without an admin principal', async () => {
        const res = await run('get', '/groups', { adminUser: undefined });
        expect(res.statusCode).toBe(401);
    });

    it('bounds the page size and the period', async () => {
        expect((await run('get', '/groups', { query: { limit: '101' } })).statusCode).toBe(400);
        expect((await run('get', '/groups', { query: { days: '31' } })).statusCode).toBe(400);
        expect((await run('get', '/groups', { query: { source: 'LOGIN_FAILED' } })).statusCode).toBe(400);
        // Mixed browser+server grouping is gone: a browser row could otherwise pose as a server group sample.
        expect((await run('get', '/groups', { query: { source: 'all' } })).statusCode).toBe(400);
        expect((await run('get', '/:id', { params: { id: 'not-a-uuid' } })).statusCode).toBe(400);
        expect(mocks.prisma.errorTrackingLog.groupBy).not.toHaveBeenCalled();

        mocks.prisma.errorTrackingLog.groupBy.mockResolvedValue([]);
        const res = await run('get', '/groups', { query: { limit: '100', days: '30' } });
        expect(res.statusCode).toBe(200);
        expect(mocks.prisma.errorTrackingLog.groupBy).toHaveBeenCalledWith(expect.objectContaining({ take: 100 }));
        expect(res.body.data).toEqual([]);
        // Default source is server errors only.
        expect(mocks.prisma.errorTrackingLog.groupBy.mock.calls[0][0].where.AND[0]).toEqual({ type: 'SERVER_ERROR', method: { not: null } });
    });

    it('groups reports with counts, tenants, users and release, sanitized, and audits the read', async () => {
        const firstSeen = new Date('2026-11-20T10:00:00.000Z');
        const lastSeen = new Date('2026-11-29T10:00:00.000Z');
        mocks.prisma.errorTrackingLog.groupBy
            .mockResolvedValueOnce([{ type: 'FRONTEND_ERROR', message: XSS_MESSAGE, _count: { _all: 7 }, _min: { createdAt: firstSeen }, _max: { createdAt: lastSeen } }])
            .mockResolvedValueOnce([{ type: 'FRONTEND_ERROR', message: XSS_MESSAGE, companyId: 'company-1' }])
            .mockResolvedValueOnce([
                { type: 'FRONTEND_ERROR', message: XSS_MESSAGE, userId: 'user-1' },
                { type: 'FRONTEND_ERROR', message: XSS_MESSAGE, userId: 'user-2' },
            ]);
        mocks.prisma.errorTrackingLog.findFirst.mockResolvedValue(
            { id: 'error-1', type: 'FRONTEND_ERROR', message: XSS_MESSAGE, severity: 'error', metadata: { release: RELEASE } },
        );

        const res = await run('get', '/groups', { query: { source: 'browser', days: '7' } });

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([{
            id: 'error-1',
            type: 'FRONTEND_ERROR',
            severity: 'error',
            message: '<img src=x onerror=alert(1)> failed for [email]',
            count: 7,
            firstSeen,
            lastSeen,
            source: 'browser',
            release: RELEASE,
            releaseSource: 'client',
            tenantCount: 1,
            tenants: [{ id: 'company-1', name: 'Acme Marine' }],
            userCount: 2,
        }]);
        // Browser reports are the method-less rows; the period is applied to every query.
        expect(mocks.prisma.errorTrackingLog.groupBy.mock.calls[0][0].where.AND[0]).toEqual({ method: null });
        // The latest row per group is one bounded, ordered lookup, never an in-memory distinct.
        expect(mocks.prisma.errorTrackingLog.findFirst).toHaveBeenCalledTimes(1);
        expect(mocks.prisma.errorTrackingLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { createdAt: 'desc' } }));
        expect(mocks.prisma.errorTrackingLog.findMany).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ERROR_REPORT_GROUPS_VIEW',
            actor: expect.objectContaining({ id: 'admin-1', role: 'SUPER_ADMIN' }),
            sessionId: 'session-1',
            target: expect.objectContaining({ metadata: { source: 'browser', days: 7, limit: 50, groupCount: 1 } }),
        }));
    });

    it('still answers when the read audit cannot be written, and logs the gap', async () => {
        mocks.prisma.errorTrackingLog.groupBy.mockResolvedValue([]);
        mocks.audit.mockRejectedValueOnce(new Error('audit store down'));

        const res = await run('get', '/groups');

        expect(res.statusCode).toBe(200);
        expect(mocks.logger.error).toHaveBeenCalledWith('Admin error-report read audit failed', expect.objectContaining({ action: 'ERROR_REPORT_GROUPS_VIEW' }));
    });

    it('returns a sanitized detail with allowlisted context only, and audits it against the tenant', async () => {
        const createdAt = new Date('2026-11-29T10:00:00.000Z');
        mocks.prisma.errorTrackingLog.findFirst.mockResolvedValue({
            id: 'error-1', type: 'FRONTEND_ERROR', severity: 'error', message: XSS_MESSAGE, stackTrace: XSS_STACK,
            endpoint: '/reset?token=abc', method: null, statusCode: null, companyId: 'company-1', userId: 'user-1',
            userAgent: 'Mozilla/5.0', createdAt,
            metadata: {
                release: RELEASE,
                url: 'https://app.neryth.test/reset?token=abc&tab=1',
                componentStack: '\n    at <a href="javascript:alert(1)">',
                attemptedEmail: 'victim@acme.test',
                ipAddress: '203.0.113.9',
            },
        });
        mocks.prisma.errorTrackingLog.aggregate.mockResolvedValue({ _count: { _all: 3 }, _min: { createdAt }, _max: { createdAt } });
        mocks.prisma.errorTrackingLog.findMany.mockResolvedValue([
            { id: 'error-1', createdAt, companyId: 'company-1', endpoint: '/a?code=123', statusCode: null, metadata: { release: 'not-a-sha' } },
        ]);

        const res = await run('get', '/:id', { params: { id: '11111111-1111-4111-8111-111111111111' } });

        expect(res.statusCode).toBe(200);
        const data = res.body.data;
        expect(data.message).toBe('<img src=x onerror=alert(1)> failed for [email]');
        expect(data.stackTrace).not.toContain('secret-token');
        expect(data.endpoint).toBe('/reset?token=[REDACTED]');
        expect(data.context).toEqual({
            url: 'https://app.neryth.test/reset?token=[REDACTED]&tab=1',
            componentStack: '\n    at <a href="javascript:alert(1)">',
            errorCode: null,
            requestId: null,
        });
        expect(JSON.stringify(data)).not.toContain('victim@acme.test');
        expect(JSON.stringify(data)).not.toContain('203.0.113.9');
        expect(data.release).toBe(RELEASE);
        expect(data.source).toBe('browser');
        expect(data.releaseSource).toBe('client');
        // The group of a browser row is browser rows only, never server rows with the same type and message.
        expect(mocks.prisma.errorTrackingLog.aggregate.mock.calls[0][0].where).toEqual({ AND: [{ method: null }, { type: 'FRONTEND_ERROR', message: XSS_MESSAGE }] });
        expect(mocks.prisma.errorTrackingLog.findMany.mock.calls[0][0].where).toEqual({ AND: [{ method: null }, { type: 'FRONTEND_ERROR', message: XSS_MESSAGE }] });
        expect(data.company).toEqual({ id: 'company-1', name: 'Acme Marine' });
        expect(data.user).toEqual({ id: 'user-1', name: 'Deck Officer' });
        expect(data.stats.count).toBe(3);
        expect(data.occurrences).toEqual([{ id: 'error-1', createdAt, company: { id: 'company-1', name: 'Acme Marine' }, endpoint: '/a?code=[REDACTED]', statusCode: null, release: null }]);
        // Only browser and server rows are reachable, never login failures by id.
        expect(mocks.prisma.errorTrackingLog.findFirst.mock.calls[0][0].where.AND[1]).toEqual({ OR: [{ type: 'SERVER_ERROR', method: { not: null } }, { method: null }] });
        expect(mocks.prisma.errorTrackingLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 20 }));
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ERROR_REPORT_VIEW',
            target: expect.objectContaining({ companyId: 'company-1', metadata: { errorReportId: 'error-1' } }),
        }));
    });

    it('answers 404 for a row outside the browser/server scope', async () => {
        mocks.prisma.errorTrackingLog.findFirst.mockResolvedValue(null);
        const res = await run('get', '/:id', { params: { id: '11111111-1111-4111-8111-111111111111' } });
        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('ERROR_REPORT_NOT_FOUND');
        expect(mocks.audit).not.toHaveBeenCalled();
    });

    it('counts server groups of the last 24 hours only, cached per process for a minute', async () => {
        const base = Date.parse('2026-11-29T10:00:00.000Z');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(base);
        mocks.prisma.errorTrackingLog.groupBy
            .mockResolvedValueOnce([{ type: 'SERVER_ERROR', message: 'a' }, { type: 'SERVER_ERROR', message: 'b' }])
            .mockResolvedValueOnce([{ type: 'SERVER_ERROR', message: 'a' }]);
        try {
            const first = await run('get', '/summary');
            expect(first.body.data).toEqual({ serverGroups24h: 2, capped: false });
            const where = mocks.prisma.errorTrackingLog.groupBy.mock.calls[0][0].where;
            // Server rows only (browser junk cannot inflate it), over 24 hours, never 30 days.
            expect(where).toEqual({ AND: [{ type: 'SERVER_ERROR', method: { not: null } }, { createdAt: { gte: new Date(base - 24 * 60 * 60 * 1000) } }] });

            clock.mockReturnValue(base + 30_000);
            expect((await run('get', '/summary')).body.data.serverGroups24h).toBe(2);
            expect(mocks.prisma.errorTrackingLog.groupBy).toHaveBeenCalledTimes(1);

            clock.mockReturnValue(base + 61_000);
            expect((await run('get', '/summary')).body.data.serverGroups24h).toBe(1);
            expect(mocks.prisma.errorTrackingLog.groupBy).toHaveBeenCalledTimes(2);
            expect(mocks.audit).not.toHaveBeenCalled();
        } finally {
            clock.mockRestore();
        }
    });

    it('reports query failures without leaking details', async () => {
        // Past the summary cache of the previous test.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-01-01T00:00:00.000Z'));
        mocks.prisma.errorTrackingLog.groupBy.mockRejectedValue(new Error('db down'));
        mocks.prisma.errorTrackingLog.findFirst.mockRejectedValue(new Error('db down'));
        expect((await run('get', '/summary')).body.error.code).toBe('ERROR_REPORT_SUMMARY_FAILED');
        expect((await run('get', '/groups')).body.error.code).toBe('ERROR_REPORT_QUERY_FAILED');
        const detail = await run('get', '/:id', { params: { id: '11111111-1111-4111-8111-111111111111' } });
        expect(detail.statusCode).toBe(500);
        expect(detail.body.error.code).toBe('ERROR_REPORT_QUERY_FAILED');
        clock.mockRestore();
    });
});

/** Evaluates the Prisma where shapes these routes build, so scopes are checked against real rows. */
type Row = { id: string; type: string; message: string; method: string | null; companyId: string | null; userId: string | null; createdAt: Date };
type WhereNode = Record<string, unknown>;
function matches(row: Row, where: WhereNode): boolean {
    return Object.entries(where).every(([key, condition]) => {
        if (key === 'AND') return (condition as WhereNode[]).every((part) => matches(row, part));
        if (key === 'OR') return (condition as WhereNode[]).some((part) => matches(row, part));
        const value = row[key as keyof Row];
        if (condition === null) return value === null;
        if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
            const ops = condition as { not?: unknown; gte?: Date };
            if ('not' in ops) return value !== ops.not;
            if (ops.gte) return (value as Date) >= ops.gte;
        }
        return value === condition;
    });
}

describe('error-report scopes against rows that share a type and message', () => {
    const now = new Date();
    const rows: Row[] = [
        { id: 'server-1', type: 'SERVER_ERROR', message: 'boom', method: 'GET', companyId: 'company-1', userId: 'user-1', createdAt: now },
        { id: 'browser-fake-server', type: 'SERVER_ERROR', message: 'boom', method: null, companyId: null, userId: null, createdAt: now },
        { id: 'not-found', type: 'NOT_FOUND', message: 'boom', method: 'GET', companyId: 'company-1', userId: 'user-1', createdAt: now },
        { id: 'login-failed', type: 'LOGIN_FAILED', message: 'Invalid credentials', method: 'POST', companyId: 'company-1', userId: 'user-2', createdAt: now },
        { id: 'browser-login-text', type: 'LOGIN_FAILED', message: 'Invalid credentials', method: null, companyId: null, userId: null, createdAt: now },
    ];
    const pick = (where: WhereNode) => rows.filter((row) => matches(row, where)).map((row) => row.id);

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.prisma.company.findMany.mockResolvedValue([]);
        mocks.prisma.user.findUnique.mockResolvedValue(null);
        mocks.prisma.errorTrackingLog.findFirst.mockResolvedValue(null);
    });

    it('the server list and its per-group lookups see only real server rows', async () => {
        mocks.prisma.errorTrackingLog.groupBy.mockImplementation(async (args: { by: string[] }) => (args.by.length === 2 ? [{ type: 'SERVER_ERROR', message: 'boom', _count: { _all: 1 }, _min: { createdAt: now }, _max: { createdAt: now } }] : []));
        await run('get', '/groups', { query: { source: 'server' } });

        const [list, tenants, users] = mocks.prisma.errorTrackingLog.groupBy.mock.calls.map(([args]) => args.where as WhereNode);
        expect(pick(list)).toEqual(['server-1']);
        expect(pick(tenants)).toEqual(['server-1']);
        expect(pick(users)).toEqual(['server-1']);
        expect(pick(mocks.prisma.errorTrackingLog.findFirst.mock.calls[0][0].where)).toEqual(['server-1']);
    });

    it('the browser list never pulls in a login failure with the same type and message', async () => {
        mocks.prisma.errorTrackingLog.groupBy.mockImplementation(async (args: { by: string[] }) => (args.by.length === 2 ? [{ type: 'LOGIN_FAILED', message: 'Invalid credentials', _count: { _all: 1 }, _min: { createdAt: now }, _max: { createdAt: now } }] : []));
        await run('get', '/groups', { query: { source: 'browser' } });

        for (const [args] of mocks.prisma.errorTrackingLog.groupBy.mock.calls) {
            expect(pick(args.where)).not.toContain('login-failed');
        }
        expect(pick(mocks.prisma.errorTrackingLog.groupBy.mock.calls[1][0].where)).toEqual([]);
    });

    it('a detail group and the id lookup exclude login failures and 4xx rows', async () => {
        const browserRow = { ...rows[4], severity: 'error', stackTrace: null, endpoint: null, statusCode: null, userAgent: null, metadata: null };
        mocks.prisma.errorTrackingLog.findFirst.mockResolvedValueOnce(browserRow);
        mocks.prisma.errorTrackingLog.aggregate.mockResolvedValue({ _count: { _all: 1 }, _min: { createdAt: now }, _max: { createdAt: now } });
        mocks.prisma.errorTrackingLog.findMany.mockResolvedValue([]);
        await run('get', '/:id', { params: { id: '11111111-1111-4111-8111-111111111111' } });

        expect(pick(mocks.prisma.errorTrackingLog.aggregate.mock.calls[0][0].where)).toEqual(['browser-login-text']);
        expect(pick(mocks.prisma.errorTrackingLog.findMany.mock.calls[0][0].where)).toEqual(['browser-login-text']);
        const lookup = mocks.prisma.errorTrackingLog.findFirst.mock.calls[0][0].where.AND[1];
        expect(pick(lookup)).toEqual(['server-1', 'browser-fake-server', 'browser-login-text']);
    });

    it('the summary counts only server rows', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2031-01-01T00:00:00.000Z'));
        mocks.prisma.errorTrackingLog.groupBy.mockResolvedValue([]);
        try {
            await run('get', '/summary');
            const where = mocks.prisma.errorTrackingLog.groupBy.mock.calls[0][0].where as { AND: WhereNode[] };
            expect(pick(where.AND[0])).toEqual(['server-1']);
        } finally {
            clock.mockRestore();
        }
    });
});
