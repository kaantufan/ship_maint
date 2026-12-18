import { UserRole } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { createMockPersonnel, createMockReq, createMockRes } from '../__tests__/helpers';

const { mockGetTenantPrisma, mockQuota } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockQuota: vi.fn(async () => ({ allowed: true, current: 0, max: 100 })),
}));

vi.mock('../services/tenantQuotaService', () => ({
    lockAndCheckTenantQuota: mockQuota,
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

import partsRouter, { derivePartSchedule, type PartScheduleState } from './parts';

function getRouteHandler(method: string, path: string) {
    for (const layer of (partsRouter as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

let db: MockPrismaClient & { runningHoursLog: { create: ReturnType<typeof vi.fn> } };

beforeEach(() => {
    vi.clearAllMocks();
    db = Object.assign(createMockPrisma(), { runningHoursLog: { create: vi.fn().mockResolvedValue({ id: 'log-1' }) } });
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

describe('GET /parts maintenance status (one due-state rule, utils/maintenanceDue.ts)', () => {
    afterEach(() => vi.useRealTimers());

    it('maps the shared rule to OVERDUE / WARNING / OK: due today is not overdue, hours at the threshold are, warning 0 means 0', async () => {
        const now = Date.UTC(2026, 10, 29, 10);
        const today = new Date(Date.UTC(2026, 10, 29));
        vi.useFakeTimers({ now, toFake: ['Date'] });
        const base = { warningDaysBefore: 7, runningHoursEnabled: false, currentRunningHours: 0, nextMaintenanceHours: null, warningHoursBefore: 50, system: { facility: { id: 'f', name: 'F' } }, maintenanceRecords: [] };
        db.part.findMany.mockResolvedValue([
            { ...base, id: 'today', nextMaintenanceDate: today },
            { ...base, id: 'yesterday', nextMaintenanceDate: new Date(today.getTime() - 24 * 60 * 60 * 1000) },
            { ...base, id: 'at-threshold', nextMaintenanceDate: null, runningHoursEnabled: true, currentRunningHours: 1500, nextMaintenanceHours: 1500 },
            { ...base, id: 'warning-zero', nextMaintenanceDate: null, runningHoursEnabled: true, currentRunningHours: 1490, nextMaintenanceHours: 1500, warningHoursBefore: 0 },
            { ...base, id: 'hours-soon', nextMaintenanceDate: null, runningHoursEnabled: true, currentRunningHours: 1490, nextMaintenanceHours: 1500 },
        ]);
        const res = createMockRes();
        await getRouteHandler('get', '/')(createMockReq({ user: createMockPersonnel(), query: {} }), res);
        const byId = Object.fromEntries((res.body as { data: Array<{ id: string }> }).data.map((part) => [part.id, part]));
        expect(byId.today).toMatchObject({ maintenanceStatus: 'WARNING', daysRemaining: 0, hoursStatus: 'OK' });
        expect(byId.yesterday).toMatchObject({ maintenanceStatus: 'OVERDUE', daysRemaining: -1 });
        expect(byId['at-threshold']).toMatchObject({ maintenanceStatus: 'OVERDUE', hoursStatus: 'OVERDUE', hoursRemaining: 0 });
        expect(byId['warning-zero']).toMatchObject({ maintenanceStatus: 'OK', hoursStatus: 'OK', hoursRemaining: 10 });
        expect(byId['hours-soon']).toMatchObject({ maintenanceStatus: 'WARNING', hoursStatus: 'WARNING' });
    });
});
describe('POST /parts failure response', () => {
    it('does not echo database error details to the client', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        db.part.create.mockRejectedValue(new Error('Foreign key constraint failed on the field: `parts_systemId_fkey (index)`'));
        const res = createMockRes();

        await getRouteHandler('post', '/')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), body: { name: 'Pump', systemId: 'system-1' } }),
            res,
        );

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({ error: { code: 'PART_CREATE_FAILED', message: 'Failed to create part' } });
    });
});

describe('POST /parts equipment limit', () => {
    it('re-checks the equipment quota under the company lock and creates the part when it fits', async () => {
        const admin = createMockPersonnel({ role: UserRole.ADMIN });
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        db.part.create.mockResolvedValue({ id: 'part-1' });
        const res = createMockRes();

        await getRouteHandler('post', '/')(createMockReq({ user: admin, body: { name: 'Pump', systemId: 'system-1' } }), res);

        expect(res.statusCode).toBe(201);
        expect(mockQuota).toHaveBeenCalledWith(db, admin.companyId, 'equipment');
        expect(mockQuota.mock.invocationCallOrder[0]).toBeLessThan(db.part.create.mock.invocationCallOrder[0]);
    });

    it('refuses with EQUIPMENT_LIMIT_REACHED and creates nothing at the limit', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        mockQuota.mockResolvedValueOnce({ allowed: false, current: 100, max: 100 });
        const res = createMockRes();

        await getRouteHandler('post', '/')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), body: { name: 'Pump', systemId: 'system-1' } }),
            res,
        );

        expect(res.statusCode).toBe(403);
        expect(res.body).toMatchObject({
            error: { code: 'EQUIPMENT_LIMIT_REACHED' },
            details: { current: 100, max: 100, requested: 1 },
        });
        expect(db.part.create).not.toHaveBeenCalled();
    });
});

