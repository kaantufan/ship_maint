import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => {
    const tx = {
        aiUsageQuota: { findUnique: vi.fn() },
        adminAuditLog: { create: vi.fn() },
    };
    return {
        tx,
        prisma: { $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)) },
        saveAiQuota: vi.fn(),
        deleteAiQuota: vi.fn(),
        writeAdminAudit: vi.fn(),
    };
});

vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAdminStepUp: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/aiUsageAnalyticsService', () => ({
    deleteAiQuota: mocks.deleteAiQuota,
    getAiUsageOverview: vi.fn(),
    listAiQuotas: vi.fn(),
    saveAiQuota: mocks.saveAiQuota,
}));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.writeAdminAudit }));

import router from './adminAiUsage';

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

describe('admin AI quota mutation audit', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.saveAiQuota.mockResolvedValue({ id: 'quota-1', companyId: 'company-1', userId: 'user-1' });
        mocks.deleteAiQuota.mockResolvedValue(undefined);
        mocks.tx.aiUsageQuota.findUnique.mockResolvedValue({ id: 'quota-1', companyId: 'company-1', userId: 'user-1' });
        mocks.writeAdminAudit.mockResolvedValue({ id: 'audit-1' });
    });

    it('saves quota state and a sanitized actor/company/target audit in one transaction', async () => {
        const req = adminRequest({ body: {
            companyId: 'company-1',
            userId: 'user-1',
            monthlyTokenLimit: '1000',
            hardStop: true,
            token: 'must-not-be-audited',
        } });
        const res = createMockRes();

        await handler('post', '/quotas')(req, res);

        expect(mocks.prisma.$transaction).toHaveBeenCalledOnce();
        expect(mocks.saveAiQuota).toHaveBeenCalledWith(expect.objectContaining({
            companyId: 'company-1', userId: 'user-1', monthlyTokenLimit: 1000, createdByAdminId: 'admin-1',
        }), mocks.tx);
        expect(mocks.writeAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            actor: expect.objectContaining({ id: 'admin-1' }),
            action: 'ADMIN_AI_QUOTA_SAVE',
            target: expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
        }), mocks.tx);
        expect(JSON.stringify(mocks.writeAdminAudit.mock.calls[0])).not.toContain('must-not-be-audited');
        expect(res.statusCode).toBe(201);
    });

    it('fails closed when quota-save audit persistence fails', async () => {
        mocks.writeAdminAudit.mockRejectedValueOnce(new Error('audit unavailable'));
        const req = adminRequest({ body: { companyId: 'company-1', monthlyTokenLimit: 1000 } });
        const res = createMockRes();

        await handler('post', '/quotas')(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('AI_QUOTA_AUDIT_UNAVAILABLE');
        expect(res.body.data).toBeUndefined();
    });

    it('deletes a quota and audits its resolved company and user target atomically', async () => {
        const req = adminRequest({ params: { id: 'quota-1' } });
        const res = createMockRes();
        (res as any).send = vi.fn(() => res);

        await handler('delete', '/quotas/:id')(req, res);

        expect(mocks.tx.aiUsageQuota.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'quota-1' } }));
        expect(mocks.deleteAiQuota).toHaveBeenCalledWith('quota-1', mocks.tx);
        expect(mocks.writeAdminAudit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'ADMIN_AI_QUOTA_DELETE',
            target: expect.objectContaining({ companyId: 'company-1', userId: 'user-1' }),
        }), mocks.tx);
        expect(res.statusCode).toBe(204);
    });

    it('fails closed when quota-delete audit persistence fails', async () => {
        mocks.writeAdminAudit.mockRejectedValueOnce(new Error('audit unavailable'));
        const req = adminRequest({ params: { id: 'quota-1' } });
        const res = createMockRes();

        await handler('delete', '/quotas/:id')(req, res);

        expect(res.statusCode).toBe(503);
        expect(res.body.error.code).toBe('AI_QUOTA_AUDIT_UNAVAILABLE');
        expect(res.body.data).toBeUndefined();
    });
});
