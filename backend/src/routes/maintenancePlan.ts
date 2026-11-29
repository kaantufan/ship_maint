import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import { OPEN_WORK_ORDER_STATUSES, plannedMaintenanceDue } from '../utils/workOrderScheduler';
import { buildActivePartScope, hoursDue } from './dashboard';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
    parseOptionalFacilitySelector,
} from '../services/facilityScopeService';

/**
 * Read-only maintenance plan ("what is due, and when"). It reuses the scope of the existing list
 * endpoints: tenant client, accessible facilities, live part/system/facility.
 */
const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_MAX_PAGE_SIZE = 100;

/** Parts that have a schedule: the same filter the planned-work-order scheduler scans. */
const SCHEDULED_WHERE: Prisma.PartWhereInput[] = [
    { nextMaintenanceDate: { not: null } },
    { runningHoursEnabled: true, nextMaintenanceHours: { not: null } },
];

export type PlanStatus = 'OVERDUE' | 'DUE_SOON' | 'PLANNED';
const STATUS_RANK: Record<PlanStatus, number> = { OVERDUE: 0, DUE_SOON: 1, PLANNED: 2 };

type DueInput = {
    nextMaintenanceDate: Date | null;
    warningDaysBefore: number;
    runningHoursEnabled: boolean;
    currentRunningHours: number;
    nextMaintenanceHours: number | null;
    warningHoursBefore: number;
};

/**
 * Plan status from the two existing rules, so the plan, the dashboard and the scheduler agree:
 * overdue is the dashboard's (date passed, or counter at/over its threshold); due soon is the
 * scheduler's window in which it opens the planned work order; otherwise planned.
 * `urgencyDays` merges date and hours into one ordering: days to the due date or the remaining
 * hours counted at 24 h a day (the earliest the counter can get there), whichever is sooner.
 */
export function planDueState(part: DueInput, now: Date) {
    const window = plannedMaintenanceDue(part, now);
    const hours = hoursDue(part);
    const dateOverdue = !!part.nextMaintenanceDate && part.nextMaintenanceDate.getTime() < now.getTime();
    const status: PlanStatus = dateOverdue || hours.hoursOverdue
        ? 'OVERDUE'
        : window.dueByDate || window.dueByHours ? 'DUE_SOON' : 'PLANNED';
    const candidates = [
        part.nextMaintenanceDate ? (part.nextMaintenanceDate.getTime() - now.getTime()) / DAY_MS : null,
        hours.hoursRemaining === null ? null : hours.hoursRemaining / 24,
    ].filter((value): value is number => value !== null);
    return {
        status,
        daysRemaining: window.daysUntilDue,
        // Same arithmetic as GET /dashboard/overdue.
        daysOverdue: dateOverdue ? Math.ceil((now.getTime() - part.nextMaintenanceDate!.getTime()) / DAY_MS) : null,
        hoursRemaining: hours.hoursRemaining === null ? null : Math.round(hours.hoursRemaining),
        urgencyDays: candidates.length ? Math.min(...candidates) : null,
    };
}

const PLAN_PART_SELECT = {
    id: true,
    name: true,
    partNumber: true,
    criticality: true,
    maintenanceIntervalDays: true,
    warningDaysBefore: true,
    lastMaintenanceDate: true,
    nextMaintenanceDate: true,
    runningHoursEnabled: true,
    currentRunningHours: true,
    maintenanceIntervalHours: true,
    warningHoursBefore: true,
    lastMaintenanceHours: true,
    nextMaintenanceHours: true,
    system: { select: { id: true, name: true, facility: { select: { id: true, name: true } } } },
} satisfies Prisma.PartSelect;

type PlanPart = Prisma.PartGetPayload<{ select: typeof PLAN_PART_SELECT }>;
type PlanRow = PlanPart & ReturnType<typeof planDueState>;

