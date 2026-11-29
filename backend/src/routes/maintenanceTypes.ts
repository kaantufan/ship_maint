import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { isAdminRole } from '../config/rbac';
import {authenticate, requireRole, validateMaintenanceTypeCreate, validateMaintenanceTypeUpdate} from '../middleware';

const router = Router();

// List maintenance types (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const types = await db.maintenanceType.findMany({
            where: {},
            // The counts span every facility of the tenant, so only tenant admins get them.
            ...(isAdminRole(req.user!.role) ? { include: { _count: { select: { maintenanceRecords: true } } } } : {}),
            orderBy: { name: 'asc' }
        });
        res.json({ success: true, data: types });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance types' });
    }
});

// Create maintenance type (admin only)
router.post('/', authenticate, requireRole('ADMIN'), validateMaintenanceTypeCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { name, description, color } = req.body;
            const type = await db.maintenanceType.create({
                data: { name, description, color, companyId: req.user!.companyId }
            });
            res.status(201).json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'NAME_ALREADY_EXISTS', message: 'Maintenance type name already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create maintenance type' });
        }
    }
);

// Update maintenance type (admin only)
router.put('/:id', authenticate, requireRole('ADMIN'), validateMaintenanceTypeUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.maintenanceType.findFirst({
                where: { id: req.params.id }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Maintenance type not found' });
                return;
            }
            const { name, description, color } = req.body;
            const type = await db.maintenanceType.update({
                where: { id: req.params.id },
                data: { name, description, color }
            });
            res.json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: { code: 'NAME_ALREADY_EXISTS', message: 'Maintenance type name already exists' } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update maintenance type' });
        }
    }
);

// Delete maintenance type (admin only)
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.maintenanceType.findFirst({
                where: { id: req.params.id },
                include: { _count: { select: { maintenanceRecords: true } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Maintenance type not found' });
                return;
            }
            if (existing._count.maintenanceRecords > 0) {
                res.status(400).json({ success: false, error: { code: 'MAINTENANCE_TYPE_IN_USE', message: 'Cannot delete: maintenance type is in use' } });
                return;
            }
            await db.maintenanceType.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Maintenance type deleted' });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to delete maintenance type' });
        }
    }
);

export default router;
