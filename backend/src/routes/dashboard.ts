import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import { UserRole, Sector, CertificateStatus } from '@prisma/client';
import { certificateStatusWhere } from '../services/certificateService';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import cache, { cacheKey } from '../config/cache';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    facilityScopeFingerprint,
    getAccessibleFacilityIds,
    parseOptionalFacilitySelector,
} from '../services/facilityScopeService';

const router = Router();

const isAdminRole = (role: UserRole): boolean =>
    role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;

function buildActivePartScope(
    accessibleFacilityIds: string[] | null,
    facilityId?: string
): Record<string, unknown> {
    return {
        deletedAt: null,
        system: {
            deletedAt: null,
            ...(facilityId
                ? { facilityId }
                : accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
            facility: { deletedAt: null, isActive: true },
        },
    };
}

/** Parts that can fall due by running hours. */
const HOURS_TRACKED_WHERE = { runningHoursEnabled: true, nextMaintenanceHours: { not: null } };

type HoursDueFields = {
    runningHoursEnabled?: boolean;
    currentRunningHours?: number;
    nextMaintenanceHours?: number | null;
    warningHoursBefore?: number;
};

/**
 * Running-hours due state, with the window the planned-work-order scheduler opens orders in:
 * overdue once the counter reaches nextMaintenanceHours, upcoming within warningHoursBefore.
 */
function hoursDue(part: HoursDueFields) {
    if (!part.runningHoursEnabled || part.nextMaintenanceHours == null) {
        return { hoursRemaining: null, hoursOverdue: false, hoursUpcoming: false };
    }
    const hoursRemaining = part.nextMaintenanceHours - (part.currentRunningHours ?? 0);
    return {
        hoursRemaining,
        hoursOverdue: hoursRemaining <= 0,
        hoursUpcoming: hoursRemaining > 0 && hoursRemaining <= (part.warningHoursBefore ?? 0),
    };
}

/** Open work orders past their due date (ON_HOLD is paused, drafts are not yet released). */
function buildOverdueWorkOrderWhere(
    accessibleFacilityIds: string[] | null,
    facilityId: string | undefined,
    now: Date
): Record<string, unknown> {
    return {
        status: { in: ['OPEN', 'IN_PROGRESS'] },
        deletedAt: null,
        dueDate: { lt: now },
        ...(facilityId
            ? { facilityId }
            : accessibleFacilityIds !== null
                ? { facilityId: { in: accessibleFacilityIds } }
                : {}),
    };
}

const sendDashboardScopeError = (res: Response, error: unknown): boolean => {
    if (!(error instanceof FacilityScopeError)) return false;
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return true;
};

// Dashboard summary stats (company-scoped via extension, optional facility filter)
router.get('/stats', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const isAdmin = isAdminRole(user.role);
        const facilityId = parseOptionalFacilitySelector(req.query.facilityId);
        const db = getTenantPrisma(user.companyId);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        const scopeFingerprint = facilityScopeFingerprint(accessibleFacilityIds);
        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId, accessibleFacilityIds);
        }

        // Cache key includes role and facilityId
        const ck = cacheKey(
            user.companyId,
            'dashboard',
            'stats',
            isAdmin ? 'admin' : user.id,
            scopeFingerprint,
            facilityId || 'all'
        );
        const cached = cache.get<any>(ck);
        if (cached) {
            res.json({ success: true, data: cached });
            return;
        }

        const now = new Date();

        const facilityWhere: any = { deletedAt: null };
        const partWhere: any = buildActivePartScope(accessibleFacilityIds, facilityId);
        const recordWhere: any = {
            part: buildActivePartScope(accessibleFacilityIds, facilityId),
        };

        if (accessibleFacilityIds !== null) {
            facilityWhere.id = { in: accessibleFacilityIds };
        }

        // Facility-level filtering
        if (facilityId) {
            facilityWhere.id = facilityId;
        }

        // V7.1 — Sektör tespiti (KPI varyantları için)
        let sector: Sector = Sector.DEFAULT;
        if (facilityId) {
            const f = await db.facility.findUnique({ where: { id: facilityId }, select: { sector: true } });
            if (f?.sector) sector = f.sector;
        }

        const hasOperationalInventoryScope = accessibleFacilityIds === null
            || accessibleFacilityIds.length > 0;
        const lowStockPromise = hasOperationalInventoryScope
            ? db.$queryRaw<[{ count: bigint }]>`
                SELECT COUNT(*) AS count
                FROM inventory_items item
                INNER JOIN facilities facility
                    ON item."facilityId" = facility.id
                   AND facility."companyId" = item."companyId"
                WHERE item."currentStock" <= item."minimumStock"
                  AND item."deletedAt" IS NULL
                  AND item."companyId" = ${user.companyId}
                  AND item."facilityId" IS NOT NULL
                  AND facility."deletedAt" IS NULL
                  AND facility."isActive" = true
                  AND (${facilityId ?? null}::text IS NULL OR item."facilityId" = ${facilityId ?? null})
                  AND (${accessibleFacilityIds === null}::boolean
                       OR item."facilityId" = ANY(${accessibleFacilityIds ?? []}::text[]))
            `.then((result: any) => Number(result[0]?.count || 0))
            : Promise.resolve(0);
        const quarantinedInventoryPromise = isAdmin
            ? db.inventoryItem.count({ where: { deletedAt: null, facilityId: null } })
            : Promise.resolve(0);

        // SLA metrics are deliberately derived from active, facility-bound
        // tracking rows.  This excludes legacy tenant-wide configs, disabled
        // facilities, deleted facilities and terminal work orders.  Never use
        // a company-wide `slaConfig.count()` here: it leaks setup metadata and
        // makes a disabled facility look operational.
        const slaFacilityFilter = facilityId
            ? facilityId
            : accessibleFacilityIds !== null
                ? { in: accessibleFacilityIds }
                : undefined;
        const hasSlaScope = slaFacilityFilter !== undefined
            ? typeof slaFacilityFilter === 'string' || slaFacilityFilter.in.length > 0
            : true;
        const slaCountPromise = hasSlaScope && db.workOrderSLA?.count
            ? Promise.resolve().then(() => db.workOrderSLA.count({
                where: {
                    facilityId: slaFacilityFilter,
                    slaConfig: {
                        is: {
                            isActive: true,
                            facilityId: { not: null },
                            facility: { is: { deletedAt: null, isActive: true, slaEnabled: true } },
                        },
                    },
                    workOrder: {
                        is: {
                            deletedAt: null,
                            facilityId: slaFacilityFilter,
                            status: { notIn: ['COMPLETED', 'CANCELLED'] },
                        },
                    },
                },
            })).then((count: number) => Number(count) || 0)
                .catch((err: any) => {
                    logger.warn('sla count failed', { err: String(err) });
                    return 0;
                })
            : Promise.resolve(0);

        const certificateFacilityWhere = facilityId
            ? { facilityId }
            : (accessibleFacilityIds !== null
                ? { facilityId: { in: accessibleFacilityIds } }
                : {});
        // Counted from the expiry date, so the numbers are right before the daily job has run.
        const certificateCount = (status: CertificateStatus) => db.certificate.count({
            where: { ...certificateStatusWhere(status, now), ...certificateFacilityWhere },
        }).catch((err: unknown) => { logger.warn('certificate count failed', { err: String(err) }); return 0; });

        const [facilityCount, partCount, pendingCount, overdueCount, upcomingCount, lowStockCount, quarantinedInventoryCount, openWorkOrderCount, overdueWorkOrderCount, expiringCertsCount, expiredCertsCount, personnelCount, slaCount] = await Promise.all([
            db.facility.count({ where: facilityWhere }),
            db.part.count({ where: partWhere }),
            db.maintenanceRecord.count({ where: { ...recordWhere, status: 'PENDING' } }),
            db.part.count({ where: { ...partWhere, nextMaintenanceDate: { lt: now } } }),
            db.part.count({
                where: {
                    ...partWhere,
                    nextMaintenanceDate: { gte: now, lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000) }
                }
            }),
            lowStockPromise,
            quarantinedInventoryPromise,
            // Open work orders count — ON_HOLD is still open work, just paused
            db.workOrder.count({
                where: {
                    status: { in: ['OPEN', 'IN_PROGRESS', 'ON_HOLD'] },
                    deletedAt: null,
                    ...(facilityId
                        ? { facilityId }
                        : (accessibleFacilityIds !== null
                            ? { facilityId: { in: accessibleFacilityIds } }
                            : {}))
                }
            }),
            db.workOrder.count({ where: buildOverdueWorkOrderWhere(accessibleFacilityIds, facilityId, now) }),
            // V7.1 — Sertifika expiry (sektörel KPI: MARITIME/AVIATION/ENERGY/WATER); renewed/suspended never count.
            certificateCount(CertificateStatus.EXPIRING_SOON),
            certificateCount(CertificateStatus.EXPIRED),
            // v7.4 A10 — SetupChecklist real counts (company-wide; tenant extension scopes companyId).
            // Promise.resolve wrapper: tolerates partial prisma mocks in tests.
            isAdmin ? Promise.resolve()
                .then(() => db.user.count({ where: { deletedAt: null } }))
                .then((n: any) => Number(n) || 0)
                .catch((err: any) => { logger.warn('user count failed', { err: String(err) }); return 0; }) : Promise.resolve(0),
            slaCountPromise
        ]);

        // A part is overdue when its date or its counter is past due, upcoming otherwise when
        // either falls in its window; each part counts once.
        // shortcut: hours-tracked parts are read and evaluated in memory (three columns cannot be
        // compared in a Prisma filter); fine for fleet-sized tenants, move to SQL past thousands.
        const hoursTracked = await db.part.findMany({
            where: { ...partWhere, ...HOURS_TRACKED_WHERE },
            select: {
                nextMaintenanceDate: true,
                runningHoursEnabled: true,
                currentRunningHours: true,
                nextMaintenanceHours: true,
                warningHoursBefore: true,
            },
        });
        const weekEnd = now.getTime() + 7 * 24 * 60 * 60 * 1000;
        let overdueMaintenanceCount = overdueCount;
        let upcomingMaintenanceCount = upcomingCount;
        for (const part of hoursTracked ?? []) {
            const due = hoursDue(part);
            const date = part.nextMaintenanceDate?.getTime();
            const dateOverdue = date !== undefined && date < now.getTime();
            const dateUpcoming = date !== undefined && date >= now.getTime() && date <= weekEnd;
            if (due.hoursOverdue && !dateOverdue) {
                overdueMaintenanceCount += 1;
                if (dateUpcoming) upcomingMaintenanceCount -= 1;
            } else if (due.hoursUpcoming && !dateOverdue && !dateUpcoming) {
                upcomingMaintenanceCount += 1;
            }
        }

        // V7.1 — Basit healthScore: (1 - overdueOrani) * 100
        const healthScore = partCount > 0
            ? Math.max(0, Math.min(100, Math.round((1 - overdueMaintenanceCount / partCount) * 100)))
            : null;

        // Overdue parts and overdue work orders are both "needs attention now".
        const criticalCount = overdueMaintenanceCount + overdueWorkOrderCount;

        // V7.1 — Sektör-aware response (Dashboard.tsx getHealthKpi/getCriticalKpi/getActiveWorkKpi resolverleri buna bakar)
        const data = {
            // Bagimsiz alanlar (her sektörde aynı)
            facilities: facilityCount,
            parts: partCount,
            pendingApprovals: pendingCount,
            overdueMaintenance: overdueMaintenanceCount,
            overdueWorkOrders: overdueWorkOrderCount,
            upcomingMaintenance: upcomingMaintenanceCount,
            lowStockItems: lowStockCount,
            quarantinedInventoryItems: quarantinedInventoryCount,
            openWorkOrders: openWorkOrderCount,
            personnel: personnelCount,
            slas: slaCount,

            // Frontend Dashboard.tsx alias'lari (V7.1)
            activeWorkOrders: openWorkOrderCount,
            criticalAlerts: criticalCount,
            healthScore,

            // Sektör-spesifik KPI alanlari
            sector,
            expiringCerts: expiringCertsCount,
            expiredCerts: expiredCertsCount,
            criticalAlarms: criticalCount,
            // No source query exists for these sector KPIs yet. Null prevents
            // the UI from presenting an unmeasured metric as a real zero.
            slaBreachRisk: null as number | null,
            regulatoryDue: null as number | null,
            seasonalTasks: null as number | null,
            siteRisks: null as number | null,
            pendingRequests: pendingCount,
            overdueServices: criticalCount,

            // Performans/uptime — V7.2 IoT/sensor entegrasyonunda
            oee: null as number | null,
            gridUptime: null as number | null,
            networkUptime: null as number | null,
            processUptime: null as number | null,
            fleetReadiness: null as number | null,
            equipmentReadiness: null as number | null
        };

        // Cache for 30 seconds — dashboard data is near-real-time, not live
        cache.set(ck, data, 30);

        res.json({ success: true, data });
    } catch (error) {
        if (sendDashboardScopeError(res, error)) return;
        logger.error('Error fetching dashboard stats', { error });
        res.status(500).json({
            error: { code: 'DASHBOARD_STATS_FAILED', message: 'Failed to fetch dashboard stats' },
        });
    }
});