describe('PUT /parts/:id optimistic concurrency', () => {
    it('allows exactly one update for two requests carrying the same observed version', async () => {
        const companyId = 'company-1';
        const partId = 'part-cas';
        let persisted = {
            id: partId,
            companyId,
            name: 'Original name',
            version: 1,
            deletedAt: null,
        };

        db.part.findFirst.mockImplementation(async ({ where }: any) => {
            if (where.id !== partId || where.companyId !== companyId) return null;
            if (where.version !== undefined && where.version !== persisted.version) return null;
            return { ...persisted };
        });
        db.part.updateMany.mockImplementation(async ({ where, data }: any) => {
            if (
                where.id !== partId
                || where.companyId !== companyId
                || where.version !== persisted.version
            ) {
                return { count: 0 };
            }
            persisted = {
                ...persisted,
                name: data.name,
                version: persisted.version + data.version.increment,
            };
            return { count: 1 };
        });

        const handler = getRouteHandler('put', '/:id');
        const firstRes = createMockRes();
        const secondRes = createMockRes();

        await Promise.all([
            handler(
                createMockReq({
                    user: createMockPersonnel({ companyId }),
                    params: { id: partId },
                    body: { name: 'First edit', expectedVersion: 1 },
                }),
                firstRes,
            ),
            handler(
                createMockReq({
                    user: createMockPersonnel({ companyId }),
                    params: { id: partId },
                    body: { name: 'Second edit', expectedVersion: 1 },
                }),
                secondRes,
            ),
        ]);

        expect([firstRes.statusCode, secondRes.statusCode].sort()).toEqual([200, 409]);
        expect([firstRes.body, secondRes.body]).toContainEqual({
            success: false,
            error: {
                code: 'OPTIMISTIC_LOCK',
                message: 'Part changed; refresh and retry',
            },
        });
        expect(persisted.version).toBe(2);
        expect(db.part.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                id: partId,
                companyId,
                version: 1,
                deletedAt: null,
                system: {
                    companyId,
                    deletedAt: null,
                    facility: {
                        companyId,
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
            data: expect.objectContaining({
                version: { increment: 1 },
            }),
        }));
        expect(db.$transaction).toHaveBeenCalledTimes(2);
    });
});

