import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';
import { getAccessibleFacilityIds } from '../services/facilityScopeService';
import {
    buildPersonnelVisibilityWhere,
    isEmptyPersonnelVisibilityWhere,
} from '../services/personnelAuthorizationService';

const router = Router();

/**
 * Global search (v7.4 A12) — unified record search for the command palette.
 * GET /api/v1/search?q=pump
 *
 * Tenant isolation: every query runs through the tenant-scoped Prisma client.
 * Facility isolation: every non-admin result is limited to assigned facilities;
 * personnel additionally need a live facility assignment (being the assignee is not enough),
 * except for work orders with no facility, which are governed by assignment alone.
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
        const isPersonnel = user.role === UserRole.TECHNICIAN || user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER;
        const isTenantAdmin = user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        const contains = { contains: query, mode: 'insensitive' as const };

        const workOrderWhere: any = {
            deletedAt: null,
            OR: [{ title: contains }, { description: contains }],
        };
        if (accessibleFacilityIds !== null && isPersonnel) {
            // Assignee alone never grants visibility (RBAC-03): the (live) facility assignment is
            // required, same predicate as the work-order list and detail routes. A work order with
            // no facility is governed by assignment alone (REV-S-05).
            workOrderWhere.AND = [{
                OR: [
                    { facilityId: { in: accessibleFacilityIds } },
                    { facilityId: null, assignedToId: user.id },
                ],
            }];
        } else if (accessibleFacilityIds !== null) {
            workOrderWhere.facilityId = { in: accessibleFacilityIds };
        }

        const facilityWhere: any = { deletedAt: null, name: contains };
        if (accessibleFacilityIds !== null) {
            facilityWhere.id = { in: accessibleFacilityIds };
        }

        const partWhere: any = {
            deletedAt: null,
            name: contains,
            system: {
                deletedAt: null,
                ...(accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
                facility: { deletedAt: null, isActive: true },
            },
        };

        const personnelVisibility = await buildPersonnelVisibilityWhere(db, {
            id: user.id,
            companyId: user.companyId,
            name: user.name,
            role: user.role,
            rank: user.rank,
            facilityIds: accessibleFacilityIds ?? undefined,
        });
        const personnelSearchFields = isTenantAdmin
            ? [{ name: contains }, { email: contains }]
            : [{ name: contains }];
        const personnelWhere = personnelVisibility
            && !isEmptyPersonnelVisibilityWhere(personnelVisibility) ? {
            AND: [
                personnelVisibility,
                { deletedAt: null },
                { OR: personnelSearchFields },
            ],
        } : null;

        const [workOrders, facilities, parts, personnel] = await Promise.all([
            db.workOrder.findMany({
                where: workOrderWhere,
                select: { id: true, title: true, status: true, facilityId: true, facility: { select: { name: true } } },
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
            personnelWhere
                ? db.user.findMany({
                    where: personnelWhere,
                    select: {
                        id: true,
                        name: true,
                        email: true,
                        role: true,
                        rank: { select: { id: true, name: true } },
                    },
                    take: 5,
                })
                : Promise.resolve([]),
        ]);

        res.json({
            success: true,
            data: {
                workOrders: workOrders.map(wo => ({ id: wo.id, title: wo.title, status: wo.status, facility: wo.facility?.name ?? null, facilityId: wo.facilityId })),
                facilities: facilities.map(f => ({ id: f.id, name: f.name, sector: f.sector })),
                parts: parts.map(p => ({ id: p.id, name: p.name, system: p.system?.name ?? null, facility: p.system?.facility?.name ?? null, facilityId: p.system?.facility?.id ?? null })),
                personnel: personnel.map(u => isTenantAdmin
                    ? { id: u.id, name: u.name, email: u.email, role: u.role }
                    : {
                        id: u.id,
                        name: u.name,
                        operationalRank: u.rank ? { id: u.rank.id, name: u.rank.name } : null,
                    }),
            },
        });
    } catch (error) {
        logger.error('Global search failed', { error: String(error) });
        res.status(500).json({ error: { code: 'SEARCH_FAILED', message: 'Search failed' } });
    }
});

export default router;
