import { describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes } from '../__tests__/helpers';

const { mockPrisma, mockAuth, mockAnalytics } = vi.hoisted(() => ({
    mockPrisma: { adminAuditLog: { create: vi.fn().mockResolvedValue({}) } },
    mockAuth: { authenticateAdmin: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()) },
    mockAnalytics: {
        getOverviewStats: vi.fn(),
        getUsersAnalytics: vi.fn(),
        getUserDetails: vi.fn(),
        getWorksAnalytics: vi.fn(),
        getFeedbackAnalytics: vi.fn(),
        getActivityLogs: vi.fn(),
        getCompanyUsersAnalytics: vi.fn(),
    },
}));

vi.mock('../config/database', () => ({ prisma: mockPrisma }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('../middleware/auth', () => ({ authenticateAdmin: mockAuth.authenticateAdmin }));
vi.mock('../middleware/adminAuthorization', () => ({
    requireAdminPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('express-rate-limit', () => ({ default: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()) }));
vi.mock('../services/analyticsService', () => mockAnalytics);

import router from './adminAnalytics';

function getHandlers(method: string, path: string): Function[] {
    const layer = (router as any).stack.find((entry: any) =>
        entry.route?.path === path && entry.route?.methods[method],
    );
    if (!layer) throw new Error(`No route found for ${method.toUpperCase()} ${path}`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

async function runRoute(method: string, path: string, req: any, res: any): Promise<void> {
    for (const handler of getHandlers(method, path)) {
        let advanced = false;
        await handler(req, res, () => { advanced = true; });
        if (!advanced) return;
    }
}

describe('legacy admin analytics privacy boundary', () => {
    it('blocks PLATFORM_SUPPORT from arbitrary user detail PII', async () => {
        const req = createMockReq({
            adminUser: {
                id: 'support-1',
                email: 'support@example.invalid',
                name: 'Support',
                role: 'PLATFORM_SUPPORT',
            },
            params: { id: '550e8400-e29b-41d4-a716-446655440000' },
        });
        const res = createMockRes();

        await runRoute('get', '/users/:id/details', req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('ADMIN_PERMISSION_DENIED');
        expect(mockAnalytics.getUserDetails).not.toHaveBeenCalled();
    });
});