describe('equipment entered with its real maintenance state (audit item 2)', () => {
    const admin = () => createMockPersonnel({ role: UserRole.ADMIN });
    const base: PartScheduleState = {
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
        lastMaintenanceDate: null,
        maintenanceIntervalDays: 90,
        runningHoursEnabled: false,
        currentRunningHours: 0,
        lastMaintenanceHours: null,
        maintenanceIntervalHours: null,
        nextMaintenanceHours: null,
    };

    it('creates a part whose first due date counts from the given last maintenance date', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        db.part.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => data);
        const res = createMockRes();

        await getRouteHandler('post', '/')(
            createMockReq({ user: admin(), body: {
                name: 'Pump', systemId: 'system-1', maintenanceIntervalDays: 90,
                lastMaintenanceDate: '2026-09-10',
                runningHoursEnabled: true, currentRunningHours: 4200, maintenanceIntervalHours: 500, lastMaintenanceHours: 4000,
            } }),
            res,
        );

        expect(res.statusCode).toBe(201);
        const data = db.part.create.mock.calls[0][0].data;
        expect(data.lastMaintenanceDate.toISOString()).toBe('2026-09-10T00:00:00.000Z');
        expect(data.nextMaintenanceDate.toISOString()).toBe('2026-12-09T00:00:00.000Z');
        expect(data.lastMaintenanceHours).toBe(4000);
        expect(data.nextMaintenanceHours).toBe(4500);
    });

    it('keeps counting from today when no last maintenance is known', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        db.part.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => data);
        const before = Date.now();

        await getRouteHandler('post', '/')(
            createMockReq({ user: admin(), body: { name: 'Pump', systemId: 'system-1', maintenanceIntervalDays: 30 } }),
            createMockRes(),
        );

        const data = db.part.create.mock.calls[0][0].data;
        expect(data.lastMaintenanceDate).toBeNull();
        expect(data.lastMaintenanceHours).toBeNull();
        expect(data.nextMaintenanceDate.getTime() - before).toBeGreaterThanOrEqual(30 * 86_400_000 - 1000);
        expect(data.nextMaintenanceDate.getTime() - before).toBeLessThan(30 * 86_400_000 + 5000);
    });

    it('rejects a last-maintenance counter above the current counter on create', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-1' });
        const res = createMockRes();

        await getRouteHandler('post', '/')(
            createMockReq({ user: admin(), body: {
                name: 'Pump', systemId: 'system-1', runningHoursEnabled: true, currentRunningHours: 100, lastMaintenanceHours: 150,
            } }),
            res,
        );

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('LAST_MAINTENANCE_HOURS_INVALID');
        expect(db.part.create).not.toHaveBeenCalled();
    });

    it('recomputes the due date when the interval changes, from the last maintenance or else the entry date', () => {
        expect(derivePartSchedule(base, { maintenanceIntervalDays: 30 })).toEqual({
            data: { nextMaintenanceDate: new Date('2026-07-01T00:00:00.000Z') },
        });
        const maintained = { ...base, lastMaintenanceDate: new Date('2026-10-01T00:00:00.000Z') };
        expect(derivePartSchedule(maintained, { maintenanceIntervalDays: 30 })).toEqual({
            data: { nextMaintenanceDate: new Date('2026-10-31T00:00:00.000Z') },
        });
    });

    it('recomputes the due date from an edited last maintenance date', () => {
        expect(derivePartSchedule(base, { lastMaintenanceDate: new Date('2026-11-01T00:00:00.000Z'), maintenanceIntervalDays: 90 })).toEqual({
            data: { nextMaintenanceDate: new Date('2027-01-30T00:00:00.000Z') },
        });
    });

    it('leaves the schedule alone when nothing that drives it changed', () => {
        expect(derivePartSchedule(base, { name: 'Renamed', maintenanceIntervalDays: 90 })).toEqual({ data: {} });
        const hours = { ...base, runningHoursEnabled: true, currentRunningHours: 900, maintenanceIntervalHours: 500, lastMaintenanceHours: 800 };
        expect(derivePartSchedule(hours, { maintenanceIntervalHours: 500, runningHoursEnabled: true })).toEqual({ data: {} });
    });

    it('computes next-due hours when tracking is switched on, from the counter or the last maintenance reading', () => {
        const existing = { ...base, currentRunningHours: 1200 };
        expect(derivePartSchedule(existing, { runningHoursEnabled: true, maintenanceIntervalHours: 500 }))
            .toEqual({ data: { nextMaintenanceHours: 1700 } });
        expect(derivePartSchedule(existing, { runningHoursEnabled: true, maintenanceIntervalHours: 500, lastMaintenanceHours: 1000 }))
            .toEqual({ data: { nextMaintenanceHours: 1500 } });
        expect(derivePartSchedule({ ...existing, runningHoursEnabled: true, maintenanceIntervalHours: 500 }, { maintenanceIntervalHours: 250 }))
            .toEqual({ data: { nextMaintenanceHours: 1450 } });
    });

    it('keeps an overdue hours cycle overdue when only the interval changes', () => {
        const overdue = { ...base, runningHoursEnabled: true, currentRunningHours: 700, maintenanceIntervalHours: 500, nextMaintenanceHours: 500 };
        expect(derivePartSchedule(overdue, { maintenanceIntervalHours: 450 })).toEqual({ data: { nextMaintenanceHours: 450 } });
    });

    it('lets a part that switches tracking on set its starting counter', async () => {
        expect(derivePartSchedule(base, { runningHoursEnabled: true, currentRunningHours: 5000, maintenanceIntervalHours: 500 }))
            .toEqual({ data: { nextMaintenanceHours: 5500 } });

        db.part.findFirst.mockResolvedValue({ ...base, version: 1, id: 'part-1' });
        db.part.updateMany.mockResolvedValue({ count: 1 });
        const res = createMockRes();
        await getRouteHandler('put', '/:id')(
            createMockReq({ user: admin(), params: { id: 'part-1' }, body: { expectedVersion: 1, runningHoursEnabled: true, currentRunningHours: 5000, maintenanceIntervalHours: 500 } }),
            res,
        );
        expect(res.statusCode).toBe(200);
        expect(db.part.updateMany.mock.calls[0][0].data).toMatchObject({ currentRunningHours: 5000, nextMaintenanceHours: 5500 });
    });

    it('rejects a last-maintenance counter above the current counter on edit', async () => {
        db.part.findFirst.mockResolvedValue({ ...base, version: 1, id: 'part-1', runningHoursEnabled: true, currentRunningHours: 300 });
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(
            createMockReq({ user: admin(), params: { id: 'part-1' }, body: { expectedVersion: 1, lastMaintenanceHours: 400 } }),
            res,
        );

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('LAST_MAINTENANCE_HOURS_INVALID');
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('writes the recomputed due date together with the edit', async () => {
        db.part.findFirst.mockResolvedValue({ ...base, version: 1, id: 'part-1' });
        db.part.updateMany.mockResolvedValue({ count: 1 });
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(
            createMockReq({ user: admin(), params: { id: 'part-1' }, body: { expectedVersion: 1, lastMaintenanceDate: '2026-11-20', maintenanceIntervalDays: 10 } }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.part.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                lastMaintenanceDate: new Date('2026-11-20T00:00:00.000Z'),
                nextMaintenanceDate: new Date('2026-11-30T00:00:00.000Z'),
            }),
        }));
    });
});

