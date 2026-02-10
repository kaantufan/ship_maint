import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateFacilityTypeCreate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List facility types (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const types = await prisma.facilityType.findMany({
            where: { companyId: req.user!.companyId },
            include: {
                _count: { select: { facilities: true } }
            },
            orderBy: { name: 'asc' }
        });
        res.json({ success: true, data: types });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch facility types' });
    }
});

// Create facility type (admin only)
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateFacilityTypeCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const { name, description } = req.body;
            const type = await prisma.facilityType.create({
                data: { name, description, companyId: req.user!.companyId }
            });
            res.status(201).json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Facility type name already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to create facility type' });
        }
    }
);

// Update facility type (admin only)
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.facilityType.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility type not found' });
                return;
            }
            const { name, description } = req.body;
            const type = await prisma.facilityType.update({
                where: { id: req.params.id },
                data: { name, description }
            });
            res.json({ success: true, data: type });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Facility type name already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update facility type' });
        }
    }
);

// Delete facility type (admin only)
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.facilityType.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId },
                include: { _count: { select: { facilities: true } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility type not found' });
                return;
            }
            if (existing._count.facilities > 0) {
                res.status(400).json({ success: false, error: 'Cannot delete: facility type is in use' });
                return;
            }
            await prisma.facilityType.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Facility type deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete facility type' });
        }
    }
);

export default router;
