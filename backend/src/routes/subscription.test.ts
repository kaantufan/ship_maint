import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { summaryMock, usageMock } = vi.hoisted(() => ({
    summaryMock: vi.fn(),
    usageMock: vi.fn(),
}));

vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../services/subscriptionLifecycleService', () => ({ getSubscriptionSummary: summaryMock }));
vi.mock('../services/subscriptionUsageService', () => ({ measureSubscriptionUsage: usageMock }));

import router from './subscription';

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Function }> } };

function handler(routePath: string): Function {
    const route = (router as unknown as { stack: Layer[] }).stack.find((layer) => layer.route?.path === routePath)?.route;
    const found = route?.stack.at(-1)?.handle;
    if (!found) throw new Error(`Missing GET ${routePath}`);
    return found;
}

describe('tenant subscription routes', () => {
    beforeEach(() => vi.clearAllMocks());

    it('is mounted only inside the authenticated v1 tenant router', () => {
        const source = readFileSync(path.resolve(__dirname, 'index.ts'), 'utf8');
        expect(source).toContain("v1.use('/subscription', subscriptionRoutes);");
        expect(source).not.toContain("router.use('/subscription', subscriptionRoutes);");
    });

    it('takes companyId only from the authenticated principal for the summary', async () => {
        summaryMock.mockResolvedValue({ status: 'TRIALING', plan: 'evaluation' });
        const req = createMockReq({ params: { companyId: 'foreign-company' }, query: { companyId: 'foreign-company' } });
        req.user = { id: 'user-1', companyId: 'own-company', role: 'ADMIN' } as never;
        const res = createMockRes();
        await handler('/')(req, res);
        expect(summaryMock).toHaveBeenCalledWith('own-company');
        expect(summaryMock).not.toHaveBeenCalledWith('foreign-company');
        expect(res.body).toEqual({ success: true, data: { status: 'TRIALING', plan: 'evaluation' } });
    });

    it('takes companyId only from the authenticated principal for usage', async () => {
        usageMock.mockResolvedValue({ users: 1, facilities: 0 });
        const req = createMockReq({ query: { companyId: 'foreign-company' } });
        req.user = { id: 'user-1', companyId: 'own-company', role: 'ADMIN' } as never;
        const res = createMockRes();
        await handler('/usage')(req, res);
        expect(usageMock).toHaveBeenCalledWith('own-company');
        expect(res.body).toEqual({ success: true, data: { users: 1, facilities: 0 } });
    });

    it('fails closed without an authenticated tenant principal', async () => {
        const res = createMockRes();
        await handler('/')(createMockReq(), res);
        expect(res.statusCode).toBe(401);
        expect(summaryMock).not.toHaveBeenCalled();
    });
});