describe('PUT /parts/:id running-hours counter (audit item 3)', () => {
    const existing = {
        id: 'part-1', version: 1, createdAt: new Date('2026-06-01T00:00:00.000Z'), lastMaintenanceDate: null, maintenanceIntervalDays: 90,
        runningHoursEnabled: true, currentRunningHours: 1250, lastMaintenanceHours: null, maintenanceIntervalHours: null, nextMaintenanceHours: null,
    };

    it('refuses to move the counter through a part edit', async () => {
        db.part.findFirst.mockResolvedValue(existing);
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), params: { id: 'part-1' }, body: { expectedVersion: 1, currentRunningHours: 125 } }),
            res,
        );

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('RUNNING_HOURS_USE_READING');
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('accepts an edit that repeats the current counter without writing it', async () => {
        db.part.findFirst.mockResolvedValue(existing);
        db.part.updateMany.mockResolvedValue({ count: 1 });
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), params: { id: 'part-1' }, body: { expectedVersion: 1, name: 'Main engine', currentRunningHours: 1250 } }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.part.updateMany.mock.calls[0][0].data.currentRunningHours).toBeUndefined();
    });
});

describe('GET /parts search (audit item 5)', () => {
    it('filters by the typed text inside the tenant and facility scope', async () => {
        const technician = createMockPersonnel();
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
        db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
        db.part.findMany.mockResolvedValue([]);

        const res = createMockRes();
        await getRouteHandler('get', '/')(
            createMockReq({ user: technician, query: { search: '  pump ', facilityId: 'facility-1' } }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facilityId: 'facility-1',
                    facility: { deletedAt: null, isActive: true },
                },
                OR: [
                    { name: { contains: 'pump', mode: 'insensitive' } },
                    { partNumber: { contains: 'pump', mode: 'insensitive' } },
                ],
            },
        }));
    });

    it('ignores an empty or non-string search value', async () => {
        db.part.findMany.mockResolvedValue([]);
        for (const search of ['   ', ['a', 'b']]) {
            db.part.findMany.mockClear();
            await getRouteHandler('get', '/')(
                createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), query: { search } }),
                createMockRes(),
            );
            expect(db.part.findMany.mock.calls[0][0].where).not.toHaveProperty('OR');
        }
    });
});

