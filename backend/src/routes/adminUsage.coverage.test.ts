import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const tx = {
        usageThreshold: { findFirst: vi.fn() },
        usageAlert: { findUnique: vi.fn() },
        user: { findMany: vi.fn() },
        notification: { createMany: vi.fn() },
    };
    return {
        tx,
        prisma: {
            company: { findUnique: vi.fn() },
            $transaction: vi.fn(),
        },
        writeAudit: vi.fn(),
        getOverview: vi.fn(),
        getCompanyUsage: vi.fn(),
        listThresholds: vi.fn(),
        createThreshold: vi.fn(),
        updateThreshold: vi.fn(),
        deleteThreshold: vi.fn(),
        listAlerts: vi.fn(),
        acknowledgeAlert: vi.fn(),
    };
});

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
    requireAuditedAdminPermission: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
    requireAuditedAdminStepUp: () => (
        _req: unknown,
        _res: unknown,
        next: () => void,
    ) => next(),
}));
vi.mock('../services/adminAuditService', () => ({
    writeAdminAudit: mocks.writeAudit,
}));
vi.mock('../services/usageAnalyticsService', () => ({
    getUsageOverview: mocks.getOverview,
    getCompanyUsage: mocks.getCompanyUsage,
    listUsageThresholds: mocks.listThresholds,
    createUsageThreshold: mocks.createThreshold,
    updateUsageThreshold: mocks.updateThreshold,
    deleteUsageThreshold: mocks.deleteThreshold,
    listUsageAlerts: mocks.listAlerts,
    acknowledgeUsageAlert: mocks.acknowledgeAlert,
}));

import router from './adminUsage';

type Method = 'get' | 'post' | 'patch' | 'delete';

type TestResponse = {
    statusCode: number;
    body: unknown;
    status: (code: number) => TestResponse;
    json: (body: unknown) => TestResponse;
    send: () => TestResponse;
};

function response(): TestResponse {
    return {
        statusCode: 200,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        send() {
            return this;
        },
    };
}

function request(overrides: Record<string, unknown> = {}) {
    return {
        method: 'GET',
        originalUrl: '/api/admin/usage',
        path: '/admin/usage',
        params: {},
        query: {},
        body: {},
        ip: '127.0.0.1',
        get: (name: string) => name === 'user-agent' ? 'vitest' : undefined,
        adminUser: {
            id: 'admin-1',
            email: 'admin@example.test',
            role: 'SUPER_ADMIN',
        },
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        adminSessionId: 'session-1',
        requestId: 'request-1',
        ...overrides,
    };
}

function handler(method: Method, path: string) {
    const layer = (router as unknown as {
        stack: Array<{
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: (...args: unknown[]) => unknown }>;
            };
        }>;
    }).stack.find((entry) => (
        entry.route?.path === path && entry.route.methods[method]
    ));
    if (!layer?.route) throw new Error(`${method.toUpperCase()} ${path} route missing`);
    return layer.route.stack.at(-1)!.handle;
}

async function call(
    method: Method,
    path: string,
    req = request({ method: method.toUpperCase() }),
    res = response(),
) {
    await handler(method, path)(req, res);
    return res;
}

function threshold(overrides: Record<string, unknown> = {}) {
    return {
        id: 'threshold-1',
        companyId: 'company-1',
        userId: null,
        name: 'Request budget',
        scope: 'COMPANY',
        metric: 'REQUEST_COUNT',
        window: 'HOUR',
        limit: 100,
        severity: 'WARNING',
        enabled: true,
        cooldownSeconds: 60,
        ...overrides,
    };
}

function alert(overrides: Record<string, unknown> = {}) {
    return {
        id: 'alert-1',
        companyId: 'company-1',
        userId: 'user-1',
        thresholdId: 'threshold-1',
        status: 'OPEN',
        ...overrides,
    };
}

