import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma } = vi.hoisted(() => ({
    mockPrisma: {
        $queryRawUnsafe: vi.fn(),
        adminAuditLog: { create: vi.fn().mockResolvedValue({}) },
    },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../middleware/auth', () => ({
    authenticateAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('express-rate-limit', () => ({
    default: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));
vi.mock('../services/analyticsService', () => ({
    getOverviewStats: vi.fn(),
    getUsersAnalytics: vi.fn(),
    getUserDetails: vi.fn(),
    getWorksAnalytics: vi.fn(),
    getFeedbackAnalytics: vi.fn(),
    getActivityLogs: vi.fn(),
    getCompanyUsersAnalytics: vi.fn(),
}));

import router from './adminAnalytics';

function getHandler(method: string, path: string): Function {
    const layer = (router as any).stack.find((entry: any) =>
        entry.route?.path === path && entry.route?.methods[method]
    );
    if (!layer) throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    const handlers = layer.route.stack.map((entry: any) => entry.handle);
    return handlers[handlers.length - 1];
}

describe('admin analytics system health', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPrisma.$queryRawUnsafe
            .mockResolvedValueOnce([{ ok: 1 }])
            .mockResolvedValueOnce([{
                companies: 2,
                users: 4,
                work_orders: 6,
                embeddings: 8,
                ai_logs_24h: 10,
            }])
            .mockResolvedValueOnce([{ failed_24h: 12, locked_now: 2 }]);
    });

    it('counts multiple locked accounts through a derived table instead of a multi-row scalar subquery', async () => {
        const handler = getHandler('get', '/system-health');
        const req = createMockReq({
            adminUser: {
                id: 'admin-1',
                email: 'admin@example.invalid',
                name: 'Platform Admin',
                role: 'PLATFORM_ADMIN',
            },
            query: {},
        });
        const res = createMockRes();

        await handler(req, res);

        expect(res.body).toEqual(expect.objectContaining({
            data: expect.objectContaining({
                checks: expect.objectContaining({
                    security: {
                        failedLogins24h: 12,
                        accountsLockedNow: 2,
                    },
                }),
            }),
        }));

        const securitySql = mockPrisma.$queryRawUnsafe.mock.calls[2][0] as string;
        expect(securitySql).toContain('FROM (');
        expect(securitySql).toContain('GROUP BY email');
        expect(securitySql).toContain('HAVING COUNT(*) >= 5');
        expect(securitySql).toContain('AS locked_accounts');
        expect(securitySql).not.toMatch(/COUNT\(DISTINCT email\)[\s\S]*GROUP BY email/);
    });
});
