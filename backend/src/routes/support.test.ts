import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const { mockGetTenantPrisma, mockQueueNotice } = vi.hoisted(() => ({ mockGetTenantPrisma: vi.fn(), mockQueueNotice: vi.fn() }));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../services/supportOperatorNotice', () => ({ queueSupportThreadOperatorNotice: mockQueueNotice }));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import supportRouter from './support';

function getRouteHandler(method: string, path: string) {
    const { stack } = supportRouter as unknown as {
        stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...args: unknown[]) => Promise<void> }> } }>;
    };
    for (const layer of stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

const db = { supportThread: { findMany: vi.fn() } };

beforeEach(() => {
    vi.clearAllMocks();
    mockGetTenantPrisma.mockReturnValue(db);
});

describe('support routes error handling', () => {
    it('forwards a database failure to the error handler instead of leaving the request hanging', async () => {
        const failure = new Error('connection reset');
        db.supportThread.findMany.mockRejectedValue(failure);
        const next = vi.fn();

        getRouteHandler('get', '/threads')(createMockReq({ user: createMockUser() }), createMockRes(), next);

        await vi.waitFor(() => expect(next).toHaveBeenCalledWith(failure));
    });

    it('queues the operator notice for a new thread and still answers 201', async () => {
        const thread = { id: 'thread-1', companyId: 'company-1', subject: 'Pump alarm', createdAt: new Date('2026-11-29T09:00:00.000Z'), messages: [] };
        const tenantDb = {
            supportThread: { create: vi.fn().mockResolvedValue(thread) },
            user: { findMany: vi.fn().mockResolvedValue([]) },
            notification: { createMany: vi.fn() },
        };
        mockGetTenantPrisma.mockReturnValue(tenantDb);
        mockQueueNotice.mockResolvedValue(false);
        const res = createMockRes();
        const next = vi.fn();

        getRouteHandler('post', '/threads')(createMockReq({ user: createMockUser(), body: { subject: 'Pump alarm', body: 'It beeps.' } }), res, next);

        await vi.waitFor(() => expect(res.statusCode).toBe(201));
        expect(mockQueueNotice).toHaveBeenCalledWith(thread);
        expect(next).not.toHaveBeenCalled();
    });
});