// Upcoming maintenance (for calendar, optional facility filter)
router.get('/upcoming', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;
        const days = parsePositiveInteger(req.query.days, 30, 365);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId as string, accessibleFacilityIds);
        }
        const now = new Date();
        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + Number(days));

        const partWhere: any = {
            ...buildActivePartScope(accessibleFacilityIds, facilityId as string | undefined),
            // Hours-tracked parts are read too and kept below only when due by hours.
            OR: [
                { nextMaintenanceDate: { gte: now, lte: futureDate } },
                HOURS_TRACKED_WHERE,
            ]
        };

        const parts = await db.part.findMany({
            where: partWhere,
            include: {
                system: {
                    include: {
                        facility: { select: { id: true, name: true } }
                    }
                }
            },
            orderBy: { nextMaintenanceDate: 'asc' }
        });

        const inDateWindow = (date: Date | null) =>
            !!date && date.getTime() >= now.getTime() && date.getTime() <= futureDate.getTime();
        // A part overdue by date or by hours is listed under /overdue only (overdue wins).
        const calendarEvents = parts.flatMap(part => {
            const due = hoursDue(part);
            const dateDue = inDateWindow(part.nextMaintenanceDate);
            const dateOverdue = !!part.nextMaintenanceDate && part.nextMaintenanceDate.getTime() < now.getTime();
            if (dateOverdue || due.hoursOverdue || (!dateDue && !due.hoursUpcoming)) return [];
            return [{
                id: part.id,
                title: `${part.name} Maintenance`,
                // The web UI names the item from this, in the reader's language; `title` stays for older clients.
                name: part.name,
                date: part.nextMaintenanceDate,
                facility: part.system.facility.name,
                system: part.system.name,
                criticality: part.criticality,
                daysRemaining: dateDue
                    ? Math.ceil((part.nextMaintenanceDate!.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
                    : null,
                // Running hours info
                runningHoursEnabled: part.runningHoursEnabled || false,
                currentRunningHours: part.currentRunningHours || 0,
                nextMaintenanceHours: part.nextMaintenanceHours ?? null,
                hoursRemaining: due.hoursRemaining === null ? null : Math.round(due.hoursRemaining),
                dueByHours: due.hoursUpcoming,
            }];
        });

        res.json({ success: true, data: calendarEvents });
    } catch (error) {
        if (sendDashboardScopeError(res, error)) return;
        logger.error('Error fetching upcoming maintenance', { error });
        res.status(500).json({
            error: { code: 'DASHBOARD_UPCOMING_FAILED', message: 'Failed to fetch upcoming maintenance' },
        });
    }
});