describe('PUT /parts/:id stale form (review point 6)', () => {
    it('answers a stale version with the 409 refresh flow before checking field rules', async () => {
        db.part.findFirst.mockResolvedValue({
            id: 'part-1', version: 3, createdAt: new Date('2026-06-01T00:00:00.000Z'), lastMaintenanceDate: null, maintenanceIntervalDays: 90,
            runningHoursEnabled: true, currentRunningHours: 1250, lastMaintenanceHours: null, maintenanceIntervalHours: null, nextMaintenanceHours: null,
        });
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), params: { id: 'part-1' }, body: { expectedVersion: 2, currentRunningHours: 125 } }),
            res,
        );

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('OPTIMISTIC_LOCK');
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });
});

describe('PUT /parts/:id switching running hours back on (review point 1)', () => {
    const switchedOff = {
        id: 'part-1', version: 4, createdAt: new Date('2026-06-01T00:00:00.000Z'), lastMaintenanceDate: null, maintenanceIntervalDays: 90,
        runningHoursEnabled: false, currentRunningHours: 1500, lastMaintenanceHours: 1000, maintenanceIntervalHours: 500, nextMaintenanceHours: 1500,
    };
    const put = async (body: Record<string, unknown>) => {
        const res = createMockRes();
        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN, id: 'admin-1' }), params: { id: 'part-1' }, body: { expectedVersion: 4, ...body } }),
            res,
        );
        return res;
    };

    beforeEach(() => {
        db.part.findFirst.mockResolvedValue(switchedOff);
        db.part.updateMany.mockResolvedValue({ count: 1 });
        db.user.findFirst.mockResolvedValue({ name: 'Ada Admin' });
    });

    it('refuses a lower starting counter without a logged correction', async () => {
        const res = await put({ runningHoursEnabled: true, currentRunningHours: 200 });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('RUNNING_HOURS_USE_READING');
        expect(db.part.updateMany).not.toHaveBeenCalled();
        expect(db.runningHoursLog.create).not.toHaveBeenCalled();
    });

    it('logs a higher starting counter as a reading and keeps next-due on the last maintenance', async () => {
        const res = await put({ runningHoursEnabled: true, currentRunningHours: 1800 });

        expect(res.statusCode).toBe(200);
        expect(db.part.updateMany.mock.calls[0][0].data).toMatchObject({ currentRunningHours: 1800, nextMaintenanceHours: 1500 });
        expect(db.runningHoursLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ reading: 1800, partId: 'part-1', recordedById: 'admin-1', recordedByNameSnapshot: 'Ada Admin' }),
        });
    });

    it('drops a stored last-maintenance counter above the counter when tracking comes back on', async () => {
        db.part.findFirst.mockResolvedValue({ ...switchedOff, currentRunningHours: 900 });

        const res = await put({ runningHoursEnabled: true });

        expect(res.statusCode).toBe(200);
        expect(db.part.updateMany.mock.calls[0][0].data).toMatchObject({ lastMaintenanceHours: null, nextMaintenanceHours: 1400 });
        expect(db.runningHoursLog.create).not.toHaveBeenCalled();
    });

    it('does not move the counter of a part that stays untracked', async () => {
        const res = await put({ runningHoursEnabled: false, currentRunningHours: 1600 });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('RUNNING_HOURS_USE_READING');
    });
});

