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
        db.facility.findFirst.mockResolvedValue({
            id: 'facility-inactive',
            isActive: false,
            deletedAt: null,
        });
        db.$queryRaw.mockResolvedValue([{
            id: 'facility-inactive',
            isActive: false,
        }]);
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
        expect(db.$transaction).toHaveBeenCalledOnce();
        const lockQuery = db.$queryRaw.mock.calls[0][0];
        expect(lockQuery.strings.join('?')).toContain('FROM "facilities"');
        expect(lockQuery.strings.join('?')).toContain('"deletedAt" IS NULL');
        expect(lockQuery.strings.join('?')).toContain('FOR UPDATE');
        expect(lockQuery.values).toEqual(['facility-inactive', 'company-1']);
        expect(db.system.create).not.toHaveBeenCalled();
    });

    it('creates under the same transaction after locking and revalidating an active tenant facility', async () => {
        db.$queryRaw.mockResolvedValue([{
            id: 'facility-active',
            isActive: true,
        }]);
        db.system.create.mockResolvedValue({
            id: 'system-1',
            name: 'Main engine',
            facilityId: 'facility-active',
            companyId: 'company-1',
        });
        const res = createMockRes();

        await getRouteHandler('post', '/')(
            createMockReq({
                user: createMockPersonnel({ companyId: 'company-1' }),
                body: {
                    name: 'Main engine',
                    description: ' Propulsion ',
                    facilityId: 'facility-active',
                },
            }),
            res,
        );

        expect(res.statusCode).toBe(201);
        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(db.system.create).toHaveBeenCalledWith({
            data: {
                name: 'Main engine',
                description: 'Propulsion',
                kind: null,
                facilityId: 'facility-active',
                companyId: 'company-1',
            },
            include: { facility: true },
        });
    });

    it('stores the chosen kind, and null for an empty one', async () => {
        db.$queryRaw.mockResolvedValue([{ id: 'facility-active', isActive: true }]);
        db.system.create.mockResolvedValue({ id: 'system-1' });

        for (const [kind, stored] of [['dizel', 'dizel'], ['', null]] as const) {
            db.system.create.mockClear();
            const res = createMockRes();
            await getRouteHandler('post', '/')(
                createMockReq({
                    user: createMockPersonnel({ companyId: 'company-1' }),
                    body: { name: 'Main engine', facilityId: 'facility-active', kind },
                }),
                res,
            );
            expect(res.statusCode).toBe(201);
            expect(db.system.create.mock.calls[0][0].data.kind).toBe(stored);
        }
    });
});

describe('PUT /systems/:id kind', () => {
    const update = async (body: Record<string, unknown>) => {
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        db.system.update.mockResolvedValue({ id: 'system-1' });
        const res = createMockRes();
        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ companyId: 'company-1' }), params: { id: 'system-1' }, body }),
            res,
        );
        expect(res.statusCode).toBe(200);
        return db.system.update.mock.calls[0][0];
    };

    it('sets a kind', async () => {
        expect((await update({ kind: 'pompa' })).data.kind).toBe('pompa');
    });

    it.each(['', null])('clears the kind for %j', async (kind) => {
        expect((await update({ kind })).data.kind).toBeNull();
    });

    it('leaves the kind alone when the body does not mention it', async () => {
        expect((await update({ name: 'Renamed' })).data).toEqual({ name: 'Renamed', description: undefined, kind: undefined });
    });
});

describe('system not found refusals', () => {
    it.each(['put', 'delete'])('answers %s on a missing system with 404 SYSTEM_NOT_FOUND', async (method) => {
        db.system.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getRouteHandler(method, '/:id')(
            createMockReq({ user: createMockPersonnel({ companyId: 'company-1' }), params: { id: 'system-x' }, body: { name: 'X' } }),
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({ code: 'SYSTEM_NOT_FOUND', message: 'System not found' });
        expect(db.system.update).not.toHaveBeenCalled();
    });
});