// Overdue maintenance (optional facility filter)
router.get('/overdue', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId as string, accessibleFacilityIds);
        }
        const now = new Date();

        const partWhere: any = {
            ...buildActivePartScope(accessibleFacilityIds, facilityId as string | undefined),
            // Hours-tracked parts are read too and kept below only when overdue by hours.
            OR: [{ nextMaintenanceDate: { lt: now } }, HOURS_TRACKED_WHERE]
        };

        const parts = await db.part.findMany({
            where: partWhere,
            include: {
                system: {
                    include: {
                        facility: { select: { id: true, name: true } }
                    }
                }
            },
            orderBy: { nextMaintenanceDate: 'asc' }
        });

        const overdueItems = parts.flatMap(part => {
            const due = hoursDue(part);
            const dateOverdue = !!part.nextMaintenanceDate && part.nextMaintenanceDate.getTime() < now.getTime();
            if (!dateOverdue && !due.hoursOverdue) return [];
            return [{
                id: part.id,
                name: part.name,
                facility: part.system.facility.name,
                system: part.system.name,
                dueDate: part.nextMaintenanceDate,
                daysOverdue: dateOverdue
                    ? Math.abs(Math.ceil((now.getTime() - part.nextMaintenanceDate!.getTime()) / (1000 * 60 * 60 * 24)))
                    : null,
                criticality: part.criticality,
                // Running hours info
                runningHoursEnabled: part.runningHoursEnabled || false,
                currentRunningHours: part.currentRunningHours || 0,
                nextMaintenanceHours: part.nextMaintenanceHours ?? null,
                hoursOverdue: due.hoursRemaining === null ? null : Math.round(-due.hoursRemaining),
                dueByHours: due.hoursOverdue,
            }];
        });

        res.json({ success: true, data: overdueItems });
    } catch (error) {
        if (sendDashboardScopeError(res, error)) return;
        logger.error('Error fetching overdue maintenance', { error });
        res.status(500).json({
            error: { code: 'DASHBOARD_OVERDUE_FAILED', message: 'Failed to fetch overdue maintenance' },
        });
    }
});

