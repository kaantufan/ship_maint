import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => {
    const tx = { aiUsageQuota: { findFirst: vi.fn(), findUnique: vi.fn() } };
    return {
        tx,
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        audit: vi.fn(),
        saveQuota: vi.fn(),
        deleteQuota: vi.fn(),
    };
});

vi.mock('../config/database', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));
vi.mock('../services/aiUsageAnalyticsService', () => ({
    saveAiQuota: mocks.saveQuota,
    deleteAiQuota: mocks.deleteQuota,
    getAiUsageOverview: vi.fn(),
    listAiQuotas: vi.fn(),
}));

import router from './adminAiUsage';

function stack(method: string, path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

function handler(method: string, path: string): Function {
    return stack(method, path).at(-1)!;
}

function req(overrides: Record<string, unknown> = {}) {
    return createMockReq({
        method: 'POST',
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'SUPER_ADMIN' },
        adminSessionId: 'session-1', adminAuthLevel: 'PASSWORD_WEBAUTHN', adminStepUpAt: new Date(), requestId: 'request-1',
        ...overrides,
    } as any);
}

function res() {
    const response = createMockRes() as any;
    response.send = vi.fn(() => response);
    return response;
}

const quota = {
    id: 'quota-1', companyId: 'company-1', userId: 'user-1', monthlyTokenLimit: 1000,
    monthlyCostLimitUsd: 10, hardStop: true, enabled: true,
};

describe('admin AI quota mutation audit', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.saveQuota.mockResolvedValue(quota);
        mocks.deleteQuota.mockResolvedValue(undefined);
        mocks.tx.aiUsageQuota.findFirst.mockResolvedValue(null);
        mocks.tx.aiUsageQuota.findUnique.mockResolvedValue(quota);
    });

    it('atomically audits quota create/update and delete with tenant scope', async () => {
        const createResponse = res();
        await handler('post', '/quotas')(req({ body: { companyId: 'company-1', userId: 'user-1', monthlyTokenLimit: 1000, monthlyCostLimitUsd: 10, hardStop: true } }), createResponse);
        expect(createResponse.statusCode).toBe(201);
        expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({
            action: 'AI_QUOTA_CREATE', target: expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
            result: { outcome: 'success' },
        }), mocks.tx);

        mocks.tx.aiUsageQuota.findFirst.mockResolvedValueOnce(quota);
        const updateResponse = res();
        await handler('post', '/quotas')(req({ body: { companyId: 'company-1', userId: 'user-1', monthlyTokenLimit: 2000 } }), updateResponse);
        expect(updateResponse.statusCode).toBe(201);
        expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'AI_QUOTA_UPDATE' }), mocks.tx);

        const deleteResponse = res();
        await handler('delete', '/quotas/:id')(req({ method: 'DELETE', params: { id: 'quota-1' } }), deleteResponse);
        expect(deleteResponse.statusCode).toBe(204);
        expect(mocks.deleteQuota).toHaveBeenCalledWith('quota-1', 'company-1', mocks.tx);
        expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({
            action: 'AI_QUOTA_DELETE', target: expect.objectContaining({ companyId: 'company-1' }),
        }), mocks.tx);
        expect(mocks.audit.mock.calls.every((call) => call[0].request.body === undefined)).toBe(true);
    });

    it('rolls back the success path when audit persistence fails', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit down'));
        const response = res();

        await handler('post', '/quotas')(req({ body: { companyId: 'company-1', monthlyTokenLimit: 1000 } }), response);

        expect(response.statusCode).toBe(500);
        expect(response.body.error.code).toBe('ADMIN_AUDIT_FAILED');
        expect(mocks.audit.mock.calls[0][1]).toBe(mocks.tx);
        expect(mocks.audit).toHaveBeenCalledOnce();
    });

    it('audits service failures and keeps malformed requests outside the transaction', async () => {
        mocks.saveQuota.mockRejectedValueOnce(new Error('USER_SCOPE_MISMATCH'));
        const failed = res();
        await handler('post', '/quotas')(req({ body: { companyId: 'company-1', userId: 'user-2', monthlyTokenLimit: 1000 } }), failed);
        expect(failed.statusCode).toBe(400);
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'AI_QUOTA_SAVE', result: { outcome: 'failure', code: 'USER_SCOPE_MISMATCH' },
        }), undefined);

        vi.clearAllMocks();
        const invalidReq = req({ body: { companyId: 'invalid' } });
        const invalidRes = res();
        const handlers = stack('post', '/quotas');
        for (const validator of handlers.slice(2, -1)) await validator(invalidReq, invalidRes, vi.fn());
        await handlers.at(-1)(invalidReq, invalidRes);
        expect(invalidRes.statusCode).toBe(400);
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.audit).not.toHaveBeenCalled();
    });
});
