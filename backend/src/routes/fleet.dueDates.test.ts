import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetTenantPrisma } = vi.hoisted(() => ({ mockGetTenantPrisma: vi.fn() }));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/logger', () => ({ default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock('../middleware', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../config/cache', () => ({
    default: { get: vi.fn(() => undefined), set: vi.fn() },
    cacheKey: (...parts: string[]) => parts.join(':'),
}));

import fleetRouter from './fleet';
import { maintenanceDueState, overdueCutoff } from '../utils/maintenanceDue';

type Handler = (req: unknown, res: unknown) => Promise<void>;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };
type DateFilter = { lt?: Date; lte?: Date; gt?: Date; gte?: Date };

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 10, 29, 10, 0, 0);
const startOfToday = Date.UTC(2026, 10, 29);
// Due dates as stored for a picked day: 00:00 UTC.
const parts = [
    { id: 'due-today', name: 'Today', criticality: 'MEDIUM', nextMaintenanceDate: new Date(startOfToday) },
    { id: 'due-yesterday', name: 'Yesterday', criticality: 'MEDIUM', nextMaintenanceDate: new Date(startOfToday - DAY) },
    { id: 'due-in-3-days', name: 'Soon', criticality: 'MEDIUM', nextMaintenanceDate: new Date(startOfToday + 3 * DAY) },
];

/** Evaluates the date part of a Prisma where on the fixtures, so the counts are the real filter's. */
function matches(filter: DateFilter | undefined, date: Date) {
    if (!filter) return true;
    const t = date.getTime();
    return (filter.lt === undefined || t < filter.lt.getTime())
        && (filter.lte === undefined || t <= filter.lte.getTime())
        && (filter.gt === undefined || t > filter.gt.getTime())
        && (filter.gte === undefined || t >= filter.gte.getTime());
}
const selected = (args: { where: { nextMaintenanceDate?: DateFilter } }) => parts.filter((p) => matches(args.where.nextMaintenanceDate, p.nextMaintenanceDate));

function handler(path: string): Handler {
    const layer = (fleetRouter as unknown as { stack: Layer[] }).stack.find((entry) => entry.route?.path === path && entry.route.methods.get);
    if (!layer?.route) throw new Error(`GET ${path} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

async function call(path: string) {
    type Body = { data: Record<string, unknown> & Array<Record<string, unknown>> };
    type Res = { statusCode: number; body: Body; status(code: number): Res; json(body: Body): Res };
    const res: Res = {
        statusCode: 200,
        body: undefined as unknown as Body,
        status(code: number) { res.statusCode = code; return res; },
        json(body: Body) { res.body = body; return res; },
    };
    await handler(path)({ user: { id: 'admin-1', companyId: 'company-1', role: 'ADMIN' }, facility: { id: 'facility-1' }, query: {}, headers: {} }, res);
    return res;
}

const zero = () => vi.fn().mockResolvedValue(0);

beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
    mockGetTenantPrisma.mockReturnValue({
        facility: { count: vi.fn().mockResolvedValue(1), findMany: vi.fn().mockResolvedValue([{ id: 'facility-1', name: 'MV One', facilityType: null, systems: [{ id: 'system-1' }], _count: { systems: 1, certificates: 0, surveys: 0, workOrders: 0 } }]) },
        system: { count: vi.fn().mockResolvedValue(1), findMany: vi.fn().mockResolvedValue([{ id: 'system-1' }]) },
        part: {
            count: vi.fn(async (args: { where: { nextMaintenanceDate?: DateFilter } }) => selected(args).length),
            findMany: vi.fn(async (args: { where: { nextMaintenanceDate?: DateFilter } }) => selected(args).map((p) => ({ ...p, system: { name: 'Engine', facility: { id: 'facility-1', name: 'MV One' } } }))),
        },
        certificate: { count: zero(), findMany: vi.fn().mockResolvedValue([]) },
        survey: { count: zero(), findMany: vi.fn().mockResolvedValue([]) },
        workOrder: { count: zero() },
        maintenanceRecord: { count: zero() },
    });
});

afterEach(() => {
    vi.useRealTimers();
});

describe('fleet counts use the shared overdue rule (due today is not overdue)', () => {
    it('the cutoff is exactly the instant maintenanceDueState turns a date overdue', () => {
        const cutoff = overdueCutoff(new Date(now));
        const state = (date: number) => maintenanceDueState({
            nextMaintenanceDate: new Date(date), warningDaysBefore: 7, runningHoursEnabled: false,
            currentRunningHours: 0, nextMaintenanceHours: null, warningHoursBefore: 0,
        }, new Date(now)).status;
        expect(state(cutoff.getTime())).toBe('OVERDUE');
        expect(state(cutoff.getTime() + 1)).not.toBe('OVERDUE');
    });

    it('overview: yesterday is overdue; today and in three days are due soon; never both', async () => {
        const res = await call('/overview');
        expect(res.body.data).toMatchObject({ totalParts: 3, overdueMaintenance: 1, upcomingMaintenance: 2 });
    });

    it('health scores: the same counts', async () => {
        const res = await call('/health-scores');
        expect(res.body.data[0]).toMatchObject({ overdueMaintenanceCount: 1, upcomingMaintenanceCount: 2 });
    });

    it('alerts: only the item due yesterday, one day overdue', async () => {
        const res = await call('/alerts');
        const alerts = res.body.data.filter((alert: Record<string, unknown>) => alert.type === 'overdue_maintenance');
        expect(alerts).toEqual([expect.objectContaining({ title: 'Overdue maintenance: Yesterday', daysOverdue: 1 })]);
    });

    it('comparison: one overdue item', async () => {
        const res = await call('/comparison');
        expect(res.body.data[0]).toMatchObject({ totalParts: 3, overdueParts: 1 });
    });
});
