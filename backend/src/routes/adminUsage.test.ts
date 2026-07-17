import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => {
    const tx = {
        usageThreshold: { findFirst: vi.fn() },
        usageAlert: { findUnique: vi.fn() },
        user: { findMany: vi.fn() },
        notification: { createMany: vi.fn() },
        adminAuditLog: { create: vi.fn() },
    };
    return {
        tx,
        prisma: { $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) },
        createUsageThreshold: vi.fn(),
        updateUsageThreshold: vi.fn(),
        deleteUsageThreshold: vi.fn(),
        acknowledgeUsageAlert: vi.fn(),
        writeAdminAudit: vi.fn(),
    };
});

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdminStepUp: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/usageAnalyticsService', () => ({
    acknowledgeUsageAlert: mocks.acknowledgeUsageAlert,
    createUsageThreshold: mocks.createUsageThreshold,
    deleteUsageThreshold: mocks.deleteUsageThreshold,
    getCompanyUsage: vi.fn(),
    getUsageOverview: vi.fn(),
    listUsageAlerts: vi.fn(),
    listUsageThresholds: vi.fn(),
    updateUsageThreshold: mocks.updateUsageThreshold,
}));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.writeAdminAudit }));

import router from './adminUsage';

function handler(method: string, path: string): Function {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route?.methods[method]);
    if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
    return layer.route.stack.at(-1).handle;
}

function adminRequest(input: Record<string, unknown>) {
    return createMockReq({
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'PLATFORM_ADMIN' },
        adminSessionId: 'session-1',
        adminAuthLevel: 'PASSWORD_WEBAUTHN',
        ip: '192.0.2.1',
        ...input,
    });
}

describe('admin usage privileged mutation audit', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.createUsageThreshold.mockResolvedValue({ id: 'threshold-1', companyId: 'company-1', userId: 'user-1', facilityId: null });
        mocks.updateUsageThreshold.mockResolvedValue({ id: 'threshold-1', companyId: 'company-1', userId: 'user-1', facilityId: null });
        mocks.deleteUsageThreshold.mockResolvedValue(undefined);
        mocks.acknowledgeUsageAlert.mockResolvedValue(undefined);
        mocks.tx.usageThreshold.findFirst.mockResolvedValue({ id: 'threshold-1', companyId: 'company-1', userId: 'user-1', facilityId: null });
        mocks.tx.usageAlert.findUnique.mockResolvedValue({ id: 'alert-1', companyId: 'company-1', userId: 'user-1', thresholdId: 'threshold-1' });
        mocks.tx.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
        mocks.tx.notification.createMany.mockResolvedValue({ count: 1 });
        mocks.writeAdminAudit.mockResolvedValue({ id: 'audit-1' });
    });

    const cases = [
        {
            name: 'creates a threshold', method: 'post', path: '/thresholds', action: 'ADMIN_USAGE_THRESHOLD_CREATE',
            request: { body: { companyId: 'company-1', name: 'Rate', scope: 'USER', metric: 'REQUEST_COUNT', window: 'HOUR', limit: '10', userId: 'user-1', secret: 'hidden' } },
            service: () => mocks.createUsageThreshold,
        },
        {
            name: 'updates a threshold', method: 'patch', path: '/thresholds/:id', action: 'ADMIN_USAGE_THRESHOLD_UPDATE',
            request: { params: { id: 'threshold-1' }, body: { companyId: 'company-1', enabled: false, token: 'hidden' } },
            service: () => mocks.updateUsageThreshold,
        },
        {
            name: 'deletes a threshold', method: 'delete', path: '/thresholds/:id', action: 'ADMIN_USAGE_THRESHOLD_DELETE',
            request: { params: { id: 'threshold-1' }, query: { companyId: 'company-1' } },
            service: () => mocks.deleteUsageThreshold,
        },
        {
            name: 'acknowledges an alert', method: 'post', path: '/alerts/:id/acknowledge', action: 'ADMIN_USAGE_ALERT_ACKNOWLEDGE',
            request: { params: { id: 'alert-1' } },
            service: () => mocks.acknowledgeUsageAlert,
        },
    ];

    for (const testCase of cases) {
        it(`${testCase.name} with exact actor/company/target audit in one transaction`, async () => {
            const req = adminRequest(testCase.request);
            const res = createMockRes();
            (res as any).send = vi.fn(() => res);

            await handler(testCase.method, testCase.path)(req, res);

            expect(mocks.prisma.$transaction).toHaveBeenCalledOnce();
            expect(testCase.service()).toHaveBeenCalled();
            expect(testCase.service().mock.calls[0].at(-1)).toBe(mocks.tx);
            expect(mocks.writeAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
                actor: expect.objectContaining({ id: 'admin-1' }),
                action: testCase.action,
                target: expect.objectContaining({ companyId: 'company-1' }),
            }), mocks.tx);
            expect(JSON.stringify(mocks.writeAdminAudit.mock.calls[0])).not.toContain('hidden');
            expect(res.statusCode).toBeLessThan(300);
        });

        it(`${testCase.name} fails closed when audit persistence fails`, async () => {
            mocks.writeAdminAudit.mockRejectedValueOnce(new Error('audit unavailable'));
            const req = adminRequest(testCase.request);
            const res = createMockRes();

            await handler(testCase.method, testCase.path)(req, res);

            expect(res.statusCode).toBe(503);
            expect(res.body.error.code).toBe('USAGE_AUDIT_UNAVAILABLE');
            expect(res.body.data).toBeUndefined();
        });
    }

    it('notifies resolved tenant users and audits only identifiers and counts atomically', async () => {
        const req = adminRequest({
            params: { id: 'alert-1' },
            body: { title: 'Private title', message: 'Private message', userId: 'user-1', token: 'hidden' },
        });
        const res = createMockRes();

        await handler('post', '/alerts/:id/notify')(req, res);

        expect(mocks.tx.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ companyId: 'company-1', userId: 'user-1' })] }));
        expect(mocks.writeAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_USAGE_ALERT_NOTIFY',
            target: expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
            result: { notificationCount: 1 },
        }), mocks.tx);
        const auditJson = JSON.stringify(mocks.writeAdminAudit.mock.calls[0]);
        expect(auditJson).not.toContain('Private title');
        expect(auditJson).not.toContain('Private message');
        expect(auditJson).not.toContain('hidden');
        expect(res.statusCode).toBe(202);
    });

    it('notification fails closed when its audit record cannot persist', async () => {
        mocks.writeAdminAudit.mockRejectedValueOnce(new Error('audit unavailable'));
        const req = adminRequest({ params: { id: 'alert-1' }, body: { title: 'Title', message: 'Message' } });
        const res = createMockRes();

        await handler('post', '/alerts/:id/notify')(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('USAGE_AUDIT_UNAVAILABLE');
        expect(res.body.data).toBeUndefined();
    });
});