describe('admin usage route branch coverage', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.prisma.$transaction.mockImplementation(
            async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx),
        );
        mocks.prisma.company.findUnique.mockResolvedValue({ id: 'company-1' });
        mocks.writeAudit.mockResolvedValue({ id: 'audit-1' });
        mocks.getOverview.mockResolvedValue({ requests: 5 });
        mocks.getCompanyUsage.mockResolvedValue({ requests: 4 });
        mocks.listThresholds.mockResolvedValue([]);
        mocks.listAlerts.mockResolvedValue([]);
        mocks.createThreshold.mockResolvedValue(threshold());
        mocks.updateThreshold.mockResolvedValue(threshold({ name: 'Updated' }));
        mocks.deleteThreshold.mockResolvedValue(undefined);
        mocks.acknowledgeAlert.mockResolvedValue(undefined);
        mocks.tx.usageThreshold.findFirst.mockResolvedValue(threshold());
        mocks.tx.usageAlert.findUnique.mockResolvedValue(alert());
        mocks.tx.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
        mocks.tx.notification.createMany.mockResolvedValue({ count: 1 });
    });

    it('loads usage overview with full filters and support-safe redaction', async () => {
        const req = request({
            query: {
                companyId: 'company-1',
                userId: 'user-1',
                facilityId: 'facility-1',
                startDate: '2026-07-01T00:00:00.000Z',
                endDate: 'invalid',
            },
            adminUser: {
                id: 'support-1',
                email: 'support@example.test',
                role: 'PLATFORM_SUPPORT',
            },
        });

        const res = await call('get', '/overview', req);

        expect(res.body).toEqual({ data: { requests: 5 } });
        expect(mocks.getOverview).toHaveBeenCalledWith({
            companyId: 'company-1',
            userId: 'user-1',
            facilityId: 'facility-1',
            startDate: new Date('2026-07-01T00:00:00.000Z'),
            endDate: undefined,
            supportSafe: true,
        });

        await call('get', '/overview');
        expect(mocks.getOverview).toHaveBeenLastCalledWith({
            companyId: undefined,
            userId: undefined,
            facilityId: undefined,
            startDate: undefined,
            endDate: undefined,
            supportSafe: false,
        });
    });

    it('maps overview failures without leaking internals', async () => {
        mocks.getOverview.mockRejectedValueOnce(new Error('warehouse down'));
        const res = await call('get', '/overview');
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'USAGE_OVERVIEW_FAILED',
                message: 'Usage overview could not be loaded.',
            },
        });
    });

    it('checks company existence and preserves support-safe date filters', async () => {
        const req = request({
            params: { companyId: 'company-1' },
            query: {
                startDate: '2026-07-01T00:00:00.000Z',
                endDate: '2026-07-30T00:00:00.000Z',
            },
            adminUser: {
                id: 'support-1',
                email: 'support@example.test',
                role: 'PLATFORM_SUPPORT',
            },
        });

        let res = await call('get', '/companies/:companyId', req);
        expect(res.body).toEqual({ data: { requests: 4 } });
        expect(mocks.getCompanyUsage).toHaveBeenCalledWith('company-1', {
            startDate: new Date('2026-07-01T00:00:00.000Z'),
            endDate: new Date('2026-07-30T00:00:00.000Z'),
            supportSafe: true,
        });

        mocks.prisma.company.findUnique.mockResolvedValueOnce(null);
        res = await call('get', '/companies/:companyId', req);
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'COMPANY_NOT_FOUND', message: 'Company not found.' },
        });
    });

    it('maps company usage persistence failures', async () => {
        mocks.prisma.company.findUnique.mockRejectedValueOnce(new Error('database down'));
        const res = await call('get', '/companies/:companyId', request({
            params: { companyId: 'company-1' },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'COMPANY_USAGE_FAILED',
                message: 'Company usage could not be loaded.',
            },
        });
    });

    it('lists thresholds and alerts with optional filters', async () => {
        await call('get', '/thresholds', request({
            query: { companyId: 'company-1' },
        }));
        expect(mocks.listThresholds).toHaveBeenCalledWith('company-1');
        await call('get', '/thresholds');
        expect(mocks.listThresholds).toHaveBeenLastCalledWith(undefined);

        await call('get', '/alerts', request({
            query: { companyId: 'company-1', status: 'OPEN' },
        }));
        expect(mocks.listAlerts).toHaveBeenCalledWith({
            companyId: 'company-1',
            status: 'OPEN',
        });
        await call('get', '/alerts');
        expect(mocks.listAlerts).toHaveBeenLastCalledWith({
            companyId: undefined,
            status: undefined,
        });
    });

    it.each([
        ['/thresholds', 'listThresholds', 'THRESHOLD_LIST_FAILED', 'Thresholds could not be loaded.'],
        ['/alerts', 'listAlerts', 'ALERT_LIST_FAILED', 'Usage alerts could not be loaded.'],
    ] as const)('maps %s list failures', async (path, service, code, message) => {
        mocks[service].mockRejectedValueOnce(new Error('query failed'));
        const res = await call('get', path);
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({ error: { code, message } });
    });

    it('creates thresholds with numeric normalization and complete audit context', async () => {
        mocks.createThreshold.mockResolvedValueOnce(threshold({ userId: 'user-1' }));
        const req = request({
            method: 'POST',
            body: {
                companyId: 'company-1',
                userId: 'user-1',
                name: 'Request budget',
                scope: 'USER',
                metric: 'REQUEST_COUNT',
                window: 'HOUR',
                limit: '25.5',
                cooldownSeconds: '120',
            },
        });

        const res = await call('post', '/thresholds', req);

        expect(res.statusCode).toBe(201);
        expect(mocks.createThreshold).toHaveBeenCalledWith(expect.objectContaining({
            limit: 25.5,
            cooldownSeconds: 120,
            createdByAdminId: 'admin-1',
        }), mocks.tx);
        expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'USAGE_THRESHOLD_CREATE',
            target: expect.objectContaining({
                userId: 'user-1',
                metadata: { targetId: 'threshold-1' },
            }),
        }), mocks.tx);

        await call('post', '/thresholds', request({
            method: 'POST',
            body: {
                companyId: 'company-1',
                limit: 5,
            },
        }));
        expect(mocks.createThreshold).toHaveBeenLastCalledWith(expect.objectContaining({
            cooldownSeconds: undefined,
        }), mocks.tx);
    });

    it.each([
        [new Error('THRESHOLD_USER_SCOPE_MISMATCH'), 400, 'THRESHOLD_USER_SCOPE_MISMATCH'],
        [new Error('database down'), 500, 'THRESHOLD_CREATE_FAILED'],
        ['opaque failure', 500, 'THRESHOLD_CREATE_FAILED'],
    ])('audits create failure %s before returning HTTP %s', async (
        failure,
        status,
        code,
    ) => {
        mocks.createThreshold.mockRejectedValueOnce(failure);
        const res = await call('post', '/thresholds', request({
            method: 'POST',
            body: { companyId: 'company-1', userId: 'user-1', limit: 5 },
        }));
        expect(res.statusCode).toBe(status);
        expect(res.body).toEqual({
            error: { code, message: 'Threshold could not be created.' },
        });
        expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
            result: { outcome: 'failure', code },
        }), undefined);
    });

    it('fails closed when create success or failure cannot be audited', async () => {
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        let res = await call('post', '/thresholds', request({
            method: 'POST',
            body: { companyId: 'company-1', limit: 5 },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'ADMIN_AUDIT_FAILED',
                message: 'The admin operation could not be audited.',
            },
        });

        mocks.createThreshold.mockRejectedValueOnce(new Error('database down'));
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('post', '/thresholds', request({
            method: 'POST',
            body: { companyId: 'company-1', limit: 5 },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'ADMIN_AUDIT_FAILED',
                message: 'The admin operation could not be audited.',
            },
        });
    });

    it('updates thresholds with and without a prior projection', async () => {
        let req = request({
            method: 'PATCH',
            params: { id: 'threshold-1' },
            body: {
                companyId: 'company-1',
                name: 'Updated',
                limit: '40',
                cooldownSeconds: '180',
            },
        });
        let res = await call('patch', '/thresholds/:id', req);
        expect(res.statusCode).toBe(200);
        expect(mocks.updateThreshold).toHaveBeenCalledWith(
            'threshold-1',
            'company-1',
            expect.objectContaining({
                name: 'Updated',
                limit: 40,
                cooldownSeconds: 180,
            }),
            mocks.tx,
        );
        const changes = mocks.updateThreshold.mock.calls[0][2] as Record<string, unknown>;
        expect(changes.companyId).toBeUndefined();

        mocks.tx.usageThreshold.findFirst.mockResolvedValueOnce(null);
        mocks.updateThreshold.mockResolvedValueOnce(threshold({
            userId: 'user-1',
            limit: 50,
        }));
        req = request({
            method: 'PATCH',
            params: { id: 'threshold-1' },
            body: { companyId: 'company-1' },
        });
        res = await call('patch', '/thresholds/:id', req);
        expect(res.statusCode).toBe(200);
        expect(mocks.updateThreshold).toHaveBeenLastCalledWith(
            'threshold-1',
            'company-1',
            expect.objectContaining({
                limit: undefined,
                cooldownSeconds: undefined,
            }),
            mocks.tx,
        );
        expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({
            before: undefined,
            target: expect.objectContaining({ userId: 'user-1' }),
        }), mocks.tx);
    });

    it.each([
        [new Error('THRESHOLD_NOT_FOUND'), 404, 'THRESHOLD_NOT_FOUND'],
        [new Error('database down'), 400, 'THRESHOLD_UPDATE_FAILED'],
        ['opaque failure', 400, 'THRESHOLD_UPDATE_FAILED'],
    ])('audits update failure %s before returning HTTP %s', async (
        failure,
        status,
        code,
    ) => {
        mocks.updateThreshold.mockRejectedValueOnce(failure);
        const res = await call('patch', '/thresholds/:id', request({
            method: 'PATCH',
            params: { id: 'threshold-1' },
            body: { companyId: 'company-1' },
        }));
        expect(res.statusCode).toBe(status);
        expect(res.body).toEqual({
            error: { code, message: 'Threshold could not be updated.' },
        });
    });

    it('fails closed when update success or failure cannot be audited', async () => {
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        let res = await call('patch', '/thresholds/:id', request({
            method: 'PATCH',
            params: { id: 'threshold-1' },
            body: { companyId: 'company-1' },
        }));
        expect(res.statusCode).toBe(500);

        mocks.updateThreshold.mockRejectedValueOnce(new Error('database down'));
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('patch', '/thresholds/:id', request({
            method: 'PATCH',
            params: { id: 'threshold-1' },
            body: { companyId: 'company-1' },
        }));
        expect(res.body).toEqual({
            error: {
                code: 'ADMIN_AUDIT_FAILED',
                message: 'The admin operation could not be audited.',
            },
        });
    });

    it('deletes thresholds with present and absent before-state projections', async () => {
        const req = request({
            method: 'DELETE',
            params: { id: 'threshold-1' },
            query: { companyId: 'company-1' },
        });
        let res = await call('delete', '/thresholds/:id', req);
        expect(res.statusCode).toBe(204);
        expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
            before: expect.objectContaining({ name: 'Request budget' }),
        }), mocks.tx);

        mocks.tx.usageThreshold.findFirst.mockResolvedValueOnce(null);
        res = await call('delete', '/thresholds/:id', req);
        expect(res.statusCode).toBe(204);
        expect(mocks.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({
            before: undefined,
            target: expect.objectContaining({ userId: undefined }),
        }), mocks.tx);
    });

    it.each([
        [new Error('THRESHOLD_NOT_FOUND'), 404, 'THRESHOLD_NOT_FOUND'],
        [new Error('database down'), 500, 'THRESHOLD_DELETE_FAILED'],
        ['opaque failure', 500, 'THRESHOLD_DELETE_FAILED'],
    ])('audits delete failure %s before returning HTTP %s', async (
        failure,
        status,
        code,
    ) => {
        mocks.deleteThreshold.mockRejectedValueOnce(failure);
        const res = await call('delete', '/thresholds/:id', request({
            method: 'DELETE',
            params: { id: 'threshold-1' },
            query: { companyId: 'company-1' },
        }));
        expect(res.statusCode).toBe(status);
        expect(res.body).toEqual({
            error: { code, message: 'Threshold could not be deleted.' },
        });
    });

    it('fails closed when delete success or failure cannot be audited', async () => {
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        let res = await call('delete', '/thresholds/:id', request({
            method: 'DELETE',
            params: { id: 'threshold-1' },
            query: { companyId: 'company-1' },
        }));
        expect(res.statusCode).toBe(500);

        mocks.deleteThreshold.mockRejectedValueOnce(new Error('database down'));
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('delete', '/thresholds/:id', request({
            method: 'DELETE',
            params: { id: 'threshold-1' },
            query: { companyId: 'company-1' },
        }));
        expect(res.body).toEqual({
            error: {
                code: 'ADMIN_AUDIT_FAILED',
                message: 'The admin operation could not be audited.',
            },
        });
    });

    it('acknowledges tenant-owned alerts and audits status transition', async () => {
        const res = await call('post', '/alerts/:id/acknowledge', request({
            method: 'POST',
            params: { id: 'alert-1' },
        }));
        expect(res.statusCode).toBe(204);
        expect(mocks.acknowledgeAlert).toHaveBeenCalledWith(
            'alert-1',
            'company-1',
            'admin-1',
            mocks.tx,
        );
        expect(mocks.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
            before: { status: 'OPEN' },
            after: { status: 'ACKNOWLEDGED', acknowledgedBy: 'admin-1' },
        }), mocks.tx);
    });

    it('maps missing alerts and audit failures during acknowledgement', async () => {
        mocks.tx.usageAlert.findUnique.mockResolvedValueOnce(null);
        let res = await call('post', '/alerts/:id/acknowledge', request({
            method: 'POST',
            params: { id: 'alert-1' },
        }));
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'ALERT_NOT_FOUND', message: 'Usage alert not found.' },
        });

        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('post', '/alerts/:id/acknowledge', request({
            method: 'POST',
            params: { id: 'alert-1' },
        }));
        expect(res.statusCode).toBe(500);

        mocks.tx.usageAlert.findUnique.mockResolvedValueOnce(null);
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('post', '/alerts/:id/acknowledge', request({
            method: 'POST',
            params: { id: 'alert-1' },
        }));
        expect(res.body).toEqual({
            error: {
                code: 'ADMIN_AUDIT_FAILED',
                message: 'The admin operation could not be audited.',
            },
        });
    });

    it('notifies an explicit user, alert user, or bounded tenant cohort', async () => {
        const baseRequest = {
            method: 'POST',
            params: { id: 'alert-1' },
            body: {
                title: ' Usage warning ',
                message: ' Review the affected workflow. ',
                userId: 'user-2',
            },
        };
        let res = await call('post', '/alerts/:id/notify', request(baseRequest));
        expect(res.statusCode).toBe(202);
        expect(mocks.tx.user.findMany).toHaveBeenCalledWith({
            where: {
                id: 'user-2',
                companyId: 'company-1',
                isActive: true,
            },
            select: { id: true },
        });
        expect(mocks.tx.notification.createMany).toHaveBeenCalledWith({
            data: [{
                userId: 'user-1',
                companyId: 'company-1',
                type: 'SYSTEM_ALERT',
                title: 'Usage warning',
                message: 'Review the affected workflow.',
                metadata: { source: 'USAGE_ALERT', alertId: 'alert-1' },
            }],
        });

        await call('post', '/alerts/:id/notify', request({
            ...baseRequest,
            body: { title: 'Title', message: 'Message' },
        }));
        expect(mocks.tx.user.findMany).toHaveBeenLastCalledWith({
            where: {
                id: 'user-1',
                companyId: 'company-1',
                isActive: true,
            },
            select: { id: true },
        });

        mocks.tx.usageAlert.findUnique.mockResolvedValueOnce(alert({ userId: null }));
        await call('post', '/alerts/:id/notify', request({
            ...baseRequest,
            body: { title: 'Title', message: 'Message' },
        }));
        expect(mocks.tx.user.findMany).toHaveBeenLastCalledWith({
            where: { companyId: 'company-1', isActive: true },
            select: { id: true },
            take: 1000,
        });
    });

    it.each([
        ['missing alert', null, [{ id: 'user-1' }], 404, 'ALERT_NOT_FOUND'],
        ['missing user', alert(), [], 400, 'NOTIFICATION_TARGET_NOT_FOUND'],
    ])('maps notify %s failures', async (
        _label,
        alertRow,
        users,
        status,
        code,
    ) => {
        mocks.tx.usageAlert.findUnique.mockResolvedValueOnce(alertRow);
        mocks.tx.user.findMany.mockResolvedValueOnce(users);
        const res = await call('post', '/alerts/:id/notify', request({
            method: 'POST',
            params: { id: 'alert-1' },
            body: { title: 'Title', message: 'Message' },
        }));
        expect(res.statusCode).toBe(status);
        expect((res.body as { error: { code: string } }).error.code).toBe(code);
    });

    it('maps generic notification and notification audit failures', async () => {
        mocks.tx.notification.createMany.mockRejectedValueOnce(new Error('database down'));
        let res = await call('post', '/alerts/:id/notify', request({
            method: 'POST',
            params: { id: 'alert-1' },
            body: { title: 'Title', message: 'Message' },
        }));
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code: 'ALERT_NOTIFY_FAILED',
                message: 'The notification could not be sent.',
            },
        });

        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('post', '/alerts/:id/notify', request({
            method: 'POST',
            params: { id: 'alert-1' },
            body: { title: 'Title', message: 'Message' },
        }));
        expect(res.statusCode).toBe(500);

        mocks.tx.notification.createMany.mockRejectedValueOnce(new Error('database down'));
        mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
        res = await call('post', '/alerts/:id/notify', request({
            method: 'POST',
            params: { id: 'alert-1' },
            body: { title: 'Title', message: 'Message' },
        }));
        expect(res.body).toEqual({
            error: {
                code: 'ADMIN_AUDIT_FAILED',
                message: 'The admin operation could not be audited.',
            },
        });
    });
});
