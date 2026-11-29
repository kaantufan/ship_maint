import { Router, Request, Response } from 'express';
import { Prisma, UserRole } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import { OPEN_WORK_ORDER_STATUSES } from '../utils/workOrderScheduler';
import { maintenanceDueState, type DueFields } from '../utils/maintenanceDue';
import { buildActivePartScope } from './dashboard';
import {
    DOCUMENT_FACILITY_INCLUDE,
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
    parseOptionalFacilitySelector,
    resolveDocumentFacilityScope,
} from '../services/facilityScopeService';

/**
 * Read-only maintenance plan ("what is due, and when") and equipment history (inspection
 * evidence). Both reuse the scope of the existing list endpoints: tenant client, accessible
 * facilities, live part/system/facility.
 */
const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const PLAN_MAX_PAGE_SIZE = 100;
/** One export request returns at most this many rows of the current filter, in one scan. */
const PLAN_EXPORT_MAX_ROWS = 1000;
const HISTORY_MAX_PARTS = 200;
const HISTORY_MAX_PART_IDS = 100;
const HISTORY_MAX_EVENTS = 2000;

/** Parts that have a schedule: the same filter the planned-work-order scheduler scans. */
const SCHEDULED_WHERE: Prisma.PartWhereInput[] = [
    { nextMaintenanceDate: { not: null } },
    { runningHoursEnabled: true, nextMaintenanceHours: { not: null } },
];

export type PlanStatus = 'OVERDUE' | 'DUE_SOON' | 'PLANNED';
const STATUS_RANK: Record<PlanStatus, number> = { OVERDUE: 0, DUE_SOON: 1, PLANNED: 2 };

/**
 * Plan status from the product-wide due-state rule (utils/maintenanceDue.ts), which the
 * scheduler, the dashboard and the parts list use too; OK is shown as "planned".
 * `urgencyDays` merges date and hours into one ordering: days to the due date or the remaining
 * hours counted at 24 h a day (the earliest the counter can get there), whichever is sooner.
 */
