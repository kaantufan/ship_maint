import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPersonnel, createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';

const { mockGetTenantPrisma } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    validateBomCreate: [],
    validateBomUpdate: [],
}));
vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));

import bomRouter from './bom';

function getRouteHandler(method: string, path: string) {
    for (const layer of (bomRouter as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

let db: MockPrismaClient & { billOfMaterial: any };

beforeEach(() => {
    vi.clearAllMocks();
    db = createMockPrisma() as typeof db;
    db.billOfMaterial = {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        delete: vi.fn(),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    };
    mockGetTenantPrisma.mockReturnValue(db);
});

describe('BOM component parent scope', () => {
    it('authorizes the component through its active system and assigned facility without PartAssignment', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        const res = createMockRes();

        await getRouteHandler('get', '/:partId/bom')(
            createMockReq({
                user: createMockPersonnel(),
                params: { partId: 'part-1' },
            }),
            res,
        );

        expect(db.partAssignment.findFirst).not.toHaveBeenCalled();
        expect(db.part.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'part-1',
                companyId: 'company-1',
                deletedAt: null,
                system: {
                    companyId: 'company-1',
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: {
                        companyId: 'company-1',
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
            select: {
                id: true,
                system: { select: { facilityId: true } },
            },
        });
        expect(res.statusCode).toBe(200);
        expect(db.billOfMaterial.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                companyId: 'company-1',
                partId: 'part-1',
                part: {
                    companyId: 'company-1',
                    deletedAt: null,
                    system: {
                        companyId: 'company-1',
                        deletedAt: null,
                        facilityId: 'facility-1',
                        facility: {
                            companyId: 'company-1',
                            deletedAt: null,
                            isActive: true,
                        },
                    },
                },
                inventoryItem: {
                    companyId: 'company-1',
                    deletedAt: null,
                    facilityId: 'facility-1',
                    facility: {
                        companyId: 'company-1',
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
        }));
    });

    it('returns PART_NOT_FOUND when the part or its system parent is deleted', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getRouteHandler('get', '/:partId/bom')(
            createMockReq({
                user: createMockPersonnel(),
                params: { partId: 'part-deleted-parent' },
            }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PART_NOT_FOUND');
        expect(db.billOfMaterial.findMany).not.toHaveBeenCalled();
    });

    it.each([
        UserRole.SUPER_ADMIN,
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.TECHNICIAN,
        UserRole.VIEWER,
        UserRole.REQUESTER,
    ])('serves only same-facility BOM inventory rows for %s', async (role) => {
        const admin = role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
        if (!admin) db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        const res = createMockRes();

        await getRouteHandler('get', '/:partId/bom')(
            createMockReq({
                user: createMockUser({ role }),
                params: { partId: 'part-1' },
            }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.billOfMaterial.findMany.mock.calls[0][0].where.inventoryItem)
            .toEqual({
                companyId: 'company-1',
                deletedAt: null,
                facilityId: 'facility-1',
                facility: {
                    companyId: 'company-1',
                    deletedAt: null,
                    isActive: true,
                },
            });
    });

    it('fails closed without querying BOM rows when the actor has no active assignment', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([]);
        db.part.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getRouteHandler('get', '/:partId/bom')(
            createMockReq({
                user: createMockPersonnel({ role: UserRole.TECHNICIAN }),
                params: { partId: 'part-1' },
            }),
            res,
        );

        expect(db.part.findFirst.mock.calls[0][0].where.system.facilityId).toEqual({ in: [] });
        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PART_NOT_FOUND');
        expect(db.billOfMaterial.findMany).not.toHaveBeenCalled();
    });

    it('rejects null, cross-facility, deleted, inactive, and foreign inventory before BOM creation', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.inventoryItem.findFirst.mockResolvedValue(null);

        for (const inventoryItemId of [
            'null-facility-item',
            'cross-facility-item',
            'deleted-item',
            'inactive-facility-item',
            'foreign-tenant-item',
        ]) {
            const res = createMockRes();
            await getRouteHandler('post', '/:partId/bom')(
                createMockReq({
                    user: createMockUser({ role: UserRole.ADMIN }),
                    params: { partId: 'part-1' },
                    body: { inventoryItemId, quantity: '1' },
                }),
                res,
            );

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'INVENTORY_ITEM_NOT_FOUND',
                message: 'Inventory item not found',
            });
        }

        expect(db.inventoryItem.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'foreign-tenant-item',
                companyId: 'company-1',
                deletedAt: null,
                facilityId: 'facility-1',
                facility: {
                    companyId: 'company-1',
                    deletedAt: null,
                    isActive: true,
                },
            },
            select: { id: true },
        });
        expect(db.billOfMaterial.findFirst).not.toHaveBeenCalled();
        expect(db.billOfMaterial.create).not.toHaveBeenCalled();
    });

    it('creates a BOM entry only after part and inventory facilities match', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1' });
        db.billOfMaterial.create.mockResolvedValue({
            id: 'bom-1',
            quantity: '2',
            inventoryItem: { currentStock: '8', minimumStock: '2' },
        });
        const res = createMockRes();

        await getRouteHandler('post', '/:partId/bom')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1' },
                body: { inventoryItemId: 'item-1', quantity: '2' },
            }),
            res,
        );

        expect(res.statusCode).toBe(201);
        expect(db.inventoryItem.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'item-1',
                companyId: 'company-1',
                deletedAt: null,
                facilityId: 'facility-1',
                facility: {
                    companyId: 'company-1',
                    deletedAt: null,
                    isActive: true,
                },
            },
            select: { id: true },
        });
        expect(db.billOfMaterial.create).toHaveBeenCalledTimes(1);
    });

    it('classifies a transaction-time operational-scope race as a canonical conflict', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1' });
        db.billOfMaterial.create.mockRejectedValue(Object.assign(
            new Error('Database constraint failed'),
            {
                code: 'P2004',
                meta: {
                    constraint: 'bill_of_materials_operational_scope_guard',
                    database_error: 'BOM_OPERATIONAL_SCOPE_VIOLATION',
                },
            },
        ));
        const res = createMockRes();

        await getRouteHandler('post', '/:partId/bom')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1' },
                body: { inventoryItemId: 'item-1', quantity: '1' },
            }),
            res,
        );

        expect(res.statusCode).toBe(409);
        expect(res.body.error).toEqual({
            code: 'BOM_OPERATIONAL_SCOPE_CONFLICT',
            message: 'BOM operational scope changed; refresh and retry',
        });
    });

    it('classifies a create-time unique race as the canonical duplicate conflict', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1' });
        db.billOfMaterial.create.mockRejectedValue(Object.assign(new Error('duplicate'), {
            code: 'P2002',
        }));
        const res = createMockRes();

        await getRouteHandler('post', '/:partId/bom')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1' },
                body: { inventoryItemId: 'item-1', quantity: '1' },
            }),
            res,
        );

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('BOM_ENTRY_EXISTS');
    });

    it('classifies a create-time foreign-key race as canonical metadata-safe not-found', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1' });
        db.billOfMaterial.create.mockRejectedValue(Object.assign(new Error('foreign key'), {
            code: 'P2003',
        }));
        const res = createMockRes();

        await getRouteHandler('post', '/:partId/bom')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1' },
                body: { inventoryItemId: 'item-1', quantity: '1' },
            }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({
            code: 'BOM_REFERENCE_NOT_FOUND',
            message: 'Part or inventory item not found',
        });
    });

    it('rejects non-canonical quantities on create before persisting a BOM row', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-1' });
        const res = createMockRes();

        await getRouteHandler('post', '/:partId/bom')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1' },
                body: { inventoryItemId: 'item-1', quantity: '0' },
            }),
            res,
        );

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_DECIMAL');
        expect(db.billOfMaterial.create).not.toHaveBeenCalled();
    });

    it('rejects non-canonical quantities on update before issuing the mutation', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        const res = createMockRes();

        await getRouteHandler('put', '/:partId/bom/:bomId')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1', bomId: 'bom-1' },
                body: { quantity: '-1' },
            }),
            res,
        );

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_DECIMAL');
        expect(db.billOfMaterial.updateMany).not.toHaveBeenCalled();
    });

    it('serializes BOM rows with a null inventory relation without fabricating stock metadata', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.billOfMaterial.findMany.mockResolvedValue([{ id: 'bom-legacy', quantity: '2', inventoryItem: null }]);
        const res = createMockRes();

        await getRouteHandler('get', '/:partId/bom')(
            createMockReq({ user: createMockPersonnel(), params: { partId: 'part-1' } }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([{ id: 'bom-legacy', quantity: '2', inventoryItem: null }]);
    });

    it('returns a conflict when the update succeeds but the re-read loses operational scope', async () => {
        db.part.findFirst.mockResolvedValue({ id: 'part-1', system: { facilityId: 'facility-1' } });
        db.billOfMaterial.updateMany.mockResolvedValue({ count: 1 });
        db.billOfMaterial.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getRouteHandler('put', '/:partId/bom/:bomId')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1', bomId: 'bom-1' },
                body: { notes: 'updated' },
            }),
            res,
        );

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('BOM_OPERATIONAL_SCOPE_CONFLICT');
    });

    it('re-scopes the successful PUT read before serializing inventory stock', async () => {
        db.part.findFirst.mockResolvedValue({
            id: 'part-1',
            system: { facilityId: 'facility-1' },
        });
        db.billOfMaterial.updateMany.mockResolvedValue({ count: 1 });
        db.billOfMaterial.findFirst.mockResolvedValue({
            id: 'bom-1',
            quantity: '2',
            inventoryItem: { currentStock: 8, minimumStock: 2 },
        });
        const res = createMockRes();

        await getRouteHandler('put', '/:partId/bom/:bomId')(
            createMockReq({
                user: createMockUser({ role: UserRole.ADMIN }),
                params: { partId: 'part-1', bomId: 'bom-1' },
            body: { quantity: '2' },
            }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.billOfMaterial.findFirst).toHaveBeenCalledTimes(1);
        expect(db.billOfMaterial.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'bom-1',
                companyId: 'company-1',
                partId: 'part-1',
                part: {
                    companyId: 'company-1',
                    deletedAt: null,
                    system: {
                        companyId: 'company-1',
                        deletedAt: null,
                        facilityId: 'facility-1',
                        facility: {
                            companyId: 'company-1',
                            deletedAt: null,
                            isActive: true,
                        },
                    },
                },
                inventoryItem: {
                    companyId: 'company-1',
                    deletedAt: null,
                    facilityId: 'facility-1',
                    facility: {
                        companyId: 'company-1',
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
            include: {
                inventoryItem: {
                    select: {
                        id: true,
                        name: true,
                        partNumber: true,
                        unit: true,
                        currentStock: true,
                        minimumStock: true,
                    },
                },
            },
        });
    });

    it.each([
        ['put', 'updateMany'],
        ['delete', 'deleteMany'],
    ] as const)(
        'fails closed for hostile legacy BOM relations on %s without serializing inventory stock',
        async (method, mutation) => {
            db.part.findFirst.mockResolvedValue({
                id: 'part-1',
                system: { facilityId: 'facility-1' },
            });
            db.billOfMaterial[mutation].mockResolvedValue({ count: 0 });
            db.billOfMaterial.update.mockResolvedValue({
                id: 'bom-legacy',
                inventoryItem: { currentStock: 999, minimumStock: 1 },
            });
            const res = createMockRes();

            await getRouteHandler(method, '/:partId/bom/:bomId')(
                createMockReq({
                    user: createMockUser({ role: UserRole.ADMIN }),
                    params: { partId: 'part-1', bomId: 'bom-legacy' },
                    body: method === 'put' ? { quantity: '2' } : {},
                }),
                res,
            );

            expect(res.statusCode).toBe(404);
            expect(res.body.error.code).toBe('BOM_ENTRY_NOT_FOUND');
            expect(db.billOfMaterial[mutation]).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    id: 'bom-legacy',
                    companyId: 'company-1',
                    partId: 'part-1',
                    part: expect.objectContaining({
                        companyId: 'company-1',
                        deletedAt: null,
                    }),
                    inventoryItem: expect.objectContaining({
                        companyId: 'company-1',
                        deletedAt: null,
                        facilityId: 'facility-1',
                    }),
                }),
            }));
            expect(db.billOfMaterial.update).not.toHaveBeenCalled();
            expect(res.body.data).toBeUndefined();
        },
    );
});