// Overdue work orders (optional facility filter) — most overdue first
router.get('/overdue-work-orders', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const facilityId = parseOptionalFacilitySelector(req.query.facilityId);
        const limit = parsePositiveInteger(req.query.limit, 5, 50);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId, accessibleFacilityIds);
        }
        const now = new Date();

        const workOrders = await db.workOrder.findMany({
            where: buildOverdueWorkOrderWhere(accessibleFacilityIds, facilityId, now),
            select: {
                id: true,
                workOrderNumber: true,
                title: true,
                priority: true,
                dueDate: true,
                facility: { select: { name: true } },
            },
            orderBy: { dueDate: 'asc' },
            take: Number(limit),
        });

        res.json({
            success: true,
            data: workOrders.map(wo => ({
                id: wo.id,
                workOrderNumber: wo.workOrderNumber,
                title: wo.title,
                priority: wo.priority,
                dueDate: wo.dueDate,
                facility: wo.facility?.name ?? '',
                daysOverdue: wo.dueDate
                    ? Math.max(1, Math.ceil((now.getTime() - wo.dueDate.getTime()) / (1000 * 60 * 60 * 24)))
                    : null,
            })),
        });
    } catch (error) {
        if (sendDashboardScopeError(res, error)) return;
        logger.error('Error fetching overdue work orders', { error });
        res.status(500).json({
            error: { code: 'DASHBOARD_OVERDUE_WORK_ORDERS_FAILED', message: 'Failed to fetch overdue work orders' },
        });
    }
});

