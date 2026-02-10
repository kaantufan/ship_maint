import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateSupplierCreate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List suppliers (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const suppliers = await prisma.supplier.findMany({
            where: { companyId: req.user!.companyId },
            include: {
                _count: { select: { inventoryItems: true } }
            },
            orderBy: { name: 'asc' }
        });
        res.json({ success: true, data: suppliers });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch suppliers' });
    }
});

// Get single supplier
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const supplier = await prisma.supplier.findFirst({
            where: { id: req.params.id, companyId: req.user!.companyId },
            include: {
                inventoryItems: {
                    select: { id: true, name: true, partNumber: true, currentStock: true }
                }
            }
        });
        if (!supplier) {
            res.status(404).json({ success: false, error: 'Supplier not found' });
            return;
        }
        res.json({ success: true, data: supplier });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch supplier' });
    }
});

// Create supplier (admin only)
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateSupplierCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const { name, contactInfo, email, phone, address } = req.body;
            const supplier = await prisma.supplier.create({
                data: { name, contactInfo, email, phone, address, companyId: req.user!.companyId }
            });
            res.status(201).json({ success: true, data: supplier });
        } catch (error) {
            console.error('Supplier create error:', error);
            res.status(500).json({ success: false, error: 'Failed to create supplier' });
        }
    }
);

// Update supplier (admin only)
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.supplier.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Supplier not found' });
                return;
            }
            const { name, contactInfo, email, phone, address } = req.body;
            const supplier = await prisma.supplier.update({
                where: { id: req.params.id },
                data: { name, contactInfo, email, phone, address }
            });
            res.json({ success: true, data: supplier });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update supplier' });
        }
    }
);

// Delete supplier (admin only)
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.supplier.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId },
                include: { _count: { select: { inventoryItems: true } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Supplier not found' });
                return;
            }
            if (existing._count.inventoryItems > 0) {
                res.status(400).json({ success: false, error: 'Cannot delete: supplier has inventory items linked' });
                return;
            }
            await prisma.supplier.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Supplier deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete supplier' });
        }
    }
);

export default router;
