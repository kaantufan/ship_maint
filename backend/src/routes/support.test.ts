import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const { mockGetTenantPrisma } = vi.hoisted(() => ({ mockGetTenantPrisma: vi.fn() }));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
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
});
