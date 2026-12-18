import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { isAdminRole } from '../config/rbac';
import {authenticate, requireRole, validateFacilityTypeCreate, validateFacilityTypeUpdate} from '../middleware';

const router = Router();

// List facility types (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const types = await db.facilityType.findMany({
            where: {},
            // The counts span every facility of the tenant, so only tenant admins get them.
            ...(isAdminRole(req.user!.role) ? { include: { _count: { select: { facilities: true } } } } : {}),
            orderBy: { name: 'asc' }
        });
        res.json({ success: true, data: types });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch facility types' });
    }
});

// Create facility type (admin only)
router.post('/', authenticate, requireRole('ADMIN'), validateFacilityTypeCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { name, description } = req.body;
            const type = await db.facilityType.create({
                data: { name, description, companyId: req.user!.companyId }
            });
            res.status(201).json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'NAME_ALREADY_EXISTS', message: 'Facility type name already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create facility type' });
        }
    }
);

// Update facility type (admin only)
router.put('/:id', authenticate, requireRole('ADMIN'), validateFacilityTypeUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.facilityType.findFirst({
                where: { id: req.params.id }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility type not found' });
                return;
            }
            const { name, description } = req.body;
            const type = await db.facilityType.update({
                where: { id: req.params.id },
                data: { name, description }
            });
            res.json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'NAME_ALREADY_EXISTS', message: 'Facility type name already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update facility type' });
        }
    }
);

// Delete facility type (admin only)
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.facilityType.findFirst({
                where: { id: req.params.id },
                include: { _count: { select: { facilities: true } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility type not found' });
                return;
            }
            if (existing._count.facilities > 0) {
                res.status(400).json({ success: false, error: { code: 'FACILITY_TYPE_IN_USE', message: 'Cannot delete: facility type is in use' } });
                return;
            }
            await db.facilityType.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Facility type deleted' });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to delete facility type' });
        }
    }
);

export default router;
