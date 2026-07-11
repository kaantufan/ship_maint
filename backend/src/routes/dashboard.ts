import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, checkFacilityAccess } from '../middleware';
import { UserRole, Sector } from '@prisma/client';
import logger from '../config/logger';
import cache, { cacheKey } from '../config/cache';

const router = Router();

const isAdminRole = (role: UserRole): boolean =>
    role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;

const assignedFacilityFilter = (userId: string) => ({
    assignments: { some: { userId } }
});

// Dashboard summary stats (company-scoped via extension, optional facility filter)
router.get('/stats', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const isPersonnel = user.role === UserRole.TECHNICIAN;
        const isAdmin = isAdminRole(user.role);
        const facilityId = req.query.facilityId as string | undefined;

        // Cache key includes role and facilityId
        const ck = cacheKey(user.companyId, 'dashboard', 'stats', isAdmin ? 'admin' : user.id, facilityId || 'all');
        const cached = cache.get<any>(ck);
        if (cached) {
            res.json({ success: true, data: cached });
            return;
        }

        const db = getTenantPrisma(user.companyId);
        const now = new Date();

        const facilityWhere: any = { deletedAt: null };
        const partWhere: any = { deletedAt: null };
        const recordWhere: any = {};

        if (!isAdmin) {
            facilityWhere.assignments = { some: { userId: user.id } };
            partWhere.system = { facility: assignedFacilityFilter(user.id) };
            recordWhere.part = { system: { facility: assignedFacilityFilter(user.id) } };
        }

        if (isPersonnel) {
            partWhere.assignments = { some: { userId: user.id } };
            recordWhere.part = {
                ...recordWhere.part,
                assignments: { some: { userId: user.id } }
            };
        }

        // Facility-level filtering
        if (facilityId) {
            facilityWhere.id = facilityId;
            partWhere.system = { ...partWhere.system, facilityId };
            if (recordWhere.part) {
                recordWhere.part.system = { ...recordWhere.part.system, facilityId };
            } else {
                recordWhere.part = { system: { facilityId } };
            }
        }

        // V7.1 — Sektör tespiti (KPI varyantları için)
        let sector: Sector = Sector.DEFAULT;
        if (facilityId) {
            const f = await db.facility.findUnique({ where: { id: facilityId }, select: { sector: true } });
            if (f?.sector) sector = f.sector;
        }

        // 30 gün içinde dolan sertifika penceresi
        const certExpiryWindow = new Date();
        certExpiryWindow.setDate(certExpiryWindow.getDate() + 30);

        const [facilityCount, partCount, pendingCount, overdueCount, upcomingCount, lowStockCount, openWorkOrderCount, expiringCertsCount, personnelCount, slaCount] = await Promise.all([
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
            // Inventory has no facility relation. Exposing its company-wide total to
            // a facility-scoped user would leak data, so only admins receive it.
            isAdmin ? db.$queryRaw<[{ count: bigint }]>`
                SELECT COUNT(*) as count FROM inventory_items
                WHERE "currentStock" <= "minimumStock"
                AND "deletedAt" IS NULL
                AND "companyId" = ${user.companyId}
            `.then((result: any) => Number(result[0]?.count || 0)) : Promise.resolve(0),
            // Open work orders count
            db.workOrder.count({
                where: {
                    status: { in: ['OPEN', 'IN_PROGRESS'] },
                    deletedAt: null,
                    ...(facilityId
                        ? { facilityId }
                        : (!isAdmin ? { facility: assignedFacilityFilter(user.id) } : {}))
                }
            }),
            // V7.1 — Sertifika expiry (sektörel KPI: MARITIME/AVIATION/ENERGY/WATER)
            db.certificate.count({
                where: {
                    expiryDate: { gte: now, lte: certExpiryWindow },
                    ...(facilityId
                        ? { facilityId }
                        : (!isAdmin ? { facility: assignedFacilityFilter(user.id) } : {}))
                }
            }).catch((err: any) => { logger.warn('certificate count failed', { err: String(err) }); return 0; }),
            // v7.4 A10 — SetupChecklist real counts (company-wide; tenant extension scopes companyId).
            // Promise.resolve wrapper: tolerates partial prisma mocks in tests.
            isAdmin ? Promise.resolve()
                .then(() => db.user.count({ where: { deletedAt: null } }))
                .then((n: any) => Number(n) || 0)
                .catch((err: any) => { logger.warn('user count failed', { err: String(err) }); return 0; }) : Promise.resolve(0),
            isAdmin ? Promise.resolve()
                .then(() => db.sLAConfig.count({ where: { isActive: true } }))
                .then((n: any) => Number(n) || 0)
                .catch((err: any) => { logger.warn('sla count failed', { err: String(err) }); return 0; }) : Promise.resolve(0)
        ]);

        // V7.1 — Basit healthScore: (1 - overdueOrani) * 100
        const healthScore = partCount > 0
            ? Math.max(0, Math.min(100, Math.round((1 - overdueCount / partCount) * 100)))
            : null;

        // V7.1 — Sektör-aware response (Dashboard.tsx getHealthKpi/getCriticalKpi/getActiveWorkKpi resolverleri buna bakar)
        const data = {
            // Bagimsiz alanlar (her sektörde aynı)
            facilities: facilityCount,
            parts: partCount,
            pendingApprovals: pendingCount,
            overdueMaintenance: overdueCount,
            upcomingMaintenance: upcomingCount,
            lowStockItems: lowStockCount,
            openWorkOrders: openWorkOrderCount,
            personnel: personnelCount,
            slas: slaCount,

            // Frontend Dashboard.tsx alias'lari (V7.1)
            activeWorkOrders: openWorkOrderCount,
            criticalAlerts: overdueCount,
            healthScore,

            // Sektör-spesifik KPI alanlari
            sector,
            expiringCerts: expiringCertsCount,
            criticalAlarms: overdueCount,
            // No source query exists for these sector KPIs yet. Null prevents
            // the UI from presenting an unmeasured metric as a real zero.
            slaBreachRisk: null as number | null,
            regulatoryDue: null as number | null,
            seasonalTasks: null as number | null,
            siteRisks: null as number | null,
            pendingRequests: pendingCount,
            overdueServices: overdueCount,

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
        logger.error('Error fetching dashboard stats', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch dashboard stats' });
    }
});