const text = (value: string | null | undefined) => (value ?? '').toLocaleLowerCase();
const time = (value: Date | null) => (value ? value.getTime() : null);
const SORTERS: Record<string, (row: PlanRow) => string | number | null> = {
    urgency: (row) => STATUS_RANK[row.status] * 1e9 + (row.urgencyDays ?? 1e8),
    status: (row) => STATUS_RANK[row.status] * 1e9 + (row.urgencyDays ?? 1e8),
    remaining: (row) => row.urgencyDays,
    facility: (row) => text(row.system.facility.name),
    system: (row) => text(row.system.name),
    name: (row) => text(row.name),
    partNumber: (row) => (row.partNumber ? text(row.partNumber) : null),
    interval: (row) => row.maintenanceIntervalDays,
    lastMaintenance: (row) => time(row.lastMaintenanceDate),
    nextDue: (row) => time(row.nextMaintenanceDate),
};

function compareRows(sort: string, dir: 'asc' | 'desc') {
    const key = SORTERS[sort];
    const sign = dir === 'asc' ? 1 : -1;
    return (a: PlanRow, b: PlanRow) => {
        const av = key(a);
        const bv = key(b);
        // Empty values last in both directions.
        if (av !== bv) {
            if (av === null) return 1;
            if (bv === null) return -1;
            const diff = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv));
            if (diff !== 0) return diff * sign;
        }
        return text(a.system.facility.name).localeCompare(text(b.system.facility.name))
            || text(a.system.name).localeCompare(text(b.system.name))
            || text(a.name).localeCompare(text(b.name))
            || a.id.localeCompare(b.id);
    };
}

class PlanQueryError extends Error {
    constructor(readonly code: string, message: string) {
        super(message);
    }
}

function optionalScalar(value: unknown, name: string, maxLength = 100): string | undefined {
    if (value === undefined || value === '') return undefined;
    if (typeof value !== 'string' || value.length > maxLength) {
        throw new PlanQueryError('INVALID_PLAN_FILTER', `${name} must be a single value`);
    }
    return value.trim() || undefined;
}

function sendError(res: Response, error: unknown, code: string, message: string) {
    if (error instanceof FacilityScopeError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
    }
    if (error instanceof PlanQueryError) {
        res.status(400).json({ error: { code: error.code, message: error.message } });
        return;
    }
    logger.error(message, { error });
    res.status(500).json({ error: { code, message } });
}

