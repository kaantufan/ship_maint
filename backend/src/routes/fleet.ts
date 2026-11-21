import { Router, Request, Response, NextFunction } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import logger from '../config/logger';
import cache, { cacheKey } from '../config/cache';

const router = Router();
const FLEET_CACHE_VERSION = 'v1';

/**
 * Health score algorithm:
 * score = 100 - penalties (min 0, max 100)
 * Penalties:
 *   +5 per overdue maintenance (part.nextMaintenanceDate < now)
 *   +10 per expired certificate
 *   +3 per upcoming maintenance (within 7 days)
 *   +2 per expiring certificate (within 30 days)
 *   +8 per overdue survey
 */

function getRequiredFacilityId(req: Request, res: Response): string | null {
    if (!req.facility?.id) {
        res.status(400).json({
            error: {
                code: 'FACILITY_CONTEXT_REQUIRED',
                message: 'Facility context is required for fleet endpoints. Provide an X-Facility-ID header.',
            },
        });
        return null;
    }

    return req.facility.id;
}

export function requireFleetFacility(
    req: Request,
    res: Response,
    next: NextFunction,
): void {
    if (!getRequiredFacilityId(req, res)) return;
    next();
}

function getFleetCacheKey(companyId: string, facilityId: string, endpoint: string): string {
    return cacheKey(companyId, 'fleet', FLEET_CACHE_VERSION, endpoint, facilityId);
}

function calculateHealthScore(data: {
    overdueMaintenanceCount: number;
    expiredCertCount: number;
    upcomingMaintenanceCount: number;
    expiringCertCount: number;
    overdueSurveyCount: number;
}): number {
    const penalties =
        data.overdueMaintenanceCount * 5 +
        data.expiredCertCount * 10 +
        data.upcomingMaintenanceCount * 3 +
        data.expiringCertCount * 2 +
        data.overdueSurveyCount * 8;
    return Math.max(0, Math.min(100, 100 - penalties));
}

function getHealthColor(score: number): 'good' | 'warning' | 'critical' {
    if (score > 80) return 'good';
    if (score >= 50) return 'warning';
    return 'critical';
}