// Recent activities (optional facility filter)
router.get('/activity', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;
        const limit = parsePositiveInteger(req.query.limit, 10, 100);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId as string, accessibleFacilityIds);
        }

        const recordWhere: any = {
            part: buildActivePartScope(
                accessibleFacilityIds,
                facilityId as string | undefined
            ),
        };

        const recentRecords = await db.maintenanceRecord.findMany({
            where: recordWhere,
            include: {
                part: {
                    include: {
                        system: {
                            include: {
                                facility: { select: { name: true } }
                            }
                        }
                    }
                },
                performedBy: { select: { name: true } }
            },
            orderBy: { createdAt: 'desc' },
            take: Number(limit)
        });

        // REQUESTER never sees who performed the work (personnel data).
        const hidePerformer = user.role === UserRole.REQUESTER;
        const activities = recentRecords.map(record => ({
            id: record.id,
            type: 'maintenance',
            // `description` stays for older clients; the web UI composes a localized
            // sentence from `partName` / `performedByName` instead.
            description: hidePerformer
                ? `${record.part.name} maintenance`
                : `${record.performedBy?.name ?? record.performedByNameSnapshot ?? 'Unknown'} - ${record.part.name} maintenance`,
            partName: record.part.name,
            performedByName: hidePerformer ? null : (record.performedBy?.name ?? record.performedByNameSnapshot ?? null),
            facility: record.part.system.facility.name,
            status: record.status,
            date: record.createdAt
        }));

        res.json({ success: true, data: activities });
    } catch (error) {
        if (sendDashboardScopeError(res, error)) return;
        logger.error('Error fetching activity', { error });
        res.status(500).json({
            error: { code: 'DASHBOARD_ACTIVITY_FAILED', message: 'Failed to fetch activity' },
        });
    }
});

