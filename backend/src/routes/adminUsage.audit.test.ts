import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => {
    const tx = {
        usageThreshold: { findFirst: vi.fn() },
        usageAlert: { findUnique: vi.fn() },
        user: { findMany: vi.fn() },
        notification: { createMany: vi.fn() },
    };
    return {
        tx,
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        audit: vi.fn(),
        createThreshold: vi.fn(),
        updateThreshold: vi.fn(),
        deleteThreshold: vi.fn(),
        acknowledgeAlert: vi.fn(),
    };
});

vi.mock('../config/database', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));
vi.mock('../services/usageAnalyticsService', () => ({
    createUsageThreshold: mocks.createThreshold,
    updateUsageThreshold: mocks.updateThreshold,
    deleteUsageThreshold: mocks.deleteThreshold,
    acknowledgeUsageAlert: mocks.acknowledgeAlert,
    getCompanyUsage: vi.fn(),
    getUsageOverview: vi.fn(),
    listUsageAlerts: vi.fn(),
    listUsageThresholds: vi.fn(),
}));

import router from './adminUsage';

function stack(method: string, path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

function handler(method: string, path: string): Function {
    return stack(method, path).at(-1)!;
}

function adminRequest(overrides: Record<string, unknown> = {}) {
    return createMockReq({
        method: 'POST',
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN' },
        adminSessionId: 'session-1',
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        adminStepUpAt: new Date(),
        requestId: 'request-1',
        ...overrides,
    } as any);
}

function response() {
    const res = createMockRes() as any;
    res.send = vi.fn(() => res);
    return res;
}

describe('admin usage mutation audit', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.tx.usageThreshold.findFirst.mockResolvedValue({ id: 'threshold-1', companyId: 'company-1', userId: null, name: 'Limit', scope: 'COMPANY', metric: 'REQUEST_COUNT', enabled: true, limit: 10, cooldownSeconds: 60 });
        mocks.tx.usageAlert.findUnique.mockResolvedValue({ id: 'alert-1', companyId: 'company-1', userId: 'user-1', status: 'OPEN', thresholdId: 'threshold-1' });
        mocks.tx.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
        mocks.tx.notification.createMany.mockResolvedValue({ count: 1 });
        mocks.createThreshold.mockResolvedValue({ id: 'threshold-1', companyId: 'company-1', userId: null, name: 'Limit', scope: 'COMPANY', metric: 'REQUEST_COUNT', window: 'HOUR', limit: 10, severity: 'WARNING', enabled: true });
        mocks.updateThreshold.mockResolvedValue({ id: 'threshold-1', companyId: 'company-1', userId: null, name: 'Updated', limit: 20, enabled: true, cooldownSeconds: 60 });
        mocks.deleteThreshold.mockResolvedValue(undefined);
        mocks.acknowledgeAlert.mockResolvedValue(undefined);
    });

    it('writes threshold create/update/delete and alert acknowledge/notify audits in the mutation transaction', async () => {
        const createRes = response();
        await handler('post', '/thresholds')(adminRequest({ body: { companyId: 'company-1', name: 'Limit', scope: 'COMPANY', metric: 'REQUEST_COUNT', window: 'HOUR', limit: 10 } }), createRes);
        expect(createRes.statusCode).toBe(201);

        const updateRes = response();
        await handler('patch', '/thresholds/:id')(adminRequest({ method: 'PATCH', params: { id: 'threshold-1' }, body: { companyId: 'company-1', name: 'Updated', limit: 20 } }), updateRes);
        expect(updateRes.statusCode).toBe(200);

        const deleteRes = response();
        await handler('delete', '/thresholds/:id')(adminRequest({ method: 'DELETE', params: { id: 'threshold-1' }, query: { companyId: 'company-1' } }), deleteRes);
        expect(deleteRes.statusCode).toBe(204);

        const acknowledgeRes = response();
        await handler('post', '/alerts/:id/acknowledge')(adminRequest({ params: { id: 'alert-1' } }), acknowledgeRes);
        expect(acknowledgeRes.statusCode).toBe(204);

        const notifyRes = response();
        await handler('post', '/alerts/:id/notify')(adminRequest({ params: { id: 'alert-1' }, body: { title: 'Private title', message: 'Private message', userId: 'user-1' } }), notifyRes);
        expect(notifyRes.statusCode).toBe(202);

        expect(mocks.audit.mock.calls.map((call) => call[0].action)).toEqual([
            'USAGE_THRESHOLD_CREATE',
            'USAGE_THRESHOLD_UPDATE',
            'USAGE_THRESHOLD_DELETE',
            'USAGE_ALERT_ACKNOWLEDGE',
            'USAGE_ALERT_NOTIFY',
        ]);
        expect(mocks.audit.mock.calls.every((call) => call[1] === mocks.tx)).toBe(true);
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('Private title');
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('Private message');
        expect(mocks.updateThreshold).toHaveBeenCalledWith('threshold-1', 'company-1', expect.any(Object), mocks.tx);
        expect(mocks.deleteThreshold).toHaveBeenCalledWith('threshold-1', 'company-1', mocks.tx);
        expect(mocks.acknowledgeAlert).toHaveBeenCalledWith('alert-1', 'company-1', 'admin-1', mocks.tx);
    });

    it('does not expose a successful result when the transactional audit write fails', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit unavailable'));
        const res = response();

        await handler('post', '/thresholds')(adminRequest({ body: { companyId: 'company-1', name: 'Limit', scope: 'COMPANY', metric: 'REQUEST_COUNT', window: 'HOUR', limit: 10 } }), res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(mocks.audit.mock.calls[0][1]).toBe(mocks.tx);
        expect(mocks.audit).toHaveBeenCalledOnce();
    });

    it('durably audits a domain failure without committing a success audit', async () => {
        mocks.createThreshold.mockRejectedValueOnce(new Error('THRESHOLD_USER_SCOPE_MISMATCH'));
        const res = response();

        await handler('post', '/thresholds')(adminRequest({ body: { companyId: 'company-1', userId: 'user-2', name: 'Limit', scope: 'USER', metric: 'REQUEST_COUNT', window: 'HOUR', limit: 10 } }), res);

        expect(res.statusCode).toBe(400);
        expect(mocks.audit).toHaveBeenCalledOnce();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'USAGE_THRESHOLD_CREATE',
            result: { outcome: 'failure', code: 'THRESHOLD_USER_SCOPE_MISMATCH' },
        }), undefined);
    });

    it('rejects permission and validation failures before any mutation transaction', async () => {
        const denied = response();
        const next = vi.fn();
        await stack('post', '/thresholds')[0]({
            adminUser: { id: 'admin-2', email: 'support@example.invalid', name: 'Support', role: 'PLATFORM_SUPPORT' },
            method: 'POST', path: '/thresholds', params: {}, query: {}, get: () => undefined,
        } as any, denied, next);
        expect(denied.statusCode).toBe(403);
        expect(next).not.toHaveBeenCalled();

        mocks.audit.mockClear();

        const req = adminRequest({ body: { companyId: 'not-a-uuid' } });
        const res = response();
        const handlers = stack('post', '/thresholds');
        for (const validator of handlers.slice(2, -1)) await validator(req, res, vi.fn());
        await handlers.at(-1)(req, res);

        expect(res.statusCode).toBe(400);
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.audit).not.toHaveBeenCalled();
    });
});
