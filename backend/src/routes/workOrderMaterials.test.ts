import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    applyBomToWorkOrder: vi.fn(),
    consumeWorkOrderMaterials: vi.fn(),
    getWorkOrderMaterials: vi.fn(),
    returnWorkOrderMaterial: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../middleware/auth', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../services/workOrderMaterialService', () => ({
    applyBomToWorkOrder: mocks.applyBomToWorkOrder,
    consumeWorkOrderMaterials: mocks.consumeWorkOrderMaterials,
    getWorkOrderMaterials: mocks.getWorkOrderMaterials,
    returnWorkOrderMaterial: mocks.returnWorkOrderMaterial,
    WorkOrderMaterialError: class WorkOrderMaterialError extends Error {
        status = 422;
        code = 'WORK_ORDER_MATERIAL_FAILED';
    },
}));

import router from './workOrderMaterials';

function finalHandler(method: string, path: string) {
    const layer = (router as any).stack.find((candidate: any) => candidate.route?.path === path && candidate.route.methods[method]);
    if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('work-order material routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getTenantPrisma.mockReturnValue({ id: 'tenant-db' });
        mocks.applyBomToWorkOrder.mockResolvedValue({ kind: 'WORK_ORDER_CONSUME', replayed: false });
    });

    it('exposes Apply BOM as an authenticated consume command route', async () => {
        const user = createMockUser({ id: 'tech-1', name: 'Technician', role: 'TECHNICIAN' as any });
        const req = createMockReq({
            user,
            params: { id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' },
            body: { idempotencyKey: 'apply-bom-001' },
        });
        const res = createMockRes();

        await finalHandler('post', '/:id/materials/apply-bom')(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
            success: true,
            data: { kind: 'WORK_ORDER_CONSUME', replayed: false },
        });
        expect(mocks.applyBomToWorkOrder).toHaveBeenCalledWith(
            { id: 'tenant-db' },
            req.params.id,
            req.body,
            expect.objectContaining({ id: 'tech-1', companyId: 'company-1', name: 'Technician' }),
        );
    });

});