// Upcoming maintenance (for calendar, optional facility filter)
router.get('/upcoming', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { days = 30, facilityId } = req.query;
        const now = new Date();
        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + Number(days));

        const partWhere: any = {
            deletedAt: null,
            nextMaintenanceDate: { gte: now, lte: futureDate }
        };

        if (!isAdminRole(user.role)) {
            partWhere.system = { facility: assignedFacilityFilter(user.id) };
        }

        if (user.role === UserRole.TECHNICIAN) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        if (facilityId) {
            partWhere.system = { ...partWhere.system, facilityId: facilityId as string };
        }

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

        const calendarEvents = parts.map(part => ({
            id: part.id,
            title: `${part.name} Maintenance`,
            date: part.nextMaintenanceDate,
            facility: part.system.facility.name,
            system: part.system.name,
            criticality: part.criticality,
            daysRemaining: part.nextMaintenanceDate
                ? Math.ceil((part.nextMaintenanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
                : null,
            // Running hours info
            runningHoursEnabled: (part as any).runningHoursEnabled || false,
            currentRunningHours: (part as any).currentRunningHours || 0,
            nextMaintenanceHours: (part as any).nextMaintenanceHours || null,
            hoursRemaining: (part as any).runningHoursEnabled && (part as any).nextMaintenanceHours != null
                ? Math.round((part as any).nextMaintenanceHours - (part as any).currentRunningHours)
                : null
        }));

        res.json({ success: true, data: calendarEvents });
    } catch (error) {
        logger.error('Error fetching upcoming maintenance', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch upcoming maintenance' });
    }
});

