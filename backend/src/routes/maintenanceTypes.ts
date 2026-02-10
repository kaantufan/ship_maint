import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateMaintenanceTypeCreate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List maintenance types (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const types = await prisma.maintenanceType.findMany({
            where: { companyId: req.user!.companyId },
            include: {
                _count: { select: { maintenanceRecords: true } }
            },
            orderBy: { name: 'asc' }
        });
        res.json({ success: true, data: types });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance types' });
    }
});

// Create maintenance type (admin only)
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateMaintenanceTypeCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const { name, description, color } = req.body;
            const type = await prisma.maintenanceType.create({
                data: { name, description, color, companyId: req.user!.companyId }
            });
            res.status(201).json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Maintenance type name already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create maintenance type' });
        }
    }
);

// Update maintenance type (admin only)
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.maintenanceType.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Maintenance type not found' });
                return;
            }
            const { name, description, color } = req.body;
            const type = await prisma.maintenanceType.update({
                where: { id: req.params.id },
                data: { name, description, color }
            });
            res.json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Maintenance type name already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update maintenance type' });
        }
    }
);

// Delete maintenance type (admin only)
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.maintenanceType.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId },
                include: { _count: { select: { maintenanceRecords: true } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Maintenance type not found' });
                return;
            }
            if (existing._count.maintenanceRecords > 0) {
                res.status(400).json({ success: false, error: 'Cannot delete: maintenance type is in use' });
                return;
            }
            await prisma.maintenanceType.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Maintenance type deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete maintenance type' });
        }
    }
);

export default router;
