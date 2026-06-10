import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

/**
 * Global search (v7.4 A12) — unified record search for the command palette.
 * GET /api/v1/search?q=pump
 *
 * Tenant isolation: every query runs through the tenant-scoped Prisma client.
 * Facility isolation: TECHNICIAN results are limited to assigned facilities /
 * assigned work, mirroring the workOrders & dashboard route filters.
 * Personnel results are only returned to MANAGER and above.
 */
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const q = String(req.query.q ?? '').trim();

        if (q.length < 2) {
            res.json({ success: true, data: { workOrders: [], facilities: [], parts: [], personnel: [] } });
            return;
        }
        // Defensive cap — ILIKE on pathological input
        const query = q.slice(0, 100);
        const db = getTenantPrisma(user.companyId);
        const isTechnician = user.role === UserRole.TECHNICIAN;
        const canSeePersonnel = ([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER] as UserRole[]).includes(user.role);

        const contains = { contains: query, mode: 'insensitive' as const };

        const workOrderWhere: any = {
            deletedAt: null,
            OR: [{ title: contains }, { description: contains }],
        };
        if (isTechnician) {
            workOrderWhere.AND = [{
                OR: [
                    { assignedToId: user.id },
                    { facility: { assignments: { some: { userId: user.id } } } },
                ],
            }];
        }

        const facilityWhere: any = { deletedAt: null, name: contains };
        if (isTechnician) {
            facilityWhere.assignments = { some: { userId: user.id } };
        }

        const partWhere: any = { deletedAt: null, name: contains };
        if (isTechnician) {
            partWhere.assignments = { some: { userId: user.id } };
        }

        const [workOrders, facilities, parts, personnel] = await Promise.all([
            db.workOrder.findMany({
                where: workOrderWhere,
                select: { id: true, title: true, status: true, facility: { select: { name: true } } },
                orderBy: { updatedAt: 'desc' },
                take: 5,
            }),
            db.facility.findMany({
                where: facilityWhere,
                select: { id: true, name: true, sector: true },
                take: 5,
            }),
            db.part.findMany({
                where: partWhere,
                select: { id: true, name: true, system: { select: { name: true, facility: { select: { id: true, name: true } } } } },
                take: 5,
            }),
            canSeePersonnel
                ? db.user.findMany({
                    where: { deletedAt: null, OR: [{ name: contains }, { email: contains }] },
                    select: { id: true, name: true, email: true, role: true },
                    take: 5,
                })
                : Promise.resolve([]),
        ]);

        res.json({
            success: true,
            data: {
                workOrders: workOrders.map(wo => ({ id: wo.id, title: wo.title, status: wo.status, facility: wo.facility?.name ?? null })),
                facilities: facilities.map(f => ({ id: f.id, name: f.name, sector: f.sector })),
                parts: parts.map(p => ({ id: p.id, name: p.name, system: p.system?.name ?? null, facility: p.system?.facility?.name ?? null, facilityId: p.system?.facility?.id ?? null })),
                personnel: personnel.map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role })),
            },
        });
    } catch (error) {
        logger.error('Global search failed', { error: String(error) });
        res.status(500).json({ error: { code: 'SEARCH_FAILED', message: 'Search failed' } });
    }
});

export default router;