// Recent actions — maintenance records + work orders (optional facility filter)
router.get('/recent-actions', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const isAdmin = isAdminRole(user.role);
        const facilityId = req.query.facilityId as string | undefined;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        const scopeFingerprint = facilityScopeFingerprint(accessibleFacilityIds);
        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId, accessibleFacilityIds);
        }

        const ck = cacheKey(
            user.companyId,
            'dashboard',
            'recent-actions',
            isAdmin ? 'admin' : user.id,
            scopeFingerprint,
            facilityId || 'all'
        );
        const cached = cache.get<any>(ck);
        if (cached) {
            res.json({ success: true, data: cached });
            return;
        }

        // Build facility filter for personnel (only see assigned facilities)
        const maintenanceWhere: any = {
            part: buildActivePartScope(accessibleFacilityIds, facilityId),
        };
        const workOrderWhere: any = { deletedAt: null };

        if (accessibleFacilityIds !== null) {
            workOrderWhere.facilityId = { in: accessibleFacilityIds };
        }

        // Facility-level filtering
        if (facilityId) {
            workOrderWhere.facilityId = facilityId;
        }

        // Fetch recent maintenance records and work orders in parallel
        const [recentMaintenance, recentWorkOrders] = await Promise.all([
            db.maintenanceRecord.findMany({
                where: maintenanceWhere,
                include: {
                    part: {
                        select: { name: true, system: { select: { facility: { select: { name: true } } } } }
                    },
                    performedBy: { select: { name: true } }},
                orderBy: { createdAt: 'desc' },
                take: 10}),
            db.workOrder.findMany({
                where: workOrderWhere,
                include: {
                    createdBy: { select: { name: true } },
                    facility: { select: { name: true } }},
                orderBy: { createdAt: 'desc' },
                take: 10}),
        ]);

        // REQUESTER never sees who performed the work; non-admin cache keys are per user.
        const hidePerformer = user.role === UserRole.REQUESTER;
        // Merge and sort by date
        const actions = [
            ...recentMaintenance.map(m => ({
                id: m.id,
                type: 'maintenance' as const,
                title: m.workDescription.length > 60
                    ? m.workDescription.substring(0, 60) + '…'
                    : m.workDescription,
                subtitle: m.part.name,
                facilityName: m.part.system.facility.name,
                performedBy: hidePerformer ? null : (m.performedBy?.name ?? m.performedByNameSnapshot ?? 'Unknown'),
                performedAt: m.createdAt,
                status: m.status})),
            ...recentWorkOrders.map(wo => ({
                id: wo.id,
                type: 'workOrder' as const,
                title: wo.title,
                subtitle: wo.type,
                facilityName: wo.facility?.name || '',
                performedBy: hidePerformer ? null : (wo.createdBy?.name ?? wo.createdByNameSnapshot ?? 'Unknown'),
                performedAt: wo.createdAt,
                status: wo.status})),
        ]
            .sort((a, b) => new Date(b.performedAt).getTime() - new Date(a.performedAt).getTime())
            .slice(0, 10);

        cache.set(ck, actions, 30);

        res.json({ success: true, data: actions });
    } catch (error) {
        if (sendDashboardScopeError(res, error)) return;
        logger.error('Error fetching recent actions', { error });
        res.status(500).json({
            error: { code: 'DASHBOARD_RECENT_ACTIONS_FAILED', message: 'Failed to fetch recent actions' },
        });
    }
});

export default router;
