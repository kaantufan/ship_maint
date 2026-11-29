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
    validateFacilityTypeCreate: [],
    validateFacilityTypeUpdate: [],
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));

import router from './facilityTypes';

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

describe('facility type refusal codes', () => {
    it('answers a duplicate name on create with 400 NAME_ALREADY_EXISTS', async () => {
        db.facilityType.create.mockRejectedValue(duplicate());
        const res = createMockRes();

        await getRouteHandler('post', '/')(createMockReq({ user: admin(), body: { name: 'Dry Dock' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Facility type name already exists' });
    });

    it('answers a duplicate name on update with 400 NAME_ALREADY_EXISTS', async () => {
        db.facilityType.findFirst.mockResolvedValue({ id: 'type-1', name: 'Old' });
        db.facilityType.update.mockRejectedValue(duplicate());
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(createMockReq({ user: admin(), params: { id: 'type-1' }, body: { name: 'Dry Dock' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'NAME_ALREADY_EXISTS', message: 'Facility type name already exists' });
    });

    it('answers deleting a type in use with 400 FACILITY_TYPE_IN_USE and keeps the type', async () => {
        db.facilityType.findFirst.mockResolvedValue({ id: 'type-1', _count: { facilities: 3 } });
        const res = createMockRes();

        await getRouteHandler('delete', '/:id')(createMockReq({ user: admin(), params: { id: 'type-1' } }), res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error).toEqual({ code: 'FACILITY_TYPE_IN_USE', message: 'Cannot delete: facility type is in use' });
        expect(db.facilityType.delete).not.toHaveBeenCalled();
    });

    it('deletes a type nothing uses', async () => {
        db.facilityType.findFirst.mockResolvedValue({ id: 'type-1', _count: { facilities: 0 } });
        db.facilityType.delete.mockResolvedValue({ id: 'type-1' });
        const res = createMockRes();

        await getRouteHandler('delete', '/:id')(createMockReq({ user: admin(), params: { id: 'type-1' } }), res);

        expect(res.statusCode).toBe(200);
        expect(db.facilityType.delete).toHaveBeenCalledWith({ where: { id: 'type-1' } });
    });
});
