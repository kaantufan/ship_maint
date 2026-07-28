import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    db: {
        supplier: {
            findFirst: vi.fn(),
            update: vi.fn(),
        },
        inventoryItem: {
            updateMany: vi.fn(),
        },
        $transaction: vi.fn(),
    } as any,
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => mocks.db) }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../middleware', async () => {
    const { requireRole } = await import('../middleware/requireRole');
    return {
        authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
        requireRole,
        validateSupplierCreate: [],
        validateSupplierUpdate: [],
    };
});

import router from './suppliers';

function routeStack(method: string, path: string) {
    const layer = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
    if (!layer) throw new Error(`Route ${method} ${path} not found`);
    return layer.route.stack.map((entry: any) => entry.handle);
}

async function runRoute(method: string, path: string, req: any, res: any) {
    for (const middleware of routeStack(method, path)) {
        let nextCalled = false;
        await middleware(req, res, () => { nextCalled = true; });
        if (!nextCalled) break;
    }
}

describe('supplier deletion cleanup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.db.$transaction.mockImplementation(async (callback: (tx: typeof mocks.db) => unknown) => callback(mocks.db));
        mocks.db.supplier.findFirst.mockResolvedValue({
            id: 'supplier-1',
            name: 'Existing Supplier',
            deletedAt: null,
        });
        mocks.db.inventoryItem.updateMany.mockResolvedValue({ count: 2 });
        mocks.db.supplier.update.mockResolvedValue({ id: 'supplier-1' });
    });

    it('atomically snapshots and unlinks active tenant inventory before soft-deleting the supplier', async () => {
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'supplier-1' },
        });
        const res = createMockRes();

        await runRoute('delete', '/:id', req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ success: true, message: 'Supplier deleted' });
        expect(mocks.db.$transaction).toHaveBeenCalledOnce();
        expect(mocks.db.supplier.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'supplier-1',
                companyId: req.user!.companyId,
                deletedAt: null,
            },
            select: { id: true, name: true },
        });
        expect(mocks.db.inventoryItem.updateMany).toHaveBeenCalledWith({
            where: {
                companyId: req.user!.companyId,
                supplierId: 'supplier-1',
                deletedAt: null,
            },
            data: {
                supplierId: null,
                supplierNameSnapshot: 'Existing Supplier',
            },
        });
        expect(mocks.db.supplier.update).toHaveBeenCalledWith({
            where: { id: 'supplier-1' },
            data: { deletedAt: expect.any(Date) },
        });
        expect(mocks.db.inventoryItem.updateMany.mock.invocationCallOrder[0])
            .toBeLessThan(mocks.db.supplier.update.mock.invocationCallOrder[0]);
    });

    it('returns the canonical 404 without mutating inventory when the active supplier is absent', async () => {
        mocks.db.supplier.findFirst.mockResolvedValue(null);
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'missing' },
        });
        const res = createMockRes();

        await runRoute('delete', '/:id', req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' },
        });
        expect(mocks.db.inventoryItem.updateMany).not.toHaveBeenCalled();
        expect(mocks.db.supplier.update).not.toHaveBeenCalled();
    });

    it('keeps delete admin-only and does not open a transaction for lower roles', async () => {
        const req = createMockReq({
            user: createMockUser({ role: UserRole.MANAGER }),
            params: { id: 'supplier-1' },
        });
        const res = createMockRes();

        await runRoute('delete', '/:id', req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(mocks.db.$transaction).not.toHaveBeenCalled();
    });

    it('returns the canonical error envelope when the atomic cleanup fails', async () => {
        mocks.db.inventoryItem.updateMany.mockRejectedValue(new Error('database failure'));
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'supplier-1' },
        });
        const res = createMockRes();

        await runRoute('delete', '/:id', req, res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: { code: 'SUPPLIER_DELETE_FAILED', message: 'Failed to delete supplier' },
        });
        expect(mocks.db.supplier.update).not.toHaveBeenCalled();
    });
});