// Overdue maintenance (optional facility filter)
router.get('/overdue', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;
        const now = new Date();

        const partWhere: any = {
            deletedAt: null,
            nextMaintenanceDate: { lt: now }
        };

        if (!isAdminRole(user.role)) {
            partWhere.system = { facility: assignedFacilityFilter(user.id) };
        }

        if (user.role === UserRole.TECHNICIAN) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        if (facilityId) {
            partWhere.system = { ...partWhere.system, facilityId: facilityId as string };
        }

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

        const overdueItems = parts.map(part => ({
            id: part.id,
            name: part.name,
            facility: part.system.facility.name,
            system: part.system.name,
            dueDate: part.nextMaintenanceDate,
            daysOverdue: part.nextMaintenanceDate
                ? Math.abs(Math.ceil((now.getTime() - part.nextMaintenanceDate.getTime()) / (1000 * 60 * 60 * 24)))
                : null,
            criticality: part.criticality,
            // Running hours info
            runningHoursEnabled: (part as any).runningHoursEnabled || false,
            currentRunningHours: (part as any).currentRunningHours || 0,
            nextMaintenanceHours: (part as any).nextMaintenanceHours || null,
            hoursOverdue: (part as any).runningHoursEnabled && (part as any).nextMaintenanceHours != null
                ? Math.round((part as any).currentRunningHours - (part as any).nextMaintenanceHours)
                : null
        }));

        res.json({ success: true, data: overdueItems });
    } catch (error) {
        logger.error('Error fetching overdue maintenance', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch overdue maintenance' });
    }
});

// Recent activities (optional facility filter)
router.get('/activity', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { limit = 10, facilityId } = req.query;

        const recordWhere: any = {};

        if (!isAdminRole(user.role)) {
            recordWhere.part = {
                system: { facility: assignedFacilityFilter(user.id) }
            };
        }

        if (user.role === UserRole.TECHNICIAN) {
            recordWhere.part = {
                ...recordWhere.part,
                assignments: { some: { userId: user.id } }
            };
        }

        if (facilityId) {
            if (recordWhere.part) {
                recordWhere.part.system = { ...recordWhere.part.system, facilityId: facilityId as string };
            } else {
                recordWhere.part = { system: { facilityId: facilityId as string } };
            }
        }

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

        const activities = recentRecords.map(record => ({
            id: record.id,
            type: 'maintenance',
            description: `${record.performedBy?.name ?? record.performedByNameSnapshot ?? 'Unknown'} - ${record.part.name} maintenance`,
            facility: record.part.system.facility.name,
            status: record.status,
            date: record.createdAt
        }));

        res.json({ success: true, data: activities });
    } catch (error) {
        logger.error('Error fetching activity', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch activity' });
    }
});

// Recent actions — maintenance records + work orders (optional facility filter)
router.get('/recent-actions', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const isPersonnel = user.role === UserRole.TECHNICIAN;
        const isAdmin = isAdminRole(user.role);
        const facilityId = req.query.facilityId as string | undefined;

        const ck = cacheKey(user.companyId, 'dashboard', 'recent-actions', isAdmin ? 'admin' : user.id, facilityId || 'all');
        const cached = cache.get<any>(ck);
        if (cached) {
            res.json({ success: true, data: cached });
            return;
        }

        // Build facility filter for personnel (only see assigned facilities)
        const maintenanceWhere: any = {};
        const workOrderWhere: any = { deletedAt: null };

        if (!isAdmin) {
            maintenanceWhere.part = {
                system: {
                    facility: {
                        assignments: { some: { userId: user.id } }
                    }
                }
            };
            workOrderWhere.facility = {
                assignments: { some: { userId: user.id } }
            };
        }

        if (isPersonnel) {
            maintenanceWhere.part = {
                ...maintenanceWhere.part,
                assignments: { some: { userId: user.id } }
            };
        }

        // Facility-level filtering
        if (facilityId) {
            if (maintenanceWhere.part) {
                maintenanceWhere.part.system = {
                    ...maintenanceWhere.part.system,
                    facilityId
                };
            } else {
                maintenanceWhere.part = { system: { facilityId } };
            }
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
                performedBy: m.performedBy?.name ?? m.performedByNameSnapshot ?? 'Unknown',
                performedAt: m.createdAt,
                status: m.status})),
            ...recentWorkOrders.map(wo => ({
                id: wo.id,
                type: 'workOrder' as const,
                title: wo.title,
                subtitle: wo.type,
                facilityName: wo.facility?.name || '',
                performedBy: wo.createdBy?.name ?? wo.createdByNameSnapshot ?? 'Unknown',
                performedAt: wo.createdAt,
                status: wo.status})),
        ]
            .sort((a, b) => new Date(b.performedAt).getTime() - new Date(a.performedAt).getTime())
            .slice(0, 10);

        cache.set(ck, actions, 30);

        res.json({ success: true, data: actions });
    } catch (error) {
        logger.error('Error fetching recent actions', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch recent actions' });
    }
});

export default router;