describe('PUT /parts/:id last maintenance once records exist (review point 3)', () => {
    const entered = {
        id: 'part-1', version: 2, createdAt: new Date('2026-06-01T00:00:00.000Z'), lastMaintenanceDate: new Date('2026-09-10T00:00:00.000Z'), maintenanceIntervalDays: 90,
        runningHoursEnabled: true, currentRunningHours: 1200, lastMaintenanceHours: 1000, maintenanceIntervalHours: 500, nextMaintenanceHours: 1500,
    };
    const put = async (body: Record<string, unknown>) => {
        const res = createMockRes();
        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN, id: 'admin-1' }), params: { id: 'part-1' }, body: { expectedVersion: 2, ...body } }),
            res,
        );
        return res;
    };

    beforeEach(() => {
        db.part.findFirst.mockResolvedValue(entered);
        db.part.updateMany.mockResolvedValue({ count: 1 });
        db.user.findFirst.mockResolvedValue({ name: 'Ada Admin' });
    });

    it('refuses to change last maintenance on a part with an approved record', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue({ id: 'record-1' });

        for (const body of [{ lastMaintenanceDate: '2026-11-01' }, { lastMaintenanceHours: 1100 }]) {
            const res = await put(body);
            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('LAST_MAINTENANCE_FROM_RECORDS');
        }
        expect(db.maintenanceRecord.findFirst).toHaveBeenCalledWith({
            where: { partId: 'part-1', companyId: 'company-1', status: 'APPROVED' },
            select: { id: true },
        });
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('logs old and new values when last maintenance of a part without records is changed', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(null);

        const res = await put({ lastMaintenanceDate: '2026-11-01', lastMaintenanceHours: 1100 });

        expect(res.statusCode).toBe(200);
        expect(db.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                action: 'UPDATE', entityType: 'Part', entityId: 'part-1', userId: 'admin-1', userNameSnapshot: 'Ada Admin',
                metadata: {
                    previousLastMaintenanceDate: '2026-09-10T00:00:00.000Z',
                    lastMaintenanceDate: '2026-11-01T00:00:00.000Z',
                    previousLastMaintenanceHours: 1000,
                    lastMaintenanceHours: 1100,
                    facilityId: null,
                },
            }),
        });
    });

    it('key-shares company, actor and facility before it updates the part, then writes the log', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(null);
        db.part.findFirst.mockResolvedValue({ ...entered, system: { facilityId: 'facility-1' } });
        const steps: string[] = [];
        db.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => { steps.push(strings.join('?')); return []; });
        db.part.updateMany.mockImplementation(async () => { steps.push('update part'); return { count: 1 }; });
        db.activityLog.create.mockImplementation(async () => { steps.push('activity log'); return {}; });

        expect((await put({ lastMaintenanceDate: '2026-11-01' })).statusCode).toBe(200);

        expect(steps).toEqual([
            'SELECT "id" FROM "companies" WHERE "id" = ? FOR KEY SHARE',
            'SELECT "id" FROM "users" WHERE "id" = ? AND "companyId" = ? FOR KEY SHARE',
            'SELECT "id" FROM "facilities" WHERE "id" = ? AND "companyId" = ? FOR KEY SHARE',
            'update part',
            'activity log',
        ]);
        expect(db.$queryRaw.mock.calls.map((call) => call.slice(1))).toEqual([
            ['company-1'], ['admin-1', 'company-1'], ['facility-1', 'company-1'],
        ]);
    });

    it('takes no row lock for an edit that writes no log row', async () => {
        db.part.findFirst.mockResolvedValue({ ...entered, system: { facilityId: 'facility-1' } });

        expect((await put({ name: 'Renamed' })).statusCode).toBe(200);

        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(db.part.updateMany).toHaveBeenCalledTimes(1);
    });

    it('neither checks records nor logs when the stored values are sent back unchanged', async () => {
        const res = await put({ name: 'Pump', lastMaintenanceDate: '2026-09-10', lastMaintenanceHours: 1000 });

        expect(res.statusCode).toBe(200);
        expect(db.maintenanceRecord.findFirst).not.toHaveBeenCalled();
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });
});