export function planDueState(part: DueFields, now: Date) {
    const due = maintenanceDueState(part, now);
    const status: PlanStatus = due.status === 'OK' ? 'PLANNED' : due.status;
    const candidates = [
        part.nextMaintenanceDate ? (part.nextMaintenanceDate.getTime() - now.getTime()) / DAY_MS : null,
        due.hoursRemaining === null ? null : due.hoursRemaining / 24,
    ].filter((value): value is number => value !== null);
    return {
        status,
        daysRemaining: due.daysUntilDue,
        daysOverdue: due.dateOverdue ? -due.daysUntilDue! : null,
        hoursRemaining: due.hoursRemaining === null ? null : Math.round(due.hoursRemaining),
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
    // Hours-only items have no day interval (the 90-day default is not theirs): by hours at 24 h a day.
    interval: (row) => (row.nextMaintenanceDate ? row.maintenanceIntervalDays : row.maintenanceIntervalHours === null ? null : row.maintenanceIntervalHours / 24),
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
 * GET /maintenance-plan?facilityId&systemId&status&q&hoursOnly&sort&dir&page&limit&export
 * Every scheduled part in scope with its due state, sorted by urgency by default, paginated.
 * export=true returns the first PLAN_EXPORT_MAX_ROWS rows of the same filter in one response
 * (page and limit ignored); pagination.total tells the caller whether rows were left out.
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
        const exportMode = optionalScalar(req.query.export, 'export');
        if (exportMode !== undefined && exportMode !== 'true') throw new PlanQueryError('INVALID_PLAN_FILTER', 'export must be true');
        const own = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);
        if (status && !own(STATUS_RANK, status)) throw new PlanQueryError('INVALID_PLAN_FILTER', 'status must be OVERDUE, DUE_SOON or PLANNED');
        if (!own(SORTERS, sort)) throw new PlanQueryError('INVALID_PLAN_SORT', `sort must be one of ${Object.keys(SORTERS).join(', ')}`);
        if (dir !== 'asc' && dir !== 'desc') throw new PlanQueryError('INVALID_PLAN_SORT', 'dir must be asc or desc');
        const page = exportMode ? 1 : parsePositiveInteger(req.query.page, 1, 1_000_000);
        const limit = exportMode ? PLAN_EXPORT_MAX_ROWS : parsePositiveInteger(req.query.limit, 25, PLAN_MAX_PAGE_SIZE);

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

        // The work order of each listed part's cycle, in the part's own (accessible) facility. Same
        // predicate as the scheduler's de-duplication (workOrderScheduler.ts, generateForPart, the
        // openOrder query): open, or a completed planned order whose record still awaits a decision.
        // The due date only moves on approval, so such a part stays due but needs no new order.
        const openOrders = pageRows.length === 0 ? [] : await db.workOrder.findMany({
            where: {
                partId: { in: pageRows.map((row) => row.id) },
                facilityId: { in: [...new Set(pageRows.map((row) => row.system.facility.id))] },
                deletedAt: null,
                OR: [
                    { status: { in: [...OPEN_WORK_ORDER_STATUSES] } },
                    { type: 'PLANNED', status: 'COMPLETED', maintenanceRecord: { companyId: user.companyId, status: 'PENDING' } },
                ],
            },
            select: { id: true, workOrderNumber: true, status: true, type: true, partId: true, facilityId: true, maintenanceRecordId: true },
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
                    intervalDays: row.nextMaintenanceDate ? row.maintenanceIntervalDays : null,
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
                    openWorkOrder: order ? {
                        id: order.id,
                        workOrderNumber: order.workOrderNumber,
                        status: order.status,
                        // Done, record not yet approved: nothing to open, the approval moves the due date.
                        awaitingApproval: order.status === 'COMPLETED',
                        maintenanceRecordId: order.status === 'COMPLETED' ? order.maintenanceRecordId : null,
                    } : null,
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

const HISTORY_PART_SELECT = {
    id: true,
    name: true,
    partNumber: true,
    maintenanceIntervalDays: true,
    maintenanceIntervalHours: true,
    runningHoursEnabled: true,
    currentRunningHours: true,
    lastMaintenanceDate: true,
    nextMaintenanceDate: true,
    lastMaintenanceHours: true,
    nextMaintenanceHours: true,
    system: { select: { id: true, name: true, facility: { select: { id: true, name: true } } } },
} satisfies Prisma.PartSelect;

const personName = (relation: { name: string } | null | undefined, snapshot: string | null | undefined) =>
    relation?.name ?? snapshot ?? null;

/**
 * GET /maintenance-plan/history?partId= | partIds=a,b | systemId= | facilityId=
 * Everything recorded for the selected parts, oldest first: maintenance records (any status),
 * completed work orders, running-hours readings (downward corrections flagged) and attached
 * documents/photos. Bounded to HISTORY_MAX_PARTS parts and the latest HISTORY_MAX_EVENTS entries.
 * Only fields the existing endpoints show; REQUESTER gets no personnel names, nobody gets costs.
 */
router.get('/history', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const partId = optionalScalar(req.query.partId, 'partId');
        const partIdsRaw = optionalScalar(req.query.partIds, 'partIds', 4000);
        const systemId = optionalScalar(req.query.systemId, 'systemId');
        const facilityId = parseOptionalFacilitySelector(req.query.facilityId);
        const partIds = partIdsRaw ? [...new Set(partIdsRaw.split(',').map((id) => id.trim()).filter(Boolean))] : undefined;
        if ([partId, partIds, systemId, facilityId].filter(Boolean).length !== 1) {
            throw new PlanQueryError('INVALID_HISTORY_TARGET', 'Give exactly one of partId, partIds, systemId or facilityId');
        }
        if (partIds && partIds.length > HISTORY_MAX_PART_IDS) {
            throw new PlanQueryError('INVALID_HISTORY_TARGET', `At most ${HISTORY_MAX_PART_IDS} partIds`);
        }
        const hidePeople = user.role === UserRole.REQUESTER;

        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        if (facilityId) await assertEntityFacilityAccess(db, user, facilityId, accessibleFacilityIds);
        const found = await db.part.findMany({
            where: {
                ...(buildActivePartScope(accessibleFacilityIds, facilityId) as Prisma.PartWhereInput),
                ...(partId ? { id: partId } : partIds ? { id: { in: partIds } } : systemId ? { systemId } : {}),
            },
            select: HISTORY_PART_SELECT,
            orderBy: [{ system: { name: 'asc' } }, { name: 'asc' }, { id: 'asc' }],
            take: HISTORY_MAX_PARTS + 1,
        });
        if (partId && found.length === 0) {
            res.status(404).json({ error: { code: 'PART_NOT_FOUND', message: 'Part not found' } });
            return;
        }
        const parts = found.slice(0, HISTORY_MAX_PARTS);
        const ids = parts.map((part) => part.id);
        const facilityOf = new Map(parts.map((part) => [part.id, part.system.facility.id]));
        const inScope = (id: string | null) => id !== null && (accessibleFacilityIds === null || accessibleFacilityIds.includes(id));
        const take = HISTORY_MAX_EVENTS + 1;

        const [records, workOrders, readings] = await Promise.all([
            db.maintenanceRecord.findMany({
                where: { partId: { in: ids } },
                select: {
                    id: true, partId: true, performedDate: true, performedTime: true, workDescription: true,
                    notes: true, status: true, reviewComment: true, runningHoursReading: true, approvedAt: true,
                    maintenanceType: { select: { name: true } },
                    workOrder: { select: { id: true, workOrderNumber: true, deletedAt: true, facilityId: true } },
                    photos: { select: { id: true, fileName: true, caption: true }, orderBy: { createdAt: 'asc' } },
                    ...(hidePeople ? {} : {
                        performedBy: { select: { name: true } }, performedByNameSnapshot: true,
                        approvedBy: { select: { name: true } }, approvedByNameSnapshot: true,
                    }),
                },
                orderBy: [{ performedDate: 'desc' }, { id: 'desc' }],
                take,
            }),
            db.workOrder.findMany({
                where: { partId: { in: ids }, deletedAt: null, status: 'COMPLETED', facilityId: { in: [...new Set(facilityOf.values())] } },
                select: {
                    id: true, partId: true, facilityId: true, workOrderNumber: true, title: true, type: true,
                    completedDate: true, updatedAt: true, maintenanceRecordId: true,
                    ...(hidePeople ? {} : { completedBy: { select: { name: true } }, completedByNameSnapshot: true }),
                },
                orderBy: [{ completedDate: 'desc' }, { id: 'desc' }],
                take,
            }),
            db.runningHoursLog.findMany({
                where: { partId: { in: ids } },
                select: {
                    id: true, partId: true, reading: true, notes: true, recordedAt: true,
                    ...(hidePeople ? {} : { recordedBy: { select: { name: true } }, recordedByNameSnapshot: true }),
                },
                orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
                take,
            }),
        ]);
        const ownWorkOrders = workOrders.filter((order) => order.partId && order.facilityId === facilityOf.get(order.partId));

        // Documents of the parts, their records and their work orders, kept only when the
        // canonical document scope resolves to the part's own facility (as the download route checks).
        const documentRows = await db.document.findMany({
            where: {
                OR: [
                    { partId: { in: ids } },
                    { maintenanceRecordId: { in: records.map((record) => record.id) } },
                    { workOrderId: { in: ownWorkOrders.map((order) => order.id) } },
                ],
            },
            select: {
                id: true, title: true, fileName: true, createdAt: true, facilityId: true, malwareScanStatus: true,
                partId: true, systemId: true, maintenanceRecordId: true, workOrderId: true,
                ...DOCUMENT_FACILITY_INCLUDE,
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
        });
        const recordPart = new Map(records.map((record) => [record.id, record.partId]));
        const orderPart = new Map(ownWorkOrders.map((order) => [order.id, order.partId as string]));
        const documents = documentRows.flatMap((document) => {
            const owner = (document.maintenanceRecordId && recordPart.get(document.maintenanceRecordId))
                || (document.workOrderId && orderPart.get(document.workOrderId))
                || document.partId;
            const scope = resolveDocumentFacilityScope(document);
            if (!owner || scope.kind !== 'facility' || scope.facilityId !== facilityOf.get(owner)) return [];
            return [{ ...document, owner }];
        });
        const docsOf = (key: 'maintenanceRecordId' | 'workOrderId', id: string) => documents
            .filter((document) => document[key] === id)
            .map((document) => ({ id: document.id, name: document.title || document.fileName, scan: document.malwareScanStatus }));

        // Downward corrections: a reading below the one before it (the reason is its note).
        const previous = new Map<string, number>();
        const readingEvents = [...readings].reverse().map((log) => {
            const before = previous.get(log.partId);
            previous.set(log.partId, log.reading);
            return {
                kind: 'reading' as const,
                id: log.id,
                partId: log.partId,
                at: log.recordedAt,
                reading: log.reading,
                previousReading: before ?? null,
                correction: before !== undefined && log.reading < before,
                notes: log.notes,
                recordedBy: hidePeople ? null : personName(log.recordedBy, log.recordedByNameSnapshot),
            };
        });

        const events = [
            ...records.map((record) => ({
                kind: 'maintenance' as const,
                id: record.id,
                partId: record.partId,
                at: record.performedDate,
                performedTime: record.performedTime,
                status: record.status,
                description: record.workDescription,
                notes: record.notes,
                reviewComment: record.reviewComment,
                counter: record.runningHoursReading,
                maintenanceType: record.maintenanceType?.name ?? null,
                performedBy: hidePeople ? null : personName(record.performedBy, record.performedByNameSnapshot),
                approvedBy: hidePeople ? null : personName(record.approvedBy, record.approvedByNameSnapshot),
                approvedAt: record.approvedAt,
                // Linked only when the order is live and in the caller's scope (a part may have moved).
                workOrder: record.workOrder && !record.workOrder.deletedAt && inScope(record.workOrder.facilityId)
                    ? { id: record.workOrder.id, workOrderNumber: record.workOrder.workOrderNumber }
                    : null,
                documents: docsOf('maintenanceRecordId', record.id),
                photos: record.photos.map((photo) => ({
                    id: photo.id,
                    name: photo.caption || photo.fileName,
                    url: `/api/maintenance/${encodeURIComponent(record.id)}/photos/${encodeURIComponent(photo.id)}/download`,
                })),
            })),
            ...ownWorkOrders.map((order) => ({
                kind: 'workOrder' as const,
                id: order.id,
                partId: order.partId as string,
                at: order.completedDate ?? order.updatedAt,
                workOrderNumber: order.workOrderNumber,
                title: order.title,
                type: order.type,
                completedBy: hidePeople ? null : personName(order.completedBy, order.completedByNameSnapshot),
                maintenanceRecordId: order.maintenanceRecordId,
                documents: docsOf('workOrderId', order.id),
            })),
            ...readingEvents,
            ...documents
                .filter((document) => !document.maintenanceRecordId && !document.workOrderId)
                .map((document) => ({
                    kind: 'document' as const,
                    id: document.id,
                    partId: document.owner,
                    at: document.createdAt,
                    name: document.title || document.fileName,
                    scan: document.malwareScanStatus,
                })),
        ].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));

        const eventsTruncated = events.length > HISTORY_MAX_EVENTS
            || [records, workOrders, readings].some((rows) => rows.length > HISTORY_MAX_EVENTS);
        // Documents have their own cap across all items: older records can lose attachments.
        const attachmentsTruncated = documentRows.length > HISTORY_MAX_EVENTS;

        res.json({
            success: true,
            data: {
                parts: parts.map((part) => {
                    const tracked = part.runningHoursEnabled && part.nextMaintenanceHours !== null;
                    return {
                        id: part.id,
                        name: part.name,
                        partNumber: part.partNumber,
                        facility: part.system.facility,
                        system: { id: part.system.id, name: part.system.name },
                        intervalDays: part.nextMaintenanceDate ? part.maintenanceIntervalDays : null,
                        intervalHours: tracked ? part.maintenanceIntervalHours : null,
                        lastMaintenanceDate: part.lastMaintenanceDate,
                        nextMaintenanceDate: part.nextMaintenanceDate,
                        currentRunningHours: part.runningHoursEnabled ? part.currentRunningHours : null,
                        nextMaintenanceHours: tracked ? part.nextMaintenanceHours : null,
                    };
                }),
                events: events.slice(0, HISTORY_MAX_EVENTS).reverse(),
                truncated: { parts: found.length > HISTORY_MAX_PARTS, events: eventsTruncated, attachments: attachmentsTruncated },
                limits: { parts: HISTORY_MAX_PARTS, events: HISTORY_MAX_EVENTS },
            },
        });
    } catch (error) {
        sendError(res, error, 'MAINTENANCE_HISTORY_FAILED', 'Failed to fetch the equipment history');
    }
});

export default router;
