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
import planRouter, { planDueState } from './maintenancePlan';
import dashboardRouter from './dashboard';
import { plannedMaintenanceDue } from '../utils/workOrderScheduler';

type Handler = (req: unknown, res: unknown) => Promise<void>;
type Row = Record<string, unknown> & { id: string; kind: string };
type Body = {
    data: Row[] & { parts: Row[]; events: Row[]; truncated: unknown; limits: unknown };
    pagination: Record<string, number>;
    counts: Record<string, number>;
    scope: unknown;
    error: { code: string };
};
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };

function handler(router: unknown, path: string): Handler {
    const layer = (router as { stack: Layer[] }).stack.find((entry) => entry.route?.path === path && entry.route.methods.get);
    if (!layer?.route) throw new Error(`GET ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function response() {
    const res = {
        statusCode: 200,
        body: undefined as unknown as Body,
        status: vi.fn((code: number) => { res.statusCode = code; return res; }),
        json: vi.fn((body: typeof res.body) => { res.body = body; return res; }),
    };
    return res;
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const now = Date.UTC(2026, 10, 29, 10, 0, 0);
const admin = { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN };
const technician = { id: 'tech-1', companyId: 'company-1', role: UserRole.TECHNICIAN };
const viewer = { id: 'viewer-1', companyId: 'company-1', role: UserRole.VIEWER };
const requester = { id: 'req-1', companyId: 'company-1', role: UserRole.REQUESTER };

function part(id: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        name: id,
        partNumber: null,
        criticality: 'MEDIUM',
        maintenanceIntervalDays: 90,
        warningDaysBefore: 7,
        lastMaintenanceDate: null,
        nextMaintenanceDate: null,
        runningHoursEnabled: false,
        currentRunningHours: 0,
        maintenanceIntervalHours: null,
        warningHoursBefore: 50,
        lastMaintenanceHours: null,
        nextMaintenanceHours: null,
        system: { id: 'system-1', name: 'Propulsion', facility: { id: 'facility-1', name: 'MV One' } },
        ...extra,
    };
}
const byDate = (id: string, offsetMs: number, extra: Record<string, unknown> = {}) => part(id, { nextMaintenanceDate: new Date(now + offsetMs), ...extra });
const byHours = (id: string, current: number, next: number, extra: Record<string, unknown> = {}) => part(id, {
    runningHoursEnabled: true, currentRunningHours: current, nextMaintenanceHours: next, maintenanceIntervalHours: 500, ...extra,
});

let db: Record<string, Record<string, ReturnType<typeof vi.fn>>>;

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now, toFake: ['Date'] });
    cache.clear();
    db = {
        part: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(1) },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]) },
        workOrder: { findMany: vi.fn().mockResolvedValue([]) },
        maintenanceRecord: { findMany: vi.fn().mockResolvedValue([]) },
        runningHoursLog: { findMany: vi.fn().mockResolvedValue([]) },
        document: { findMany: vi.fn().mockResolvedValue([]) },
    };
    mockGetTenantPrisma.mockReturnValue(db);
});

afterEach(() => {
    vi.useRealTimers();
});

const plan = (user: unknown, query: Record<string, unknown> = {}) => {
    const res = response();
    return handler(planRouter, '/')({ user, query }, res).then(() => res);
};
const history = (user: unknown, query: Record<string, unknown>) => {
    const res = response();
    return handler(planRouter, '/history')({ user, query }, res).then(() => res);
};

describe('GET /maintenance-plan scope', () => {
    it('uses the caller tenant client and, for an admin, every live facility', async () => {
        await plan(admin);
        expect(mockGetTenantPrisma).toHaveBeenCalledWith('company-1');
        const where = db.part.findMany.mock.calls[0][0].where;
        expect(where).toMatchObject({ deletedAt: null, system: { deletedAt: null, facility: { deletedAt: null, isActive: true } } });
        expect(where.system.facilityId).toBeUndefined();
    });

    it('refuses a facility of another tenant (not found through the tenant client) before reading parts', async () => {
        db.facility.findFirst.mockResolvedValue(null);
        const res = await plan(admin, { facilityId: 'other-tenant-facility' });
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it('refuses a facility the technician is not assigned to', async () => {
        const res = await plan(technician, { facilityId: 'facility-2' });
        expect(res.statusCode).toBe(403);
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it.each([['technician', technician], ['viewer', viewer]])('limits a %s to assigned facilities, open orders to the listed rows\' facilities', async (_label, user) => {
        db.part.findMany.mockResolvedValue([byDate('a', -DAY)]);
        db.workOrder.findMany.mockResolvedValue([
            { id: 'wo-other', workOrderNumber: 'WO-9', status: 'OPEN', type: 'PLANNED', partId: 'a', facilityId: 'facility-2' },
        ]);
        const res = await plan(user);
        expect(res.statusCode).toBe(200);
        expect(db.part.findMany.mock.calls[0][0].where.system.facilityId).toEqual({ in: ['facility-1'] });
        expect(db.part.count.mock.calls[0][0].where.system.facilityId).toEqual({ in: ['facility-1'] });
        expect(db.workOrder.findMany.mock.calls[0][0].where).toMatchObject({
            partId: { in: ['a'] }, facilityId: { in: ['facility-1'] }, deletedAt: null,
        });
        // An order in another facility never attaches to the row, even if the mock returns it.
        expect(res.body.data[0].openWorkOrder).toBeNull();
    });

    it('serves a REQUESTER from assigned facilities only, with no personnel or cost fields', async () => {
        db.part.findMany.mockResolvedValue([byDate('a', DAY)]);
        const res = await plan(requester);
        expect(res.statusCode).toBe(200);
        expect(db.facilityAssignment.findMany.mock.calls[0][0].where.userId).toBe('req-1');
        expect(db.part.findMany.mock.calls[0][0].where.system.facilityId).toEqual({ in: ['facility-1'] });
        expect(JSON.stringify(res.body)).not.toMatch(/assigned|performedBy|completedBy|Cost/i);
    });

    it('gives hours-only items no day interval and sorts them by hours at 24 h a day', async () => {
        db.part.findMany.mockResolvedValue([
            byHours('hours-only-480h', 0, 5000, { maintenanceIntervalHours: 480 }),
            byDate('dated-30d', 60 * DAY, { maintenanceIntervalDays: 30 }),
        ]);
        const res = await plan(admin, { sort: 'interval' });
        expect(res.body.data.map((row: Row) => [row.id, row.intervalDays, row.intervalHours])).toEqual([
            ['hours-only-480h', null, 480],
            ['dated-30d', 30, null],
        ]);
    });
    it('returns no rows for a user with no facility', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([]);
        await plan(technician);
        expect(db.part.findMany.mock.calls[0][0].where.system.facilityId).toEqual({ in: [] });
    });

    it('rejects array, unknown status and unknown sort parameters', async () => {
        expect((await plan(admin, { status: 'LATE' })).statusCode).toBe(400);
        expect((await plan(admin, { sort: 'constructor' })).statusCode).toBe(400);
        expect((await plan(admin, { dir: 'up' })).statusCode).toBe(400);
        expect((await plan(admin, { systemId: ['a', 'b'] })).statusCode).toBe(400);
        expect((await plan(admin, { facilityId: ['a'] })).statusCode).toBe(400);
    });

    it('answers 500 with its own code when the database fails', async () => {
        db.part.findMany.mockRejectedValue(new Error('down'));
        const res = await plan(admin);
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('MAINTENANCE_PLAN_FAILED');
    });
});

describe('GET /maintenance-plan filters, pagination and order', () => {
    const fleet = () => [
        byDate('planned-far', 60 * DAY),
        byDate('date-overdue-3d', -3 * DAY + HOUR),
        byHours('hours-overdue-48h', 1548, 1500, { nextMaintenanceDate: new Date(now + 80 * DAY) }),
        byDate('date-soon-2d', 2 * DAY),
        byHours('hours-soon-24h', 1476, 1500),
        byDate('due-in-an-hour', HOUR),
    ];

    it('sorts by urgency: overdue (most overdue first), then due soon, date and hours merged at 24 h a day', async () => {
        db.part.findMany.mockResolvedValue(fleet());
        const res = await plan(admin);
        expect(res.body.data.map((row: { id: string }) => row.id)).toEqual([
            'date-overdue-3d', 'hours-overdue-48h', 'due-in-an-hour', 'hours-soon-24h', 'date-soon-2d', 'planned-far',
        ]);
        expect(res.body.counts).toEqual({ OVERDUE: 2, DUE_SOON: 3, PLANNED: 1 });
        // Due 2 days 23 h ago: the due day itself does not count, so 2 days overdue.
        expect(res.body.data[0]).toMatchObject({ status: 'OVERDUE', daysOverdue: 2, hoursRemaining: null, hoursTracked: false });
        expect(res.body.data[1]).toMatchObject({ status: 'OVERDUE', daysOverdue: null, hoursRemaining: -48, hoursTracked: true, intervalHours: 500 });
    });

    it('filters by status after counting, and sorts by a column both ways with empty values last', async () => {
        db.part.findMany.mockResolvedValue([...fleet(), byHours('no-date', 0, 1500)]);
        const overdue = await plan(admin, { status: 'OVERDUE' });
        expect(overdue.body.data.map((row: { id: string }) => row.id)).toEqual(['date-overdue-3d', 'hours-overdue-48h']);
        expect(overdue.body.counts.PLANNED).toBe(2);
        expect(overdue.body.pagination.total).toBe(2);

        const desc = await plan(admin, { sort: 'nextDue', dir: 'desc' });
        const ids = desc.body.data.map((row: { id: string }) => row.id);
        expect(ids[0]).toBe('hours-overdue-48h');
        expect(ids[ids.length - 1]).toBe('no-date');
        const asc = await plan(admin, { sort: 'name', dir: 'asc' });
        expect(asc.body.data[0].id).toBe('date-overdue-3d');
    });

    it('passes system, text and hours-only filters to the scoped query', async () => {
        await plan(admin, { systemId: 'system-1', q: ' pump ', hoursOnly: 'true' });
        const where = db.part.findMany.mock.calls[0][0].where;
        expect(where.AND).toEqual(expect.arrayContaining([
            { OR: [{ nextMaintenanceDate: { not: null } }, { runningHoursEnabled: true, nextMaintenanceHours: { not: null } }] },
            { systemId: 'system-1' },
            { runningHoursEnabled: true, nextMaintenanceHours: { not: null } },
            { OR: [
                { name: { contains: 'pump', mode: 'insensitive' } },
                { partNumber: { contains: 'pump', mode: 'insensitive' } },
                { system: { name: { contains: 'pump', mode: 'insensitive' } } },
            ] },
        ]));
    });

    it('caps the page size at 100 and pages through the sorted list', async () => {
        db.part.findMany.mockResolvedValue(Array.from({ length: 130 }, (_, i) => byDate(`p${String(i).padStart(3, '0')}`, (i + 30) * DAY)));
        const big = await plan(admin, { limit: '1000' });
        expect(big.body.data).toHaveLength(100);
        expect(big.body.pagination).toEqual({ page: 1, limit: 100, total: 130, pages: 2 });
        const second = await plan(admin, { limit: '100', page: '2' });
        expect(second.body.data).toHaveLength(30);
        expect(second.body.data[0].id).toBe('p100');
        const beyond = await plan(admin, { page: '9' });
        expect(beyond.body.data).toEqual([]);
        expect(beyond.body.pagination.limit).toBe(25);
    });

    it('exports the first 1,000 rows of the filter in one scan, ignoring page and limit, and validates the flag', async () => {
        db.part.findMany.mockResolvedValue(Array.from({ length: 1200 }, (_, i) => byDate(`p${String(i).padStart(4, '0')}`, (i + 30) * DAY)));
        const res = await plan(admin, { export: 'true', page: '3', limit: '5' });
        expect(db.part.findMany).toHaveBeenCalledTimes(1);
        expect(res.body.data).toHaveLength(1000);
        expect(res.body.data[0].id).toBe('p0000');
        expect(res.body.pagination).toEqual({ page: 1, limit: 1000, total: 1200, pages: 2 });
        expect((await plan(admin, { export: 'yes' })).statusCode).toBe(400);
        expect((await plan(admin, { export: ['true'] })).statusCode).toBe(400);
    });

    it('reports how much of the scope has equipment and a schedule, for the empty states', async () => {
        db.part.count.mockResolvedValueOnce(4).mockResolvedValueOnce(0);
        const res = await plan(admin);
        expect(res.body.scope).toEqual({ equipment: 4, scheduled: 0 });
    });

    it('links the planned open work order before any other open order of the part', async () => {
        db.part.findMany.mockResolvedValue([byDate('a', -DAY)]);
        db.workOrder.findMany.mockResolvedValue([
            { id: 'wo-1', workOrderNumber: 'WO-1', status: 'OPEN', type: 'CORRECTIVE', partId: 'a', facilityId: 'facility-1' },
            { id: 'wo-2', workOrderNumber: 'WO-2', status: 'DRAFT', type: 'PLANNED', partId: 'a', facilityId: 'facility-1' },
        ]);
        const res = await plan(admin);
        expect(res.body.data[0].openWorkOrder).toEqual({ id: 'wo-2', workOrderNumber: 'WO-2', status: 'DRAFT', awaitingApproval: false, maintenanceRecordId: null });
    });

    it('treats a completed planned order whose record awaits approval as the cycle order, as the scheduler does', async () => {
        db.part.findMany.mockResolvedValue([byDate('done', -2 * DAY)]);
        db.workOrder.findMany.mockResolvedValue([
            { id: 'wo-done', workOrderNumber: 'WO-7', status: 'COMPLETED', type: 'PLANNED', partId: 'done', facilityId: 'facility-1', maintenanceRecordId: 'rec-7' },
        ]);
        const res = await plan(admin);
        expect(db.workOrder.findMany.mock.calls[0][0].where.OR).toEqual([
            { status: { in: ['DRAFT', 'OPEN', 'IN_PROGRESS', 'ON_HOLD'] } },
            { type: 'PLANNED', status: 'COMPLETED', maintenanceRecord: { companyId: 'company-1', status: 'PENDING' } },
        ]);
        // Still counted and sorted by its due state; the order says nothing needs to be opened.
        expect(res.body.counts.OVERDUE).toBe(1);
        expect(res.body.data[0]).toMatchObject({
            status: 'OVERDUE',
            openWorkOrder: { id: 'wo-done', workOrderNumber: 'WO-7', status: 'COMPLETED', awaitingApproval: true, maintenanceRecordId: 'rec-7' },
        });
    });
});

describe('plan status agrees with the scheduler and the dashboard', () => {
    const boundaries = () => [
        byDate('date-was-due-earlier-today', -2 * HOUR),
        byDate('date-due-now', 0),
        byDate('date-at-warning-edge', 7 * DAY),
        byDate('date-past-warning-edge', 7 * DAY + HOUR),
        byHours('hours-exactly-at-threshold', 1500, 1500),
        byHours('hours-exactly-at-warning', 1450, 1500),
        byHours('hours-just-outside-warning', 1449, 1500),
        byHours('both-due', 1460, 1500, { nextMaintenanceDate: new Date(now - DAY) }),
        byHours('date-soon-hours-overdue', 1510, 1500, { nextMaintenanceDate: new Date(now + 3 * DAY) }),
    ];

    it('gives the expected status at each boundary', () => {
        const status = Object.fromEntries(boundaries().map((p) => [p.id, planDueState(p, new Date(now)).status]));
        expect(status).toEqual({
            // Product rule (29 Nov): due today is not overdue yet.
            'date-was-due-earlier-today': 'DUE_SOON',
            'date-due-now': 'DUE_SOON',
            'date-at-warning-edge': 'DUE_SOON',
            'date-past-warning-edge': 'PLANNED',
            'hours-exactly-at-threshold': 'OVERDUE',
            'hours-exactly-at-warning': 'DUE_SOON',
            'hours-just-outside-warning': 'PLANNED',
            'both-due': 'OVERDUE',
            'date-soon-hours-overdue': 'OVERDUE',
        });
    });

    it('marks due (overdue or due soon) exactly the parts the scheduler would open a work order for', () => {
        for (const p of boundaries()) {
            const window = plannedMaintenanceDue(p, new Date(now));
            expect([p.id, planDueState(p, new Date(now)).status !== 'PLANNED']).toEqual([p.id, window.dueByDate || window.dueByHours]);
        }
    });

    it('marks overdue exactly the parts the dashboard lists as overdue, with the same days overdue', async () => {
        db.part.findMany.mockResolvedValue(boundaries());
        const overdueRes = response();
        await handler(dashboardRouter, '/overdue')({ user: admin, query: {} }, overdueRes);
        const dashboard = overdueRes.body.data;
        const plannedOverdue = boundaries().map((p) => ({ id: p.id, ...planDueState(p, new Date(now)) })).filter((p) => p.status === 'OVERDUE');
        expect(plannedOverdue.map((p) => p.id).sort()).toEqual(dashboard.map((d) => d.id).sort());
        for (const row of plannedOverdue) {
            expect(row.daysOverdue).toBe(dashboard.find((d) => d.id === row.id)!.daysOverdue);
        }
    });
});

describe('GET /maintenance-plan/history', () => {
    const tracked = byHours('pump', 1200, 1500, { nextMaintenanceDate: new Date(now + 10 * DAY), partNumber: 'P-1' });

    it('needs exactly one target and at most 100 partIds', async () => {
        expect((await history(admin, {})).statusCode).toBe(400);
        expect((await history(admin, { partId: 'a', systemId: 'b' })).statusCode).toBe(400);
        const many = Array.from({ length: 101 }, (_, i) => `id-${i}`).join(',');
        expect((await history(admin, { partIds: many })).statusCode).toBe(400);
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it('answers 404 for a part outside the caller scope, reading it through the scoped query', async () => {
        const res = await history(technician, { partId: 'foreign' });
        expect(res.statusCode).toBe(404);
        expect(db.part.findMany.mock.calls[0][0].where).toMatchObject({ id: 'foreign', system: { facilityId: { in: ['facility-1'] } } });
        expect(db.maintenanceRecord.findMany).not.toHaveBeenCalled();
    });

    it('refuses a facility the caller cannot access', async () => {
        const res = await history(technician, { facilityId: 'facility-2' });
        expect(res.statusCode).toBe(403);
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it('merges records, completed orders, readings and documents oldest first, flags corrections, keeps only same-facility documents', async () => {
        db.part.findMany.mockResolvedValue([tracked]);
        db.maintenanceRecord.findMany.mockResolvedValue([
            {
                id: 'rec-2', partId: 'pump', performedDate: new Date(now - 2 * DAY), performedTime: '09:30', workDescription: 'Seal', notes: null,
                status: 'REJECTED', reviewComment: 'Photo missing', runningHoursReading: 1190, approvedAt: null, maintenanceType: null,
                workOrder: { id: 'wo-del', workOrderNumber: 'WO-0', deletedAt: new Date() }, photos: [],
                performedBy: { name: 'Ali' }, performedByNameSnapshot: null, approvedBy: null, approvedByNameSnapshot: null,
            },
            {
                id: 'rec-1', partId: 'pump', performedDate: new Date(now - 30 * DAY), performedTime: null, workDescription: 'Oil change', notes: 'ok',
                status: 'APPROVED', reviewComment: null, runningHoursReading: 1000, approvedAt: new Date(now - 29 * DAY),
                maintenanceType: { name: 'PM' }, workOrder: { id: 'wo-1', workOrderNumber: 'WO-1', deletedAt: null, facilityId: 'facility-1' },
                photos: [{ id: 'ph-1', fileName: 'a.jpg', caption: null }],
                performedBy: null, performedByNameSnapshot: 'Former crew', approvedBy: { name: 'Chief' }, approvedByNameSnapshot: null,
            },
        ]);
        db.workOrder.findMany.mockResolvedValue([
            { id: 'wo-1', partId: 'pump', facilityId: 'facility-1', workOrderNumber: 'WO-1', title: 'Oil change', type: 'PLANNED', completedDate: new Date(now - 30 * DAY + HOUR), updatedAt: new Date(), maintenanceRecordId: 'rec-1', completedBy: { name: 'Ali' }, completedByNameSnapshot: null },
            { id: 'wo-x', partId: 'pump', facilityId: 'facility-9', workOrderNumber: 'WO-X', title: 'Elsewhere', type: 'CORRECTIVE', completedDate: new Date(now - DAY), updatedAt: new Date(), maintenanceRecordId: null, completedBy: null, completedByNameSnapshot: null },
        ]);
        db.runningHoursLog.findMany.mockResolvedValue([
            { id: 'rh-3', partId: 'pump', reading: 1180, notes: 'Meter replaced', recordedAt: new Date(now - DAY), recordedBy: { name: 'Chief' }, recordedByNameSnapshot: null },
            { id: 'rh-2', partId: 'pump', reading: 1200, notes: null, recordedAt: new Date(now - 5 * DAY), recordedBy: null, recordedByNameSnapshot: 'Ali' },
            { id: 'rh-1', partId: 'pump', reading: 1000, notes: null, recordedAt: new Date(now - 40 * DAY), recordedBy: null, recordedByNameSnapshot: null },
        ]);
        db.document.findMany.mockResolvedValue([
            { id: 'doc-rec', title: null, fileName: 'report.pdf', createdAt: new Date(now - 30 * DAY), facilityId: null, partId: null, systemId: null, maintenanceRecordId: 'rec-1', workOrderId: null, system: null, part: null, maintenanceRecord: { part: { system: { facilityId: 'facility-1' } } }, workOrder: null },
            { id: 'doc-part', title: 'Manual', fileName: 'm.pdf', createdAt: new Date(now - 50 * DAY), facilityId: null, partId: 'pump', systemId: null, maintenanceRecordId: null, workOrderId: null, system: null, part: { system: { facilityId: 'facility-1' } }, maintenanceRecord: null, workOrder: null },
            { id: 'doc-leak', title: 'Other ship', fileName: 'x.pdf', createdAt: new Date(now - 3 * DAY), facilityId: 'facility-9', partId: 'pump', systemId: null, maintenanceRecordId: null, workOrderId: null, system: null, part: { system: { facilityId: 'facility-1' } }, maintenanceRecord: null, workOrder: null },
        ]);

        const res = await history(admin, { partId: 'pump' });
        expect(res.statusCode).toBe(200);
        const { parts, events, truncated } = res.body.data;
        expect(parts).toEqual([expect.objectContaining({ id: 'pump', partNumber: 'P-1', intervalHours: 500, currentRunningHours: 1200, nextMaintenanceHours: 1500 })]);
        expect(events.map((e: { kind: string; id: string }) => `${e.kind}:${e.id}`)).toEqual([
            'document:doc-part', 'reading:rh-1', 'maintenance:rec-1', 'workOrder:wo-1', 'reading:rh-2', 'maintenance:rec-2', 'reading:rh-3',
        ]);
        const byId = Object.fromEntries(events.map((e: { id: string }) => [e.id, e]));
        expect(byId['rec-1']).toMatchObject({
            status: 'APPROVED', performedBy: 'Former crew', approvedBy: 'Chief', counter: 1000, maintenanceType: 'PM',
            workOrder: { id: 'wo-1', workOrderNumber: 'WO-1' }, documents: [{ id: 'doc-rec', name: 'report.pdf' }],
            photos: [{ id: 'ph-1', name: 'a.jpg', url: '/api/maintenance/rec-1/photos/ph-1/download' }],
        });
        expect(byId['rec-2']).toMatchObject({ status: 'REJECTED', reviewComment: 'Photo missing', workOrder: null });
        expect(byId['wo-1']).toMatchObject({ completedBy: 'Ali', workOrderNumber: 'WO-1' });
        expect(byId['rh-3']).toMatchObject({ correction: true, previousReading: 1200, notes: 'Meter replaced', recordedBy: 'Chief' });
        expect(byId['rh-2']).toMatchObject({ correction: false, previousReading: 1000, recordedBy: 'Ali' });
        expect(byId['wo-x']).toBeUndefined();
        expect(byId['doc-leak']).toBeUndefined();
        expect(truncated).toEqual({ parts: false, events: false, attachments: false });
        expect(JSON.stringify(res.body)).not.toMatch(/Cost|filePath/);
        expect(db.workOrder.findMany.mock.calls[0][0].where).toMatchObject({ partId: { in: ['pump'] }, deletedAt: null, status: 'COMPLETED', facilityId: { in: ['facility-1'] } });
    });

    it('attaches a work-order document to its order, marks a document that failed its scan, and hides an out-of-scope order link', async () => {
        db.part.findMany.mockResolvedValue([tracked]);
        db.maintenanceRecord.findMany.mockResolvedValue([{
            id: 'rec-1', partId: 'pump', performedDate: new Date(now - 2 * DAY), performedTime: null, workDescription: 'Survey', notes: null,
            status: 'APPROVED', reviewComment: null, runningHoursReading: null, approvedAt: null, maintenanceType: null, photos: [],
            // The part moved to facility-1; its old order is in facility-2, which the technician cannot see.
            workOrder: { id: 'wo-old', workOrderNumber: 'WO-OLD', deletedAt: null, facilityId: 'facility-2' },
        }]);
        db.workOrder.findMany.mockResolvedValue([
            { id: 'wo-1', partId: 'pump', facilityId: 'facility-1', workOrderNumber: 'WO-1', title: 'Fix', type: 'CORRECTIVE', completedDate: new Date(now - DAY), updatedAt: new Date(), maintenanceRecordId: null, completedBy: null, completedByNameSnapshot: null },
        ]);
        db.document.findMany.mockResolvedValue([
            { id: 'doc-wo', title: 'Job card', fileName: 'card.pdf', createdAt: new Date(now - DAY), facilityId: null, partId: null, systemId: null, maintenanceRecordId: null, workOrderId: 'wo-1', malwareScanStatus: 'CLEAN', system: null, part: null, maintenanceRecord: null, workOrder: { facilityId: 'facility-1' } },
            { id: 'doc-bad', title: null, fileName: 'scan.pdf', createdAt: new Date(now - 2 * DAY), facilityId: null, partId: null, systemId: null, maintenanceRecordId: 'rec-1', workOrderId: null, malwareScanStatus: 'INFECTED', system: null, part: null, maintenanceRecord: { part: { system: { facilityId: 'facility-1' } } }, workOrder: null },
        ]);
        const res = await history(technician, { partId: 'pump' });
        const byId = Object.fromEntries(res.body.data.events.map((event: Row) => [event.id, event]));
        expect(byId['wo-1']).toMatchObject({ documents: [{ id: 'doc-wo', name: 'Job card', scan: 'CLEAN' }] });
        expect(byId['rec-1']).toMatchObject({ workOrder: null, documents: [{ id: 'doc-bad', name: 'scan.pdf', scan: 'INFECTED' }] });
        expect(db.document.findMany.mock.calls[0][0].select).toMatchObject({ malwareScanStatus: true });
        expect(db.document.findMany.mock.calls[0][0].where.OR).toContainEqual({ workOrderId: { in: ['wo-1'] } });
    });
    it('never reads or returns personnel names for a REQUESTER', async () => {
        db.part.findMany.mockResolvedValue([tracked]);
        db.runningHoursLog.findMany.mockResolvedValue([{ id: 'rh-1', partId: 'pump', reading: 1000, notes: null, recordedAt: new Date(now - DAY) }]);
        const res = await history(requester, { systemId: 'system-1' });
        expect(res.statusCode).toBe(200);
        expect(db.maintenanceRecord.findMany.mock.calls[0][0].select).not.toHaveProperty('performedBy');
        expect(db.maintenanceRecord.findMany.mock.calls[0][0].select).not.toHaveProperty('approvedByNameSnapshot');
        expect(db.workOrder.findMany.mock.calls[0][0].select).not.toHaveProperty('completedBy');
        expect(db.runningHoursLog.findMany.mock.calls[0][0].select).not.toHaveProperty('recordedBy');
        expect(res.body.data.events[0].recordedBy).toBeNull();
        expect(db.part.findMany.mock.calls[0][0].where).toMatchObject({ systemId: 'system-1' });
    });

    it('bounds the parts and the entries and says so', async () => {
        db.part.findMany.mockResolvedValue(Array.from({ length: 201 }, (_, i) => part(`p${i}`)));
        db.runningHoursLog.findMany.mockResolvedValue(Array.from({ length: 2001 }, (_, i) => ({ id: `rh-${i}`, partId: 'p0', reading: 3000 - i, notes: null, recordedAt: new Date(now - i * HOUR) })));
        const res = await history(admin, { partIds: 'p0, p1,p1' });
        expect(db.part.findMany.mock.calls[0][0]).toMatchObject({ take: 201, where: { id: { in: ['p0', 'p1'] } } });
        expect(db.runningHoursLog.findMany.mock.calls[0][0].take).toBe(2001);
        expect(res.body.data.parts).toHaveLength(200);
        expect(res.body.data.events).toHaveLength(2000);
        expect(res.body.data.truncated).toEqual({ parts: true, events: true, attachments: false });
        expect(res.body.data.limits).toEqual({ parts: 200, events: 2000 });
        // Oldest kept entry first: the latest 2,000 readings survive.
        expect(res.body.data.events[0].id).toBe('rh-1999');
    });

    it('flags only the source that hit its cap: documents beyond the cap, everything else complete', async () => {
        db.part.findMany.mockResolvedValue([tracked]);
        db.runningHoursLog.findMany.mockResolvedValue([{ id: 'rh-1', partId: 'pump', reading: 1000, notes: null, recordedAt: new Date(now - DAY) }]);
        db.maintenanceRecord.findMany.mockResolvedValue([{
            id: 'rec-1', partId: 'pump', performedDate: new Date(now - 2 * DAY), performedTime: null, workDescription: 'Survey', notes: null,
            status: 'APPROVED', reviewComment: null, runningHoursReading: null, approvedAt: null, maintenanceType: null, workOrder: null, photos: [],
        }]);
        db.document.findMany.mockResolvedValue(Array.from({ length: 2001 }, (_, i) => ({
            id: `doc-${i}`, title: null, fileName: `f${i}.pdf`, createdAt: new Date(now - i * HOUR), facilityId: null, partId: null, systemId: null,
            maintenanceRecordId: 'rec-1', workOrderId: null, system: null, part: null, maintenanceRecord: { part: { system: { facilityId: 'facility-1' } } }, workOrder: null,
        })));
        const res = await history(admin, { partId: 'pump' });
        expect(db.document.findMany.mock.calls[0][0].take).toBe(2001);
        // Two entries, all complete; only the attachment list was cut.
        expect(res.body.data.events).toHaveLength(2);
        expect(res.body.data.truncated).toEqual({ parts: false, events: false, attachments: true });

        db.document.findMany.mockResolvedValue([]);
        db.maintenanceRecord.findMany.mockResolvedValue([]);
        const complete = await history(admin, { partId: 'pump' });
        expect(complete.body.data.truncated).toEqual({ parts: false, events: false, attachments: false });
    });
    it('answers 500 with its own code when the database fails', async () => {
        db.part.findMany.mockRejectedValue(new Error('down'));
        const res = await history(admin, { facilityId: 'facility-1' });
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('MAINTENANCE_HISTORY_FAILED');
    });
});
