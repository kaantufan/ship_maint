import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { createMockPersonnel, createMockReq, createMockRes } from '../__tests__/helpers';

const { mockGetTenantPrisma } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mockGetTenantPrisma,
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    validatePartCreate: [],
    validatePartUpdate: [],
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));

import partsRouter from './parts';

function getRouteHandler(method: string, path: string) {
    for (const layer of (partsRouter as any).stack) {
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

describe('component facility visibility', () => {
    it('defaults to all active parts in an assigned facility without requiring a part assignment', async () => {
        const technician = createMockPersonnel();
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findMany.mockResolvedValue([]);

        const res = createMockRes();
        await getRouteHandler('get', '/')(
            createMockReq({ user: technician, query: {} }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.partAssignment.findFirst).not.toHaveBeenCalled();
        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: { deletedAt: null, isActive: true },
                },
            },
        }));
    });

    it('applies responsibility=mine inside the assigned facility boundary', async () => {
        const technician = createMockPersonnel();
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findMany.mockResolvedValue([]);

        await getRouteHandler('get', '/')(
            createMockReq({ user: technician, query: { responsibility: 'mine' } }),
            createMockRes(),
        );

        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                deletedAt: null,
                assignments: { some: { userId: technician.id } },
                system: {
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: { deletedAt: null, isActive: true },
                },
            },
        }));
    });

    it('returns FACILITY_ACCESS_DENIED before querying an explicitly unassigned facility', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        const res = createMockRes();

        await getRouteHandler('get', '/')(
            createMockReq({
                user: createMockPersonnel(),
                query: { facilityId: 'facility-2' },
            }),
            res,
        );

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({
            error: {
                code: 'FACILITY_ACCESS_DENIED',
                message: 'You do not have access to this facility',
            },
        });
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it.each([
        ['foreign tenant part', 'part-foreign'],
        ['part with a deleted system parent', 'part-deleted-system'],
        ['deleted part', 'part-deleted'],
    ])('returns metadata-safe PART_NOT_FOUND for a %s', async (_label, partId) => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.part.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getRouteHandler('get', '/:id')(
            createMockReq({
                user: createMockPersonnel({ role: UserRole.TECHNICIAN }),
                params: { id: partId },
            }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PART_NOT_FOUND');
        expect(db.part.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: partId,
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facilityId: { in: ['facility-1'] },
                    facility: { deletedAt: null, isActive: true },
                },
            },
        }));
    });
});