/**
 * GET /maintenance-plan?facilityId&systemId&status&q&hoursOnly&sort&dir&page&limit
 * Every scheduled part in scope with its due state, sorted by urgency by default, paginated.
 */
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const facilityId = parseOptionalFacilitySelector(req.query.facilityId);
        const systemId = optionalScalar(req.query.systemId, 'systemId');
        const status = optionalScalar(req.query.status, 'status');
        const q = optionalScalar(req.query.q, 'q');
        const sort = optionalScalar(req.query.sort, 'sort') ?? 'urgency';
        const dir = optionalScalar(req.query.dir, 'dir') ?? 'asc';
        const hoursOnly = req.query.hoursOnly === 'true';
        const own = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);
        if (status && !own(STATUS_RANK, status)) throw new PlanQueryError('INVALID_PLAN_FILTER', 'status must be OVERDUE, DUE_SOON or PLANNED');
        if (!own(SORTERS, sort)) throw new PlanQueryError('INVALID_PLAN_SORT', `sort must be one of ${Object.keys(SORTERS).join(', ')}`);
        if (dir !== 'asc' && dir !== 'desc') throw new PlanQueryError('INVALID_PLAN_SORT', 'dir must be asc or desc');
        const page = parsePositiveInteger(req.query.page, 1, 1_000_000);
        const limit = parsePositiveInteger(req.query.limit, 25, PLAN_MAX_PAGE_SIZE);

        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        if (facilityId) await assertEntityFacilityAccess(db, user, facilityId, accessibleFacilityIds);
        const scope = buildActivePartScope(accessibleFacilityIds, facilityId) as Prisma.PartWhereInput;

        const filters: Prisma.PartWhereInput[] = [{ OR: SCHEDULED_WHERE }];
        if (systemId) filters.push({ systemId });
        if (hoursOnly) filters.push(SCHEDULED_WHERE[1]);
        if (q) {
            filters.push({
                OR: [
                    { name: { contains: q, mode: 'insensitive' } },
                    { partNumber: { contains: q, mode: 'insensitive' } },
                    { system: { name: { contains: q, mode: 'insensitive' } } },
                ],
            });
        }

        const now = new Date();
        // shortcut: the due state compares three columns, which a Prisma filter cannot, so every
        // matching part of the scope is read (narrow select) and sorted in memory, as the dashboard
        // does; fine for fleet-sized tenants, move to SQL past tens of thousands of parts.
        const [parts, equipment, scheduled] = await Promise.all([
            db.part.findMany({ where: { ...scope, AND: filters }, select: PLAN_PART_SELECT }),
            db.part.count({ where: scope }),
            db.part.count({ where: { ...scope, OR: SCHEDULED_WHERE } }),
        ]);

        const rows: PlanRow[] = parts.map((part) => ({ ...part, ...planDueState(part, now) }));
        const counts: Record<PlanStatus, number> = { OVERDUE: 0, DUE_SOON: 0, PLANNED: 0 };
        for (const row of rows) counts[row.status] += 1;
        const filtered = status ? rows.filter((row) => row.status === status) : rows;
        filtered.sort(compareRows(sort, dir));
        const pageRows = filtered.slice((page - 1) * limit, page * limit);

        // The open work order of each listed part, in the part's own (accessible) facility.
        const openOrders = pageRows.length === 0 ? [] : await db.workOrder.findMany({
            where: {
                partId: { in: pageRows.map((row) => row.id) },
                facilityId: { in: [...new Set(pageRows.map((row) => row.system.facility.id))] },
                deletedAt: null,
                status: { in: [...OPEN_WORK_ORDER_STATUSES] },
            },
            select: { id: true, workOrderNumber: true, status: true, type: true, partId: true, facilityId: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });

        res.json({
            success: true,
            data: pageRows.map((row) => {
                const own = openOrders.filter((order) => order.partId === row.id && order.facilityId === row.system.facility.id);
                const order = own.find((candidate) => candidate.type === 'PLANNED') ?? own[0];
                const tracked = row.runningHoursEnabled && row.nextMaintenanceHours !== null;
                return {
                    id: row.id,
                    name: row.name,
                    partNumber: row.partNumber,
                    criticality: row.criticality,
                    facility: row.system.facility,
                    system: { id: row.system.id, name: row.system.name },
                    hoursTracked: tracked,
                    intervalDays: row.maintenanceIntervalDays,
                    intervalHours: tracked ? row.maintenanceIntervalHours : null,
                    lastMaintenanceDate: row.lastMaintenanceDate,
                    lastMaintenanceHours: tracked ? row.lastMaintenanceHours : null,
                    nextMaintenanceDate: row.nextMaintenanceDate,
                    nextMaintenanceHours: tracked ? row.nextMaintenanceHours : null,
                    currentRunningHours: tracked ? row.currentRunningHours : null,
                    status: row.status,
                    daysRemaining: row.daysRemaining,
                    daysOverdue: row.daysOverdue,
                    hoursRemaining: row.hoursRemaining,
                    openWorkOrder: order ? { id: order.id, workOrderNumber: order.workOrderNumber, status: order.status } : null,
                };
            }),
            pagination: { page, limit, total: filtered.length, pages: Math.ceil(filtered.length / limit) },
            counts,
            scope: { equipment, scheduled },
        });
    } catch (error) {
        sendError(res, error, 'MAINTENANCE_PLAN_FAILED', 'Failed to fetch the maintenance plan');
    }
});

export default router;
