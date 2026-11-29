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

function response() {
    const res = {
        statusCode: 200,
        body: undefined as unknown as { data: Record<string, unknown> & Array<Record<string, unknown>> },
        status: vi.fn((code: number) => { res.statusCode = code; return res; }),
        json: vi.fn((body: typeof res.body) => { res.body = body; return res; }),
    };
    return res;
}

const admin = { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN };
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

function trackedPart(id: string, current: number, next: number, nextDate: Date | null, extra: Record<string, unknown> = {}) {
    return {
        id,
        name: id,
        criticality: 'MEDIUM',
        nextMaintenanceDate: nextDate,
        runningHoursEnabled: true,
        currentRunningHours: current,
        nextMaintenanceHours: next,
        warningDaysBefore: 7,
        warningHoursBefore: 50,
        system: { name: 'Propulsion', facility: { id: 'facility-1', name: 'MV One' } },
        ...extra,
    };
}

let db: {
    part: { findMany: ReturnType<typeof vi.fn>; count: ReturnType<typeof vi.fn> };
    [model: string]: unknown;
};

afterEach(() => {
    vi.useRealTimers();
});

beforeEach(() => {
    vi.clearAllMocks();
    // Day arithmetic rounds up, so the route must see the same instant as the fixtures.
    vi.useFakeTimers({ now, toFake: ['Date'] });
    cache.clear();
    const count = () => ({ count: vi.fn().mockResolvedValue(0) });
    db = {
        facility: { ...count(), findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
        part: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
        maintenanceRecord: count(),
        workOrder: count(),
        inventoryItem: count(),
        certificate: count(),
        user: count(),
        workOrderSLA: count(),
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        $queryRaw: vi.fn().mockResolvedValue([{ count: 0n }]),
    };
    mockGetTenantPrisma.mockReturnValue(db);
});

describe('dashboard lists and counts equipment due by running hours (audit task 5)', () => {
    it('lists a part overdue by hours under /overdue with hours, not days, overdue', async () => {
        db.part.findMany.mockResolvedValue([
            trackedPart('hours-overdue', 1520, 1500, new Date(now + 60 * DAY)),
            trackedPart('not-due', 1000, 1500, new Date(now + 60 * DAY)),
            trackedPart('date-overdue', 1000, 1500, new Date(now - 3 * DAY)),
        ]);
        const res = response();

        await handler('/overdue')({ user: admin, query: {} }, res);

        expect(db.part.findMany.mock.calls[0][0].where.OR).toEqual([
            // The shared cutoff (utils/maintenanceDue.ts): a date due today is not read as overdue.
            { nextMaintenanceDate: { lte: new Date(now - DAY) } },
            { runningHoursEnabled: true, nextMaintenanceHours: { not: null } },
        ]);
        expect(res.body.data).toEqual([
            expect.objectContaining({ id: 'hours-overdue', daysOverdue: null, hoursOverdue: 20, dueByHours: true }),
            expect.objectContaining({ id: 'date-overdue', daysOverdue: 3, dueByHours: false }),
        ]);
    });

    it('lists a part within its hours warning window under /upcoming, and leaves out one already overdue by hours', async () => {
        db.part.findMany.mockResolvedValue([
            trackedPart('hours-soon', 1470, 1500, new Date(now + 200 * DAY)),
            trackedPart('hours-overdue', 1520, 1500, new Date(now + 5 * DAY)),
            trackedPart('date-soon', 100, 1500, new Date(now + 5 * DAY)),
            trackedPart('far', 100, 1500, new Date(now + 200 * DAY)),
            // Reviewer probe: date yesterday, counter 980 of 1000, warning 50: overdue wins.
            trackedPart('date-overdue-hours-soon', 980, 1000, new Date(now - DAY)),
        ]);
        const res = response();

        await handler('/upcoming')({ user: admin, query: { days: '30' } }, res);

        expect(res.body.data).toEqual([
            expect.objectContaining({ id: 'hours-soon', name: 'hours-soon', daysRemaining: null, hoursRemaining: 30, dueByHours: true }),
            expect.objectContaining({ id: 'date-soon', daysRemaining: 5, dueByHours: false }),
        ]);
    });

    it('uses the shared rule for dates: due today is upcoming, not overdue; a day later it is overdue by 1 day', async () => {
        const startOfToday = new Date(Math.floor(now / DAY) * DAY);
        const dateOnly = (id: string, date: Date) => ({ ...trackedPart(id, 0, 0, date), runningHoursEnabled: false, nextMaintenanceHours: null });
        db.part.findMany.mockResolvedValue([
            dateOnly('due-today', startOfToday),
            dateOnly('due-yesterday', new Date(startOfToday.getTime() - DAY)),
        ]);
        const overdue = response();
        await handler('/overdue')({ user: admin, query: {} }, overdue);
        expect(overdue.body.data).toEqual([expect.objectContaining({ id: 'due-yesterday', daysOverdue: 1 })]);

        const upcoming = response();
        await handler('/upcoming')({ user: admin, query: {} }, upcoming);
        expect(upcoming.body.data).toEqual([expect.objectContaining({ id: 'due-today', daysRemaining: 0 })]);
        // The window starts a day back so a date due earlier today is read.
        expect(db.part.findMany.mock.calls[1][0].where.OR[0].nextMaintenanceDate.gt.getTime()).toBe(now - DAY);

        db.part.count.mockResolvedValueOnce(2);
        const stats = response();
        await handler('/stats')({ user: admin, query: {} }, stats);
        expect(stats.body.data).toEqual(expect.objectContaining({ overdueMaintenance: 1, upcomingMaintenance: 1 }));
    });
    it('counts each part once: hours overdue adds to overdue, hours in window adds to upcoming', async () => {
        db.part.count.mockResolvedValueOnce(10); // parts
        db.part.findMany.mockResolvedValue([
            trackedPart('a', 1520, 1500, new Date(now + 60 * DAY)), // overdue by hours only
            trackedPart('b', 1520, 1500, new Date(now - DAY)), // overdue by both: already counted
            trackedPart('c', 1520, 1500, new Date(now + 3 * DAY)), // overdue by hours, upcoming by date: moves
            trackedPart('d', 1470, 1500, new Date(now + 60 * DAY)), // upcoming by hours only
            trackedPart('e', 1000, 1500, null), // not due
        ]);
        const res = response();

        await handler('/stats')({ user: admin, query: {} }, res);

        // a, b, c are overdue (hours or date), d is due by hours, e is not due; each part once.
        expect(res.body.data).toEqual(expect.objectContaining({
            overdueMaintenance: 3,
            upcomingMaintenance: 1,
            criticalAlerts: 3,
            healthScore: 70,
        }));
        // Every scheduled part is classified in memory by the shared rule (utils/maintenanceDue.ts).
        expect(db.part.findMany.mock.calls[0][0].where).toMatchObject({
            deletedAt: null,
            OR: [{ nextMaintenanceDate: { not: null } }, { runningHoursEnabled: true, nextMaintenanceHours: { not: null } }],
            system: { deletedAt: null, facility: { deletedAt: null, isActive: true } },
        });
    });
});
