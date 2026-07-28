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
    validateSystemCreate: [],
    validateSystemUpdate: [],
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));

import systemsRouter from './systems';

function getRouteHandler(method: string, path: string) {
    for (const layer of (systemsRouter as any).stack) {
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

describe('POST /systems active facility guard', () => {
    it('returns metadata-safe not found and performs zero inserts for an inactive facility', async () => {
        db.facility.findFirst.mockImplementation(async ({ where }: any) => (
            where.isActive === true
                ? null
                : {
                    id: 'facility-inactive',
                    isActive: false,
                    deletedAt: null,
                }
        ));
        const res = createMockRes();

        await getRouteHandler('post', '/')(
            createMockReq({
                user: createMockPersonnel({ companyId: 'company-1' }),
                body: {
                    name: 'Main engine',
                    facilityId: 'facility-inactive',
                },
            }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            success: false,
            error: {
                code: 'FACILITY_NOT_FOUND',
                message: 'Facility not found',
            },
        });
        expect(db.facility.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'facility-inactive',
                companyId: 'company-1',
                isActive: true,
                deletedAt: null,
            },
            select: { id: true },
        });
        expect(db.system.create).not.toHaveBeenCalled();
    });
});
