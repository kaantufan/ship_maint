import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma, UserRole } from '@prisma/client';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
    db: {
        inventoryItem: { findMany: vi.fn(), findFirst: vi.fn() },
        stockMovement: { findMany: vi.fn() },
        supplier: { findMany: vi.fn() },
    } as any,
    accessible: vi.fn(),
    assertFacility: vi.fn(),
    create: vi.fn(), update: vi.fn(), remove: vi.fn(), adjust: vi.fn(), assign: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn(() => mocks.db) }));
vi.mock('../config/logger', () => ({ default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('../services/facilityScopeService', async () => {
    const actual = await vi.importActual<any>('../services/facilityScopeService');
    return { ...actual, getAccessibleFacilityIds: mocks.accessible, assertEntityFacilityAccess: mocks.assertFacility };
});
vi.mock('../middleware', async () => {
    const { requireRole } = await import('../middleware/requireRole');
    const validators = await import('../middleware/validators');
    return { authenticate: (_req: unknown, _res: unknown, next: () => void) => next(), requireRole, ...validators };
});
vi.mock('../services/inventoryService', async () => {
    const actual = await vi.importActual<any>('../services/inventoryService');
    return {
        ...actual,
        createInventoryItem: mocks.create,
        updateInventoryItem: mocks.update,
        deleteInventoryItem: mocks.remove,
        recordInventoryAdjustment: mocks.adjust,
        assignLegacyInventoryFacility: mocks.assign,
    };
});

import router from './inventory';
import { InventoryServiceError } from '../services/inventoryService';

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

const facilityId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
const key = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
const adjustment = { type: 'REMOVE', quantity: '2', reason: 'used', expectedVersion: 1, idempotencyKey: key };

describe('CP2 facility-scoped inventory routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.accessible.mockResolvedValue(null);
        mocks.db.inventoryItem.findMany.mockResolvedValue([]);
        mocks.db.inventoryItem.findFirst.mockResolvedValue(null);
        mocks.db.stockMovement.findMany.mockResolvedValue([]);
        mocks.db.supplier.findMany.mockResolvedValue([]);
        mocks.create.mockResolvedValue({ id: 'item-1' });
        mocks.update.mockResolvedValue({ id: 'item-1' });
        mocks.remove.mockResolvedValue({ id: 'item-1', version: 2 });
        mocks.adjust.mockResolvedValue({ kind: 'ADJUSTMENT', replayed: false });
        mocks.assign.mockResolvedValue({ kind: 'ASSIGN_FACILITY', replayed: false });
    });

    it('declares static capability and reconciliation routes before /:id', () => {
        const paths = (router as any).stack.filter((layer: any) => layer.route).map((layer: any) => layer.route.path);
        expect(paths.indexOf('/capabilities')).toBeLessThan(paths.indexOf('/:id'));
        expect(paths.indexOf('/legacy-unassigned')).toBeLessThan(paths.indexOf('/:id'));
        expect(paths.indexOf('/:id/assign-facility')).toBeLessThan(paths.indexOf('/:id'));
    });

    it.each([
        [UserRole.SUPER_ADMIN, true], [UserRole.ADMIN, true], [UserRole.MANAGER, false],
        [UserRole.TECHNICIAN, false], [UserRole.VIEWER, false], [UserRole.REQUESTER, false],
    ])('computes immutable server capabilities for %s', async (role, allowed) => {
        const req = createMockReq({ user: createMockUser({ role }) });
        const res = createMockRes();
        await runRoute('get', '/capabilities', req, res);
        expect(res.body.data).toEqual({ view: true, adjust: allowed, manageCatalog: allowed, assignLegacyFacility: allowed });
    });

    it.each([UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'rejects %s before hostile adjustment body validation', async (role) => {
            const req = createMockReq({ user: createMockUser({ role }), params: { id: 'item-1' }, body: { type: 'TRANSFER', quantity: '2' } });
            const res = createMockRes();
            await runRoute('post', '/:id/movements', req, res);
            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
            expect(mocks.adjust).not.toHaveBeenCalled();
        },
    );

    it.each([UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'rejects every catalog/mapping mutation for %s before validation', async (role) => {
            for (const [method, path] of [
                ['post', '/'], ['put', '/:id'], ['delete', '/:id'], ['post', '/:id/assign-facility'],
            ] as const) {
                const req = createMockReq({ user: createMockUser({ role }), params: { id: 'item-1' }, body: { hostile: true } });
                const res = createMockRes();
                await runRoute(method, path, req, res);
                expect(res.statusCode).toBe(403);
                expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
            }
            expect(mocks.create).not.toHaveBeenCalled();
            expect(mocks.update).not.toHaveBeenCalled();
            expect(mocks.remove).not.toHaveBeenCalled();
            expect(mocks.assign).not.toHaveBeenCalled();
        },
    );

    it.each([UserRole.ADMIN, UserRole.SUPER_ADMIN])('allows %s to submit an exact adjustment', async (role) => {
        const req = createMockReq({ user: createMockUser({ role }), params: { id: 'item-1' }, body: adjustment });
        const res = createMockRes();
        await runRoute('post', '/:id/movements', req, res);
        expect(res.statusCode).toBe(201);
        expect(mocks.adjust).toHaveBeenCalledWith(mocks.db, 'item-1', adjustment, req.user);
    });

    it('accepts the exact serialized catalog create payload from the inventory page', async () => {
        const body = {
            name: 'Neryth Diagnostic',
            partNumber: 'NRY-DIAG',
            description: null,
            unit: 'pcs',
            minimumStock: '0',
            location: null,
            supplierId: null,
            facilityId,
        };
        const req = createMockReq({ user: createMockUser({ role: UserRole.ADMIN }), body });
        const res = createMockRes();
        await runRoute('post', '/', req, res);
        expect(res.statusCode).toBe(201);
        expect(mocks.create).toHaveBeenCalledWith(mocks.db, body, req.user);
    });

    it('returns 200 rather than 201 for a persisted replay', async () => {
        mocks.adjust.mockResolvedValue({ kind: 'ADJUSTMENT', replayed: true });
        const req = createMockReq({ user: createMockUser(), params: { id: 'item-1' }, body: adjustment });
        const res = createMockRes();
        await runRoute('post', '/:id/movements', req, res);
        expect(res.statusCode).toBe(200);
    });

    it.each(['IN', 'OUT', 'TRANSFER', 'ADJUSTMENT'])('rejects legacy %s operation canonically', async (type) => {
        const req = createMockReq({ user: createMockUser(), params: { id: 'item-1' }, body: { ...adjustment, type } });
        const res = createMockRes();
        await runRoute('post', '/:id/movements', req, res);
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ error: { code: 'UNSUPPORTED_INVENTORY_OPERATION', message: expect.any(String) } });
        expect(mocks.adjust).not.toHaveBeenCalled();
    });

    it('rejects generic parent IDs, caller-owned fields and non-canonical decimal quantities', async () => {
        for (const body of [
            { ...adjustment, workOrderId: facilityId },
            { ...adjustment, currentStock: 8 },
            { ...adjustment, quantity: 2 },
            { ...adjustment, quantity: 1.5 },
            { ...adjustment, quantity: '02' },
            { ...adjustment, quantity: '9999999999999999' },
        ]) {
            const req = createMockReq({ user: createMockUser(), params: { id: 'item-1' }, body });
            const res = createMockRes();
            await runRoute('post', '/:id/movements', req, res);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_INVENTORY_COMMAND');
        }
        expect(mocks.adjust).not.toHaveBeenCalled();
    });

    it('returns an empty list for a non-admin with no facility assignment', async () => {
        mocks.accessible.mockResolvedValue([]);
        const req = createMockReq({ user: createMockUser({ role: UserRole.TECHNICIAN }) });
        const res = createMockRes();
        await runRoute('get', '/', req, res);
        expect(res.statusCode).toBe(200);
        expect(mocks.db.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: expect.objectContaining({ in: [] }) }),
        }));
    });

    it('evaluates low-stock and shortage filters with exact Prisma Decimal semantics', async () => {
        const items = [
            { id: 'healthy', name: 'Healthy', currentStock: new Prisma.Decimal('10'), minimumStock: new Prisma.Decimal('2') },
            { id: 'low', name: 'Low', currentStock: new Prisma.Decimal('2'), minimumStock: new Prisma.Decimal('10') },
            { id: 'zero', name: 'Zero', currentStock: new Prisma.Decimal('0'), minimumStock: new Prisma.Decimal('1') },
        ];
        mocks.db.inventoryItem.findMany.mockResolvedValue(items);

        const lowStockRes = createMockRes();
        await runRoute('get', '/', createMockReq({
            user: createMockUser(),
            query: { lowStock: 'true' },
        }), lowStockRes);
        expect(lowStockRes.statusCode).toBe(200);
        expect(lowStockRes.body.data.map((item: any) => item.id)).toEqual(['low', 'zero']);

        const shortageRes = createMockRes();
        await runRoute('get', '/', createMockReq({
            user: createMockUser(),
            query: { shortageOnly: 'true' },
        }), shortageRes);
        expect(shortageRes.statusCode).toBe(200);
        expect(shortageRes.body.data.map((item: any) => item.id)).toEqual(['zero']);
    });

    it('turns an explicit inaccessible/invalid selector into indistinguishable 403', async () => {
        mocks.accessible.mockResolvedValue([facilityId]);
        for (const selector of ['not-a-uuid', 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33']) {
            if (selector !== 'not-a-uuid') mocks.assertFacility.mockRejectedValueOnce({ code: 'FACILITY_ACCESS_DENIED' });
            const req = createMockReq({ user: createMockUser({ role: UserRole.TECHNICIAN }), query: { facilityId: selector } });
            const res = createMockRes();
            await runRoute('get', '/', req, res);
            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
        }
    });

    it('uses metadata-safe 404 for unknown, cross-facility and quarantined direct IDs', async () => {
        mocks.accessible.mockResolvedValue([facilityId]);
        for (const path of ['/:id', '/:id/movements']) {
            const req = createMockReq({ user: createMockUser({ role: UserRole.TECHNICIAN }), params: { id: 'foreign-or-null' } });
            const res = createMockRes();
            await runRoute('get', path, req, res);
            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('INVENTORY_ITEM_NOT_FOUND');
        }
    });

    it('keeps legacy reconciliation admin-only and quarantined from normal list', async () => {
        const denied = createMockRes();
        await runRoute('get', '/legacy-unassigned', createMockReq({ user: createMockUser({ role: UserRole.MANAGER }) }), denied);
        expect(denied.statusCode).toBe(403);
        const allowed = createMockRes();
        await runRoute('get', '/legacy-unassigned', createMockReq({ user: createMockUser({ role: UserRole.ADMIN }) }), allowed);
        expect(mocks.db.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { deletedAt: null, facilityId: null } }));
    });

    it('batch-hydrates supplier summaries through the tenant-scoped delegate', async () => {
        const rawItem = { id: 'item-1', name: 'Bolt', facilityId, supplierId: 'supplier-1' };
        mocks.db.inventoryItem.findMany.mockResolvedValue([rawItem]);
        mocks.db.supplier.findMany.mockResolvedValue([{ id: 'supplier-1', name: 'Safe supplier' }]);
        const listRes = createMockRes();
        await runRoute('get', '/', createMockReq({ user: createMockUser() }), listRes);
        expect(mocks.db.inventoryItem.findMany.mock.calls.at(-1)?.[0]).not.toHaveProperty('include.supplier');
        expect(mocks.db.supplier.findMany).toHaveBeenCalledWith({
            where: { id: { in: ['supplier-1'] }, deletedAt: null }, select: { id: true, name: true },
        });
        expect(listRes.body.data[0].supplier).toEqual({ id: 'supplier-1', name: 'Safe supplier' });

        mocks.db.inventoryItem.findFirst.mockResolvedValue(rawItem);
        const detailRes = createMockRes();
        await runRoute('get', '/:id', createMockReq({ user: createMockUser(), params: { id: 'item-1' } }), detailRes);
        expect(mocks.db.inventoryItem.findFirst.mock.calls.at(-1)?.[0]).not.toHaveProperty('include.supplier');
        expect(detailRes.body.data.supplier).toEqual({ id: 'supplier-1', name: 'Safe supplier' });

        const legacyRes = createMockRes();
        await runRoute('get', '/legacy-unassigned', createMockReq({ user: createMockUser() }), legacyRes);
        expect(mocks.db.inventoryItem.findMany.mock.calls.at(-1)?.[0]).not.toHaveProperty('include.supplier');
        expect(legacyRes.body.data[0].supplier).toEqual({ id: 'supplier-1', name: 'Safe supplier' });
    });

    it('requires facility on create and expectedVersion on catalog writes', async () => {
        const cases: Array<[string, string, any]> = [
            ['post', '/', { name: 'Bolt' }],
            ['put', '/:id', { name: 'Bolt' }],
            ['delete', '/:id', {}],
        ];
        for (const [method, path, body] of cases) {
            const req = createMockReq({ user: createMockUser(), params: { id: 'item-1' }, body });
            const res = createMockRes();
            await runRoute(method, path, req, res);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_INVENTORY_COMMAND');
        }
    });

    it('maps service errors without leaking alternate envelopes', async () => {
        mocks.adjust.mockRejectedValue(new InventoryServiceError(409, 'INSUFFICIENT_STOCK', 'Insufficient stock'));
        const req = createMockReq({ user: createMockUser(), params: { id: 'item-1' }, body: adjustment });
        const res = createMockRes();
        await runRoute('post', '/:id/movements', req, res);
        expect(res.body).toEqual({ error: { code: 'INSUFFICIENT_STOCK', message: 'Insufficient stock' } });
    });

    it('returns the exact canonical 500 envelope', async () => {
        mocks.adjust.mockRejectedValue(new Error('database secret'));
        const req = createMockReq({ user: createMockUser(), params: { id: 'item-1' }, body: adjustment });
        const res = createMockRes();
        await runRoute('post', '/:id/movements', req, res);
        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({ error: { code: 'INVENTORY_OPERATION_FAILED', message: 'Failed to adjust inventory' } });
    });
});