describe('PUT /parts/:id clearing a hand-entered last maintenance (review point 7)', () => {
    afterEach(() => vi.useRealTimers());

    const entered = {
        id: 'part-1', version: 2, createdAt: new Date('2026-06-01T00:00:00.000Z'), lastMaintenanceDate: new Date('2026-09-10T00:00:00.000Z'), maintenanceIntervalDays: 90,
        runningHoursEnabled: true, currentRunningHours: 1200, lastMaintenanceHours: 1000, maintenanceIntervalHours: 500, nextMaintenanceHours: 1500,
    };

    it('clears the date and counter and counts from today and the current counter, like a newly entered part', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-29T10:00:00.000Z'));
        db.part.findFirst.mockResolvedValue({ ...entered, system: { facilityId: 'facility-1' } });
        db.part.updateMany.mockResolvedValue({ count: 1 });
        const res = createMockRes();

        await getRouteHandler('put', '/:id')(
            createMockReq({ user: createMockPersonnel({ role: UserRole.ADMIN }), params: { id: 'part-1' }, body: { expectedVersion: 2, lastMaintenanceDate: null, lastMaintenanceHours: null } }),
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.part.updateMany.mock.calls[0][0].data).toMatchObject({
            lastMaintenanceDate: null,
            lastMaintenanceHours: null,
            nextMaintenanceDate: new Date('2027-02-27T10:00:00.000Z'),
            nextMaintenanceHours: 1700,
        });
        expect(db.activityLog.create.mock.calls[0][0].data).toMatchObject({
            facilityId: 'facility-1',
            metadata: { lastMaintenanceDate: null, lastMaintenanceHours: null, facilityId: 'facility-1' },
        });
    });
});

describe('derivePartSchedule null on an already-empty field (final review item 2)', () => {
    const neverMaintained = {
        createdAt: new Date('2025-01-01T00:00:00.000Z'), lastMaintenanceDate: null, maintenanceIntervalDays: 90,
        runningHoursEnabled: true, currentRunningHours: 1700, lastMaintenanceHours: null, maintenanceIntervalHours: 500, nextMaintenanceHours: 1500,
    };

    it('keeps the hours cycle when null is sent for a counter that was never set', () => {
        expect(derivePartSchedule(neverMaintained, { lastMaintenanceHours: null, maintenanceIntervalHours: 400 }))
            .toEqual({ data: { nextMaintenanceHours: 1400 } });
    });

    it('keeps counting the calendar from the entry date when null is sent for a date that was never set', () => {
        expect(derivePartSchedule(neverMaintained, { lastMaintenanceDate: null, maintenanceIntervalDays: 30 }))
            .toEqual({ data: { nextMaintenanceDate: new Date('2025-01-31T00:00:00.000Z') } });
    });
});

describe('DELETE /parts/:id refusal code', () => {
    it('answers a missing part with 404 PART_NOT_FOUND', async () => {
        db.part.findFirst.mockResolvedValue(null);
        const res = createMockRes();

        await getRouteHandler('delete', '/:id')(createMockReq({ user: createMockPersonnel(), params: { id: 'part-x' } }), res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error).toEqual({ code: 'PART_NOT_FOUND', message: 'Part not found' });
        expect(db.part.update).not.toHaveBeenCalled();
    });
});
