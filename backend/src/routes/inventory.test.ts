import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    db: {},
    recordStockMovement: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(() => mocks.db),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('../middleware', async () => {
    const { requireRole } = await import('../middleware/requireRole');
    const { validateInventoryItemCreate, validateInventoryItemUpdate, validateStockMovement } = await import('../middleware/validators');
    return {
        authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
        requireRole,
        validateInventoryItemCreate,
        validateInventoryItemUpdate,
        validateStockMovement,
    };
});

vi.mock('../services/inventoryService', () => ({
    createInventoryItem: vi.fn(),
    recordStockMovement: mocks.recordStockMovement,
}));

vi.mock('../services/workOrderService', () => ({
    BusinessRuleError: class BusinessRuleError extends Error {},
    OptimisticLockError: class OptimisticLockError extends Error {},
}));

import router from './inventory';
import { BusinessRuleError, OptimisticLockError } from '../services/workOrderService';

function routeStack(method: string, path: string) {
    for (const layer of (router as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

async function runRoute(method: string, path: string, req: any, res: any) {
    for (const middleware of routeStack(method, path)) {
        let nextCalled = false;
        await middleware(req, res, () => {
            nextCalled = true;
        });
        if (!nextCalled) break;
    }
}

const validMovement = {
    type: 'OUT',
    quantity: 2,
    reason: 'Used during maintenance',
    expectedVersion: 7,
};

describe('inventory stock movement contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.recordStockMovement.mockResolvedValue({ id: 'movement-1' });
    });

    it.each([
        UserRole.VIEWER,
        UserRole.REQUESTER,
        UserRole.TECHNICIAN,
        UserRole.MANAGER,
    ])('denies %s before recording a stock movement', async (role) => {
        const req = createMockReq({
            user: createMockUser({ role }),
            params: { id: 'item-1' },
            body: { ...validMovement },
        });
        const res = createMockRes();

        await runRoute('post', '/:id/movements', req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
        expect(mocks.recordStockMovement).not.toHaveBeenCalled();
    });

    it.each([UserRole.ADMIN, UserRole.SUPER_ADMIN])(
        'allows %s to record a stock movement with the expected item version',
        async (role) => {
            const req = createMockReq({
                user: createMockUser({ role }),
                params: { id: 'item-1' },
                body: { ...validMovement },
            });
            const res = createMockRes();

            await runRoute('post', '/:id/movements', req, res);

            expect(res.statusCode).toBe(201);
            expect(mocks.recordStockMovement).toHaveBeenCalledWith(
                mocks.db,
                'item-1',
                validMovement,
                req.user,
            );
        },
    );

    it.each([
        ['workOrderId', '6e16f9ea-6851-4c1d-beca-344f54ca6f26'],
        ['maintenanceRecordId', '321ef544-52c9-4f92-96ef-24072742abf1'],
        ['parentReferenceId', 'f3f710bb-a7d6-41dc-abcc-a24ba0698d6a'],
    ])('fails closed when a client supplies %s', async (field, value) => {
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'item-1' },
            body: { ...validMovement, [field]: value },
        });
        const res = createMockRes();

        await runRoute('post', '/:id/movements', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('UNSUPPORTED_STOCK_MOVEMENT_FIELDS');
        expect(mocks.recordStockMovement).not.toHaveBeenCalled();
    });

    it('requires expectedVersion before recording a stock movement', async () => {
        const { expectedVersion: _expectedVersion, ...withoutVersion } = validMovement;
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'item-1' },
            body: withoutVersion,
        });
        const res = createMockRes();

        await runRoute('post', '/:id/movements', req, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual(expect.objectContaining({
            code: 'INVALID_STOCK_MOVEMENT',
            message: 'Validation failed',
        }));
        expect(mocks.recordStockMovement).not.toHaveBeenCalled();
    });

    it.each([
        [new BusinessRuleError('Inventory item not found'), 404, 'INVENTORY_ITEM_NOT_FOUND'],
        [new BusinessRuleError('Insufficient stock'), 400, 'STOCK_MOVEMENT_REJECTED'],
        [new OptimisticLockError('Stock changed'), 409, 'INVENTORY_VERSION_CONFLICT'],
        [new Error('database unavailable'), 500, 'STOCK_MOVEMENT_FAILED'],
    ])('returns a canonical error envelope for %s', async (error, status, code) => {
        mocks.recordStockMovement.mockRejectedValueOnce(error);
        const req = createMockReq({
            user: createMockUser({ role: UserRole.ADMIN }),
            params: { id: 'item-1' },
            body: { ...validMovement },
        });
        const res = createMockRes();

        await runRoute('post', '/:id/movements', req, res);

        expect(res.statusCode).toBe(status);
        expect(res.body).toEqual({
            error: {
                code,
                message: expect.any(String),
            },
        });
    });
});