// Fleet overview — aggregate totals for the selected facility
router.get('/overview', authenticate, async (req: Request, res: Response) => {
    try {
        const facilityId = getRequiredFacilityId(req, res);
        if (!facilityId) return;

        const user = req.user!;
        const ck = getFleetCacheKey(user.companyId, facilityId, 'overview');
        const cached = cache.get<any>(ck);
        if (cached !== undefined) { res.json({ success: true, data: cached }); return; }

        const db = getTenantPrisma(user.companyId) as any;
        const now = new Date();
        const partFacilityFilter = { system: { facilityId, deletedAt: null } };

        const [
            totalFacilities,
            totalSystems,
            totalParts,
            overdueMaintenance,
            upcomingMaintenance,
            expiredCerts,
            expiringCerts,
            overdueSurveys,
            openWorkOrders,
        ] = await Promise.all([
            db.facility.count({ where: { id: facilityId, deletedAt: null } }),
            db.system.count({ where: { facilityId, deletedAt: null } }),
            db.part.count({ where: { deletedAt: null, ...partFacilityFilter } }),
            db.part.count({ where: { deletedAt: null, nextMaintenanceDate: { lt: now }, ...partFacilityFilter } }),
            db.part.count({
                where: {
                    deletedAt: null,
                    nextMaintenanceDate: {
                        gte: now,
                        lte: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)},
                    ...partFacilityFilter}}),
            db.certificate.count({ where: { facilityId, expiryDate: { lt: now }, status: { not: 'RENEWED' } } }),
            db.certificate.count({
                where: {
                    facilityId,
                    expiryDate: {
                        gte: now,
                        lte: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)},
                    status: { not: 'RENEWED' }}}),
            db.survey.count({
                where: {
                    facilityId,
                    dueDate: { lt: now },
                    status: { notIn: ['COMPLETED', 'POSTPONED'] }}}),
            db.workOrder.count({ where: { facilityId, status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
        ]);

        const overallHealth = calculateHealthScore({
            overdueMaintenanceCount: overdueMaintenance,
            expiredCertCount: expiredCerts,
            upcomingMaintenanceCount: upcomingMaintenance,
            expiringCertCount: expiringCerts,
            overdueSurveyCount: overdueSurveys});

        const data = {
            totalFacilities,
            totalSystems,
            totalParts,
            overdueMaintenance,
            upcomingMaintenance,
            expiredCerts,
            expiringCerts,
            overdueSurveys,
            openWorkOrders,
            overallHealth,
            healthStatus: getHealthColor(overallHealth)};

        cache.set(ck, data, 60);
        res.json({ success: true, data });
    } catch (error) {
        logger.error('Fleet overview error:', error);
        res.status(500).json({
            error: { code: 'FLEET_OVERVIEW_ERROR', message: 'Could not load fleet overview' },
        });
    }
});

// Health scores per facility
router.get('/health-scores', authenticate, async (req: Request, res: Response) => {
    try {
        const facilityId = getRequiredFacilityId(req, res);
        if (!facilityId) return;

        const user = req.user!;
        const ck = getFleetCacheKey(user.companyId, facilityId, 'health-scores');
        const cached = cache.get<any>(ck);
        if (cached !== undefined) { res.json({ success: true, data: cached }); return; }

        const db = getTenantPrisma(user.companyId) as any;
        const now = new Date();
        const sevenDaysLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        const thirtyDaysLater = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        const facilities = await db.facility.findMany({
            where: { id: facilityId, deletedAt: null },
            include: {
                facilityType: true,
                systems: {
                    where: { facilityId, deletedAt: null },
                    select: { id: true }}},
            orderBy: { name: 'asc' }});

        const scores = await Promise.all(
            facilities.map(async (facility: any) => {
                const [
                    overdueMaintenanceCount,
                    upcomingMaintenanceCount,
                    expiredCertCount,
                    expiringCertCount,
                    overdueSurveyCount,
                    totalParts,
                    openWorkOrders,
                ] = await Promise.all([
                    db.part.count({
                        where: {
                            deletedAt: null,
                            system: { facilityId, deletedAt: null },
                            nextMaintenanceDate: { lt: now }}}),
                    db.part.count({
                        where: {
                            deletedAt: null,
                            system: { facilityId, deletedAt: null },
                            nextMaintenanceDate: { gte: now, lte: sevenDaysLater }}}),
                    db.certificate.count({
                        where: {
                            facilityId,
                            expiryDate: { lt: now },
                            status: { not: 'RENEWED' }}}),
                    db.certificate.count({
                        where: {
                            facilityId,
                            expiryDate: { gte: now, lte: thirtyDaysLater },
                            status: { not: 'RENEWED' }}}),
                    db.survey.count({
                        where: {
                            facilityId,
                            dueDate: { lt: now },
                            status: { notIn: ['COMPLETED', 'POSTPONED'] }}}),
                    db.part.count({
                        where: {
                            deletedAt: null,
                            system: { facilityId, deletedAt: null }}}),
                    db.workOrder.count({
                        where: {
                            facilityId,
                            status: { in: ['OPEN', 'IN_PROGRESS'] }}}),
                ]);

                const healthScore = calculateHealthScore({
                    overdueMaintenanceCount,
                    expiredCertCount,
                    upcomingMaintenanceCount,
                    expiringCertCount,
                    overdueSurveyCount});

                return {
                    facilityId: facility.id,
                    name: facility.name,
                    identifier: facility.identifier,
                    facilityType: facility.facilityType?.name || null,
                    isActive: facility.isActive,
                    healthScore,
                    healthStatus: getHealthColor(healthScore),
                    systemCount: facility.systems.length,
                    totalParts,
                    overdueMaintenanceCount,
                    upcomingMaintenanceCount,
                    expiredCertCount,
                    expiringCertCount,
                    overdueSurveyCount,
                    openWorkOrders};
            }),
        );

        // Sort: worst health first
        scores.sort((a: any, b: any) => a.healthScore - b.healthScore);

        cache.set(ck, scores, 60);
        res.json({ success: true, data: scores });
    } catch (error) {
        logger.error('Fleet health scores error:', error);
        res.status(500).json({
            error: { code: 'FLEET_HEALTH_SCORES_ERROR', message: 'Could not load health scores' },
        });
    }
});

// Fleet alerts — top priority alerts for the selected facility
router.get('/alerts', authenticate, async (req: Request, res: Response) => {
    try {
        const facilityId = getRequiredFacilityId(req, res);
        if (!facilityId) return;

        const user = req.user!;
        const limit = Math.min(Number(req.query.limit) || 20, 50);

        const db = getTenantPrisma(user.companyId) as any;
        const now = new Date();
        const sevenDays = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        const thirtyDays = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        // Collect alerts from different sources in parallel
        const [overdueParts, expiringCerts, overdueSurveys] = await Promise.all([
            db.part.findMany({
                where: {
                    deletedAt: null,
                    nextMaintenanceDate: { lt: now },
                    system: { facilityId, deletedAt: null },
                },
                select: {
                    id: true,
                    name: true,
                    nextMaintenanceDate: true,
                    criticality: true,
                    system: {
                        select: {
                            name: true,
                            facility: { select: { id: true, name: true } }}}},
                orderBy: { nextMaintenanceDate: 'asc' },
                take: limit}),
            db.certificate.findMany({
                where: {
                    facilityId,
                    expiryDate: { lte: thirtyDays },
                    status: { not: 'RENEWED' }},
                select: {
                    id: true,
                    name: true,
                    expiryDate: true,
                    category: true,
                    facility: { select: { id: true, name: true } }},
                orderBy: { expiryDate: 'asc' },
                take: limit}),
            db.survey.findMany({
                where: {
                    facilityId,
                    dueDate: { lte: sevenDays },
                    status: { notIn: ['COMPLETED', 'POSTPONED'] }},
                select: {
                    id: true,
                    surveyType: true,
                    dueDate: true,
                    classSociety: true,
                    facility: { select: { id: true, name: true } }},
                orderBy: { dueDate: 'asc' },
                take: limit}),
        ]);

        // Merge and prioritize
        const alerts: any[] = [];

        overdueParts.forEach((p: any) => {
            const daysOverdue = Math.ceil((now.getTime() - new Date(p.nextMaintenanceDate).getTime()) / (1000 * 60 * 60 * 24));
            alerts.push({
                type: 'overdue_maintenance',
                severity: p.criticality === 'CRITICAL' ? 'critical' : daysOverdue > 14 ? 'high' : 'medium',
                title: `Overdue maintenance: ${p.name}`,
                subtitle: `${p.system?.facility?.name} · ${p.system?.name}`,
                facilityId: p.system?.facility?.id,
                facilityName: p.system?.facility?.name,
                entityId: p.id,
                date: p.nextMaintenanceDate,
                daysOverdue});
        });

        expiringCerts.forEach((c: any) => {
            const daysLeft = Math.ceil((new Date(c.expiryDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            alerts.push({
                type: daysLeft <= 0 ? 'expired_certificate' : 'expiring_certificate',
                severity: daysLeft <= 0 ? 'critical' : daysLeft <= 7 ? 'high' : 'medium',
                title: daysLeft <= 0 ? `Expired: ${c.name}` : `Expiring: ${c.name}`,
                subtitle: c.facility?.name,
                facilityId: c.facility?.id,
                facilityName: c.facility?.name,
                entityId: c.id,
                date: c.expiryDate,
                daysLeft});
        });

        overdueSurveys.forEach((s: any) => {
            const daysLeft = Math.ceil((new Date(s.dueDate).getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
            alerts.push({
                type: daysLeft <= 0 ? 'overdue_survey' : 'upcoming_survey',
                severity: daysLeft <= 0 ? 'critical' : 'high',
                title: daysLeft <= 0 ? `Overdue survey: ${s.surveyType}` : `Upcoming survey: ${s.surveyType}`,
                subtitle: `${s.facility?.name} · ${s.classSociety}`,
                facilityId: s.facility?.id,
                facilityName: s.facility?.name,
                entityId: s.id,
                date: s.dueDate,
                daysLeft});
        });

        // Sort by severity, then by date
        const severityOrder: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
        alerts.sort((a, b) => {
            const sevDiff = (severityOrder[a.severity] ?? 3) - (severityOrder[b.severity] ?? 3);
            if (sevDiff !== 0) return sevDiff;
            return new Date(a.date).getTime() - new Date(b.date).getTime();
        });

        res.json({ success: true, data: alerts.slice(0, limit) });
    } catch (error) {
        logger.error('Fleet alerts error:', error);
        res.status(500).json({
            error: { code: 'FLEET_ALERTS_ERROR', message: 'Could not load fleet alerts' },
        });
    }
});

// Fleet comparison — selected-facility health data in the legacy comparison shape
router.get('/comparison', authenticate, async (req: Request, res: Response) => {
    try {
        const facilityId = getRequiredFacilityId(req, res);
        if (!facilityId) return;

        const user = req.user!;
        const ck = getFleetCacheKey(user.companyId, facilityId, 'comparison');
        const cached = cache.get<any>(ck);
        if (cached !== undefined) { res.json({ success: true, data: cached }); return; }

        const db = getTenantPrisma(user.companyId) as any;
        const now = new Date();

        const facilities = await db.facility.findMany({
            where: { id: facilityId, deletedAt: null },
            select: {
                id: true,
                name: true,
                _count: {
                    select: {
                        systems: { where: { facilityId } },
                        certificates: { where: { facilityId } },
                        surveys: { where: { facilityId } },
                        workOrders: { where: { facilityId } }}}},
            orderBy: { name: 'asc' }});

        const comparison = await Promise.all(
            facilities.map(async (f: any) => {
                const systemIds = await db.system
                    .findMany({
                        where: { facilityId, deletedAt: null },
                        select: { id: true }})
                    .then((systems: any[]) => systems.map((s) => s.id));

                const [totalParts, overdueParts, completedRecords] = await Promise.all([
                    systemIds.length > 0
                        ? db.part.count({
                              where: {
                                  systemId: { in: systemIds },
                                  deletedAt: null,
                                  system: { facilityId }}})
                        : 0,
                    systemIds.length > 0
                        ? db.part.count({
                              where: {
                                  systemId: { in: systemIds },
                                  deletedAt: null,
                                  system: { facilityId },
                                  nextMaintenanceDate: { lt: now }}})
                        : 0,
                    systemIds.length > 0
                        ? db.maintenanceRecord.count({
                              where: {
                                  part: {
                                      systemId: { in: systemIds },
                                      system: { facilityId }},
                                  status: 'APPROVED'}})
                        : 0,
                ]);

                return {
                    facilityId: f.id,
                    name: f.name,
                    systems: f._count.systems,
                    totalParts,
                    overdueParts,
                    completedRecords,
                    certificates: f._count.certificates,
                    surveys: f._count.surveys,
                    workOrders: f._count.workOrders};
            }),
        );

        cache.set(ck, comparison, 60);
        res.json({ success: true, data: comparison });
    } catch (error) {
        logger.error('Fleet comparison error:', error);
        res.status(500).json({
            error: { code: 'FLEET_COMPARISON_ERROR', message: 'Could not load fleet comparison data' },
        });
    }
});

export default router;
