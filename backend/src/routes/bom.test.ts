import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPersonnel, createMockReq, createMockRes } from '../__tests__/helpers';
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
        delete: vi.fn(),
    };
    mockGetTenantPrisma.mockReturnValue(db);
});

describe('BOM component parent scope', () => {
    it('authorizes the component through its active system and assigned facility without PartAssignment', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findFirst.mockResolvedValue({ id: 'part-1' });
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
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: { deletedAt: null, isActive: true },
                },
            },
            select: { id: true },
        });
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('BOM_INVENTORY_SCOPE_UNAVAILABLE');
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
});
