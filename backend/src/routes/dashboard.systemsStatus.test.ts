import { UserRole } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetTenantPrisma } = vi.hoisted(() => ({ mockGetTenantPrisma: vi.fn() }));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import cache from '../config/cache';
import dashboardRouter from './dashboard';

type Handler = (req: unknown, res: unknown) => Promise<void>;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };

function handler(path: string): Handler {
    const layer = (dashboardRouter as unknown as { stack: Layer[] }).stack
        .find((entry) => entry.route?.path === path && entry.route.methods.get);
    if (!layer?.route) throw new Error(`GET ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

interface RoomBody {
    success?: boolean;
    data?: {
        truncated: boolean;
        systems: Array<{
            id: string;
            name: string;
            kind: string | null;
            state: string;
            overdue: number;
            soon: number;
            next: { id: string; workOrderNumber: string; title: string; dueDate: Date } | null;
        }>;
    };
    error?: { code: string; message: string };
}

function response() {
    const res = {
        statusCode: 200,
        body: undefined as unknown as RoomBody,
        status: vi.fn((code: number) => { res.statusCode = code; return res; }),
        json: vi.fn((body: RoomBody) => { res.body = body; return res; }),
    };
    return res;
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const now = Date.now();
const FACILITY = 'facility-1';
const admin = { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN };
const userWithRole = (role: UserRole, id = `${role}-1`) => ({ id, companyId: 'company-1', role });
const query = (facilityId: unknown = FACILITY) => ({ facilityId });

const system = (id: string, kind: string | null = null) => ({ id, name: `System ${id}`, kind });
const part = (systemId: string, nextDate: Date | null, extra: Record<string, unknown> = {}) => ({
    systemId,
    nextMaintenanceDate: nextDate,
    warningDaysBefore: 7,
    runningHoursEnabled: false,
    currentRunningHours: 0,
    nextMaintenanceHours: null,
    warningHoursBefore: 50,
    ...extra,
});
const workOrder = (
    id: string,
    dueDate: Date | null,
    systemId: string | null,
    partSystemId: string | null = null,
) => ({
    id,
    workOrderNumber: `WO-${id}`,
    title: `Job ${id}`,
    dueDate,
    systemId,
    part: partSystemId ? { systemId: partSystemId } : null,
});

type Db = {
    system: { findMany: ReturnType<typeof vi.fn> };
    part: { findMany: ReturnType<typeof vi.fn> };
    workOrder: { findMany: ReturnType<typeof vi.fn> };
    facility: { findFirst: ReturnType<typeof vi.fn> };
    facilityAssignment: { findMany: ReturnType<typeof vi.fn> };
};
let db: Db;

beforeEach(() => {
    vi.clearAllMocks();
    // Day arithmetic rounds up, so the route must see the same instant as the fixtures.
    vi.useFakeTimers({ now, toFake: ['Date'] });
    cache.clear();
    db = {
        system: { findMany: vi.fn().mockResolvedValue([]) },
        part: { findMany: vi.fn().mockResolvedValue([]) },
        workOrder: { findMany: vi.fn().mockResolvedValue([]) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: FACILITY }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: FACILITY }]) },
    };
    mockGetTenantPrisma.mockReturnValue(db);
});

afterEach(() => {
    vi.useRealTimers();
});

async function get(user: unknown, facilityId: unknown = FACILITY) {
    const res = response();
    await handler('/systems-status')({ user, query: query(facilityId) }, res);
    return res;
}

describe('GET /dashboard/systems-status: request and facility access', () => {
    it('requires a facilityId', async () => {
        const res = response();
        await handler('/systems-status')({ user: admin, query: {} }, res);

        expect(res.statusCode).toBe(400);
        expect(res.body.error?.code).toBe('FACILITY_REQUIRED');
        expect(db.system.findMany).not.toHaveBeenCalled();
    });

    it('rejects a blank or non-scalar selector before any query', async () => {
        for (const bad of [' ', ['a', 'b'], { not: 'x' }]) {
            const res = await get(admin, bad);
            expect(res.statusCode).toBe(400);
            expect(res.body.error?.code).toBe('INVALID_FACILITY_SELECTOR');
        }
        expect(db.system.findMany).not.toHaveBeenCalled();
    });

    it('answers 404 for a facility the tenant admin cannot see (foreign tenant, inactive, unknown) and queries nothing else', async () => {
        db.facility.findFirst.mockResolvedValue(null);

        const res = await get(admin, 'facility-of-tenant-b');

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' } });
        expect(db.facility.findFirst).toHaveBeenCalledWith({
            where: { id: 'facility-of-tenant-b', deletedAt: null, isActive: true },
            select: { id: true },
        });
        expect(db.system.findMany).not.toHaveBeenCalled();
        expect(db.part.findMany).not.toHaveBeenCalled();
        expect(db.workOrder.findMany).not.toHaveBeenCalled();
    });

    it.each([UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'answers the same 404 for a %s who is not assigned to the facility',
        async (role) => {
            db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'other-facility' }]);

            const res = await get(userWithRole(role));

            expect(res.statusCode).toBe(404);
            expect(res.body.error?.code).toBe('FACILITY_NOT_FOUND');
            expect(db.system.findMany).not.toHaveBeenCalled();
        },
    );

    it('only counts active, live facility assignments when resolving access', async () => {
        await get(userWithRole(UserRole.VIEWER));

        expect(db.facilityAssignment.findMany).toHaveBeenCalledWith({
            where: { userId: 'VIEWER-1', facility: { deletedAt: null, isActive: true } },
            select: { facilityId: true },
        });
    });

    it.each([UserRole.ADMIN, UserRole.MANAGER, UserRole.TECHNICIAN, UserRole.VIEWER, UserRole.REQUESTER])(
        'lets a %s with access to the facility read it and never selects people, costs or notes',
        async (role) => {
            db.system.findMany.mockResolvedValue([system('s1')]);
            db.workOrder.findMany.mockResolvedValue([workOrder('w1', new Date(now + DAY), 's1')]);

            const res = await get(userWithRole(role));

            expect(res.statusCode).toBe(200);
            expect(db.workOrder.findMany.mock.calls[0][0].select).toEqual({
                id: true,
                workOrderNumber: true,
                title: true,
                dueDate: true,
                systemId: true,
                part: { select: { systemId: true } },
            });
            expect(JSON.stringify(res.body)).not.toMatch(/assign|cost|note|description/i);
        },
    );
});

describe('GET /dashboard/systems-status: state mapping', () => {
    it('maps parts and open work orders to overdue / soon / ok per system with the product due rules', async () => {
        db.system.findMany.mockResolvedValue([
            system('part-overdue', 'dizel'),
            system('part-soon', 'pompa'),
            system('part-due-today'),
            system('part-ok'),
            system('hours-overdue'),
            system('wo-overdue'),
            system('wo-due-now'),
            system('wo-soon'),
            system('wo-beyond'),
            system('wo-via-part'),
            system('wo-own-system'),
            system('empty'),
        ]);
        db.part.findMany.mockResolvedValue([
            part('part-overdue', new Date(now - 3 * DAY)),
            part('part-soon', new Date(now + 3 * DAY)),
            // Due earlier today: not overdue by the shared rule, so it only counts as due soon.
            part('part-due-today', new Date(now - 2 * HOUR)),
            part('part-ok', new Date(now + 60 * DAY)),
            part('hours-overdue', new Date(now + 60 * DAY), {
                runningHoursEnabled: true,
                currentRunningHours: 1520,
                nextMaintenanceHours: 1500,
            }),
            // Two overdue parts and one soon part on one system: counts add up, state is overdue.
            part('wo-overdue', new Date(now - 10 * DAY)),
            part('wo-overdue', new Date(now - 2 * DAY)),
            part('wo-overdue', new Date(now + 2 * DAY)),
            // A part of a system outside the list (e.g. beyond the cap) is ignored.
            part('not-listed', new Date(now - 10 * DAY)),
        ]);
        db.workOrder.findMany.mockResolvedValue([
            workOrder('w-overdue', new Date(now - HOUR), 'wo-overdue'),
            workOrder('w-now', new Date(now), 'wo-due-now'),
            workOrder('w-soon', new Date(now + 6 * DAY), 'wo-soon'),
            workOrder('w-beyond', new Date(now + 7 * DAY + HOUR), 'wo-beyond'),
            // No system of its own: it belongs to the system of its part.
            workOrder('w-via-part', new Date(now + DAY), null, 'wo-via-part'),
            // Its own system wins over the system of its part.
            workOrder('w-own', new Date(now + DAY), 'wo-own-system', 'part-ok'),
            // Neither system is listed, or no dueDate: ignored.
            workOrder('w-orphan', new Date(now - DAY), 'not-listed'),
            workOrder('w-orphan-part', new Date(now - DAY), null, 'not-listed'),
            workOrder('w-no-system', new Date(now - DAY), null),
            workOrder('w-no-date', null, 'part-ok'),
        ]);

        const res = await get(admin);

        expect(res.statusCode).toBe(200);
        const bySystem = Object.fromEntries(res.body.data!.systems.map((entry) => [entry.id, entry]));
        const summary = (id: string) => ({ state: bySystem[id].state, overdue: bySystem[id].overdue, soon: bySystem[id].soon });
        expect(summary('part-overdue')).toEqual({ state: 'overdue', overdue: 1, soon: 0 });
        expect(summary('part-soon')).toEqual({ state: 'soon', overdue: 0, soon: 1 });
        expect(summary('part-due-today')).toEqual({ state: 'soon', overdue: 0, soon: 1 });
        expect(summary('part-ok')).toEqual({ state: 'ok', overdue: 0, soon: 0 });
        expect(summary('hours-overdue')).toEqual({ state: 'overdue', overdue: 1, soon: 0 });
        expect(summary('wo-overdue')).toEqual({ state: 'overdue', overdue: 3, soon: 1 });
        expect(summary('wo-due-now')).toEqual({ state: 'soon', overdue: 0, soon: 1 });
        expect(summary('wo-soon')).toEqual({ state: 'soon', overdue: 0, soon: 1 });
        // Beyond the 7-day window the query would not return it; if it did, it still counts as soon.
        expect(summary('wo-beyond').state).toBe('soon');
        expect(summary('wo-via-part')).toEqual({ state: 'soon', overdue: 0, soon: 1 });
        expect(summary('wo-own-system')).toEqual({ state: 'soon', overdue: 0, soon: 1 });
        expect(summary('empty')).toEqual({ state: 'ok', overdue: 0, soon: 0 });
        expect(res.body.data!.truncated).toBe(false);
    });

    it('returns id, name, kind (null when unset) and the next job of each system, in system order', async () => {
        db.system.findMany.mockResolvedValue([system('a', 'dizel'), system('b')]);
        // The query orders by dueDate, so the first row of a system is its next job.
        db.workOrder.findMany.mockResolvedValue([
            workOrder('first', new Date(now - 2 * DAY), 'a'),
            workOrder('second', new Date(now + DAY), 'a'),
        ]);

        const res = await get(admin);

        expect(res.body).toEqual({
            success: true,
            data: {
                truncated: false,
                systems: [
                    {
                        id: 'a',
                        name: 'System a',
                        kind: 'dizel',
                        state: 'overdue',
                        overdue: 1,
                        soon: 1,
                        next: { id: 'first', workOrderNumber: 'WO-first', title: 'Job first', dueDate: new Date(now - 2 * DAY) },
                    },
                    { id: 'b', name: 'System b', kind: null, state: 'ok', overdue: 0, soon: 0, next: null },
                ],
            },
        });
    });
});

describe('GET /dashboard/systems-status: queries', () => {
    it('runs exactly three queries, all scoped to the facility, live rows and open work due within 7 days', async () => {
        db.system.findMany.mockResolvedValue([system('s1'), system('s2')]);

        await get(admin);

        expect(db.system.findMany).toHaveBeenCalledTimes(1);
        expect(db.part.findMany).toHaveBeenCalledTimes(1);
        expect(db.workOrder.findMany).toHaveBeenCalledTimes(1);
        expect(db.system.findMany).toHaveBeenCalledWith({
            where: { facilityId: FACILITY, deletedAt: null },
            select: { id: true, name: true, kind: true },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: 301,
        });
        expect(db.part.findMany.mock.calls[0][0].where).toEqual({
            deletedAt: null,
            systemId: { in: ['s1', 's2'] },
            OR: [{ nextMaintenanceDate: { not: null } }, { runningHoursEnabled: true, nextMaintenanceHours: { not: null } }],
        });
        expect(db.workOrder.findMany.mock.calls[0][0].where).toEqual({
            facilityId: FACILITY,
            deletedAt: null,
            status: { in: ['OPEN', 'IN_PROGRESS'] },
            dueDate: { lte: new Date(now + 7 * DAY) },
            OR: [
                { systemId: { in: ['s1', 's2'] } },
                { systemId: null, part: { deletedAt: null, systemId: { in: ['s1', 's2'] } } },
            ],
        });
        expect(db.workOrder.findMany.mock.calls[0][0].orderBy).toEqual([{ dueDate: 'asc' }, { id: 'asc' }]);
        // Bounded, earliest due first, so a facility with a backlog cannot make every cache miss read it all.
        expect(db.workOrder.findMany.mock.calls[0][0].take).toBe(2000);
    });

    it('skips the part and work order queries for a facility without systems', async () => {
        const res = await get(admin);

        expect(res.body).toEqual({ success: true, data: { truncated: false, systems: [] } });
        expect(db.part.findMany).not.toHaveBeenCalled();
        expect(db.workOrder.findMany).not.toHaveBeenCalled();
    });

    it('caps the answer at 300 systems and says so', async () => {
        db.system.findMany.mockResolvedValue(Array.from({ length: 301 }, (_, i) => system(`s${i}`)));

        const res = await get(admin);

        expect(res.body.data!.truncated).toBe(true);
        expect(res.body.data!.systems).toHaveLength(300);
        expect(res.body.data!.systems.some((entry) => entry.id === 's300')).toBe(false);
        expect(db.part.findMany.mock.calls[0][0].where.systemId.in).toHaveLength(300);
    });
});

describe('GET /dashboard/systems-status: cache and failures', () => {
    it('serves a repeat request from the 30-second cache, per user and per facility', async () => {
        db.system.findMany.mockResolvedValue([system('s1')]);

        await get(admin);
        const again = await get(admin);
        expect(again.body.data!.systems).toHaveLength(1);
        expect(db.system.findMany).toHaveBeenCalledTimes(1);

        // Another facility and another non-admin user never share the entry.
        db.facility.findFirst.mockResolvedValue({ id: 'facility-2' });
        await get(admin, 'facility-2');
        expect(db.system.findMany).toHaveBeenCalledTimes(2);
        await get(userWithRole(UserRole.VIEWER, 'viewer-a'));
        await get(userWithRole(UserRole.VIEWER, 'viewer-b'));
        expect(db.system.findMany).toHaveBeenCalledTimes(4);

        await vi.advanceTimersByTimeAsync(31_000);
        await get(admin);
        expect(db.system.findMany).toHaveBeenCalledTimes(5);
    });

    it('answers 500 with the error contract when a query fails, also when access resolution fails', async () => {
        db.system.findMany.mockRejectedValue(new Error('boom'));
        const failedQuery = await get(admin);
        expect(failedQuery.statusCode).toBe(500);
        expect(failedQuery.body.error?.code).toBe('DASHBOARD_SYSTEMS_STATUS_FAILED');

        db.facility.findFirst.mockRejectedValue(new Error('db down'));
        const failedAccess = await get(admin);
        expect(failedAccess.statusCode).toBe(500);
        expect(failedAccess.body.error?.code).toBe('DASHBOARD_SYSTEMS_STATUS_FAILED');
    });
});
