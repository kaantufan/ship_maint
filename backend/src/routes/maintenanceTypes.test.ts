import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { createMockPersonnel, createMockReq, createMockRes } from '../__tests__/helpers';

const { mockGetTenantPrisma } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mockGetTenantPrisma,
}));

vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    validateMaintenanceTypeCreate: [],
    validateMaintenanceTypeUpdate: [],
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));

import router from './maintenanceTypes';

type RouteLayer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...args: unknown[]) => unknown }> } };

function getRouteHandler(method: string, path: string) {
    for (const layer of (router as unknown as { stack: RouteLayer[] }).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

let db: MockPrismaClient;

beforeEach(() => {
    vi.clearAllMocks();
    db = createMockPrisma();
    mockGetTenantPrisma.mockReturnValue(db);
});

const admin = () => createMockPersonnel({ companyId: 'company-1' });
const duplicate = () => Object.assign(new Error('unique'), { code: 'P2002' });

describe('maintenance type refusal codes', () => {
    it('answers a duplicate name on create with 400 NAME_ALREADY_EXISTS', async () => {
        db.maintenanceType.create.mockRejectedValue(duplicate());
        const res = createMockRes();

        await getRouteHandler('post', '/')(createMockReq({ user: admin(), body: { name: 'Dry Dock' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Maintenance type name already exists' });
    });

    it('answers a duplicate name on update with 400 NAME_ALREADY_EXISTS', async () => {
        db.maintenanceType.findFirst.mockResolvedValue({ id: 'type-1', name: 'Old' });
        db.maintenanceType.update.mockRejectedValue(duplicate());
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(createMockReq({ user: admin(), params: { id: 'type-1' }, body: { name: 'Dry Dock' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Maintenance type name already exists' });
    });

    it('answers deleting a type in use with 400 MAINTENANCE_TYPE_IN_USE and keeps the type', async () => {
        db.maintenanceType.findFirst.mockResolvedValue({ id: 'type-1', _count: { maintenanceRecords: 3 } });
        const res = createMockRes();

        await getRouteHandler('delete', '/:id')(createMockReq({ user: admin(), params: { id: 'type-1' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'MAINTENANCE_TYPE_IN_USE', message: 'Cannot delete: maintenance type is in use' });
        expect(db.maintenanceType.delete).not.toHaveBeenCalled();
    });

    it('deletes a type nothing uses', async () => {
        db.maintenanceType.findFirst.mockResolvedValue({ id: 'type-1', _count: { maintenanceRecords: 0 } });
        db.maintenanceType.delete.mockResolvedValue({ id: 'type-1' });
        const res = createMockRes();

        await getRouteHandler('delete', '/:id')(createMockReq({ user: admin(), params: { id: 'type-1' } }), res);

        expect(res.statusCode).toBe(200);
        expect(db.maintenanceType.delete).toHaveBeenCalledWith({ where: { id: 'type-1' } });
    });
});
