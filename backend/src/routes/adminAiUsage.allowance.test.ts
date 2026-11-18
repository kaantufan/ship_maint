import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const mocks = vi.hoisted(() => {
    const tx = { aiUsageQuota: { findFirst: vi.fn() } };
    return {
        tx,
        transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        audit: vi.fn(),
        saveAllowance: vi.fn(),
        overview: vi.fn(),
    };
});

vi.mock('../config/database', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('../services/adminAuditService', () => ({ writeAdminAudit: mocks.audit }));
vi.mock('../services/aiUsageAnalyticsService', () => ({
    saveAiQuota: vi.fn(), deleteAiQuota: vi.fn(), getAiUsageOverview: vi.fn(), listAiQuotas: vi.fn(),
    saveAiAssistAllowance: mocks.saveAllowance,
    getAiAssistAllowanceOverview: mocks.overview,
}));

import router from './adminAiUsage';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const OTHER_COMPANY = '22222222-2222-4222-8222-222222222222';

function stack(method: string, path: string): any[] {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Missing ${method} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

function req(overrides: Record<string, unknown> = {}) {
    return createMockReq({
        method: 'POST',
        adminUser: { id: 'admin-1', email: 'admin@example.invalid', name: 'Admin', role: 'PLATFORM_ADMIN' },
        adminSessionId: 'session-1', adminAuthLevel: 'PASSWORD_WEBAUTHN', adminStepUpAt: new Date(), requestId: 'request-1',
        ...overrides,
    } as any);
}

function res() {
    const response = createMockRes() as any;
    response.send = vi.fn(() => response);
    return response;
}

/** Runs the express-validator chain, then the handler, the way the router does. */
async function run(method: string, path: string, request: any, response: any) {
    const handlers = stack(method, path);
    for (const handle of handlers.slice(method === 'post' ? 2 : 1, -1)) await handle(request, response, vi.fn());
    await handlers.at(-1)(request, response);
}

const overview = {
    plan: 'free', activeUsers: 3, perUserDefault: 10, perUserOverride: null, companyCap: null, allowance: 30, usedThisMonth: 7,
};

describe('admin AI-assist allowance routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.overview.mockResolvedValue(overview);
        mocks.tx.aiUsageQuota.findFirst.mockResolvedValue(null);
        mocks.saveAllowance.mockResolvedValue({ companyId: COMPANY, aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: 100 });
    });

    it('GET returns the allowance overview for the admin-selected company, never a tenant user company', async () => {
        const response = res();
        await run('get', '/allowance', req({ method: 'GET', query: { companyId: COMPANY }, user: { companyId: OTHER_COMPANY } }), response);
        expect(response.body).toEqual({ data: overview });
        expect(mocks.overview).toHaveBeenCalledWith(COMPANY);
    });

    it('GET rejects a missing or malformed company id and maps an unknown company to 404', async () => {
        for (const query of [{}, { companyId: 'not-a-uuid' }]) {
            const response = res();
            await run('get', '/allowance', req({ method: 'GET', query }), response);
            expect(response.statusCode).toBe(400);
        }
        expect(mocks.overview).not.toHaveBeenCalled();

        mocks.overview.mockRejectedValueOnce(new Error('Company not found'));
        const missing = res();
        await run('get', '/allowance', req({ method: 'GET', query: { companyId: COMPANY } }), missing);
        expect(missing.statusCode).toBe(404);
    });

    it('GET only needs the read permission, so support can view; POST needs aiQuota.manage', async () => {
        const support = { id: 'admin-2', email: 's@example.invalid', name: 'S', role: 'PLATFORM_SUPPORT' };
        const read = res(); const next = vi.fn();
        await stack('get', '/allowance')[0](req({ method: 'GET', adminUser: support }), read, next);
        expect(next).toHaveBeenCalled();

        const denied = res(); const deniedNext = vi.fn();
        await stack('post', '/allowance')[0](req({ adminUser: support }), denied, deniedNext);
        expect(denied.statusCode).toBe(403);
        expect(deniedNext).not.toHaveBeenCalled();
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ result: { outcome: 'denied', code: 'ADMIN_PERMISSION_DENIED' } }));
    });

    it('POST requires a fresh step-up', async () => {
        const response = res(); const next = vi.fn();
        await stack('post', '/allowance')[1](req({ adminStepUpAt: new Date(Date.now() - 60 * 60_000) }), response, next);
        expect(response.statusCode).toBe(403);
        expect(response.body.error.code).toBe('ADMIN_STEP_UP_REQUIRED');
        expect(next).not.toHaveBeenCalled();
    });

    it('POST saves both overrides atomically and audits old and new values', async () => {
        mocks.tx.aiUsageQuota.findFirst.mockResolvedValueOnce({ id: 'q1', aiAssistsPerUserOverride: 20, aiAssistsCompanyCap: null });
        const response = res();
        await run('post', '/allowance', req({ body: { companyId: COMPANY, aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: 100 } }), response);

        expect(response.statusCode).toBe(200);
        expect(mocks.saveAllowance).toHaveBeenCalledWith(
            { companyId: COMPANY, aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: 100, createdByAdminId: 'admin-1' },
            mocks.tx,
        );
        expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({
            action: 'AI_ALLOWANCE_UPDATE',
            target: expect.objectContaining({ companyId: COMPANY }),
            before: { aiAssistsPerUserOverride: 20, aiAssistsCompanyCap: null },
            after: { aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: 100 },
            result: { outcome: 'success' },
        }), mocks.tx);
    });

    it('POST with both values null clears the overrides and audits that against the old values', async () => {
        mocks.tx.aiUsageQuota.findFirst.mockResolvedValueOnce({ id: 'q1', aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: 100 });
        mocks.saveAllowance.mockResolvedValueOnce({ companyId: COMPANY, aiAssistsPerUserOverride: null, aiAssistsCompanyCap: null });
        const response = res();
        await run('post', '/allowance', req({ body: { companyId: COMPANY, aiAssistsPerUserOverride: null, aiAssistsCompanyCap: null } }), response);

        expect(response.statusCode).toBe(200);
        expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({
            before: { aiAssistsPerUserOverride: 25, aiAssistsCompanyCap: 100 },
            after: { aiAssistsPerUserOverride: null, aiAssistsCompanyCap: null },
        }), mocks.tx);
    });

    it.each([
        ['negative per-user', { aiAssistsPerUserOverride: -1, aiAssistsCompanyCap: null }],
        ['fractional per-user', { aiAssistsPerUserOverride: 1.5, aiAssistsCompanyCap: null }],
        ['string per-user', { aiAssistsPerUserOverride: '5', aiAssistsCompanyCap: null }],
        ['per-user above the bound', { aiAssistsPerUserOverride: 1_000_001, aiAssistsCompanyCap: null }],
        ['negative cap', { aiAssistsPerUserOverride: null, aiAssistsCompanyCap: -5 }],
        ['cap above the bound', { aiAssistsPerUserOverride: null, aiAssistsCompanyCap: 1_000_001 }],
        ['missing cap key', { aiAssistsPerUserOverride: 5 }],
        ['missing per-user key', { aiAssistsCompanyCap: 5 }],
    ])('POST rejects %s before any write', async (_name, body) => {
        const response = res();
        await run('post', '/allowance', req({ body: { companyId: COMPANY, ...body } }), response);
        expect(response.statusCode).toBe(400);
        expect(mocks.transaction).not.toHaveBeenCalled();
        expect(mocks.saveAllowance).not.toHaveBeenCalled();
    });

    it('POST rejects a malformed company id and accepts zero as a real value', async () => {
        const bad = res();
        await run('post', '/allowance', req({ body: { companyId: 'x', aiAssistsPerUserOverride: 1, aiAssistsCompanyCap: null } }), bad);
        expect(bad.statusCode).toBe(400);

        const zero = res();
        await run('post', '/allowance', req({ body: { companyId: COMPANY, aiAssistsPerUserOverride: 0, aiAssistsCompanyCap: 0 } }), zero);
        expect(zero.statusCode).toBe(200);
    });

    it('POST fails closed when audit persistence fails, and audits service failures', async () => {
        mocks.audit.mockRejectedValueOnce(new Error('audit down'));
        const failed = res();
        await run('post', '/allowance', req({ body: { companyId: COMPANY, aiAssistsPerUserOverride: 5, aiAssistsCompanyCap: null } }), failed);
        expect(failed.statusCode).toBe(500);
        expect(failed.body.error.code).toBe('ADMIN_AUDIT_FAILED');

        vi.clearAllMocks();
        mocks.audit.mockResolvedValue({ id: 'audit-1' });
        mocks.transaction.mockImplementation(async (callback: (client: typeof mocks.tx) => unknown) => callback(mocks.tx));
        mocks.tx.aiUsageQuota.findFirst.mockResolvedValue(null);
        mocks.saveAllowance.mockRejectedValueOnce(new Error('COMPANY_NOT_FOUND'));
        const missing = res();
        await run('post', '/allowance', req({ body: { companyId: COMPANY, aiAssistsPerUserOverride: 5, aiAssistsCompanyCap: null } }), missing);
        expect(missing.statusCode).toBe(400);
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
            action: 'AI_ALLOWANCE_SAVE', result: { outcome: 'failure', code: 'COMPANY_NOT_FOUND' },
        }), undefined);
    });
});
