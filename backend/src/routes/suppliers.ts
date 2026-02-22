import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize, validateSupplierCreate, validateSupplierUpdate } from '../middleware';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

// List suppliers (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const suppliers = await db.supplier.findMany({
            where: { deletedAt: null },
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
        const db = getTenantPrisma(req.user!.companyId);
        const supplier = await db.supplier.findFirst({
            where: { id: req.params.id, deletedAt: null },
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
            const db = getTenantPrisma(req.user!.companyId);
            const { name, contactInfo: rawCI, email: rawEmail, phone: rawPhone, address: rawAddr } = req.body;
            const contactInfo = rawCI?.trim() || null;
            const email = rawEmail?.trim() || null;
            const phone = rawPhone?.trim() || null;
            const address = rawAddr?.trim() || null;
            const supplier = await db.supplier.create({
                data: { name, contactInfo, email, phone, address, companyId: req.user!.companyId }
            });
            res.status(201).json({ success: true, data: supplier });
        } catch (error) {
            logger.error('Supplier create error', { error });
            res.status(500).json({ success: false, error: 'Failed to create supplier' });
        }
    }
);

// Update supplier (admin only)
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateSupplierUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.supplier.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Supplier not found' });
                return;
            }
            const { name, contactInfo: rawCI, email: rawEmail, phone: rawPhone, address: rawAddr } = req.body;
            const contactInfo = rawCI !== undefined ? (rawCI?.trim() || null) : undefined;
            const email = rawEmail !== undefined ? (rawEmail?.trim() || null) : undefined;
            const phone = rawPhone !== undefined ? (rawPhone?.trim() || null) : undefined;
            const address = rawAddr !== undefined ? (rawAddr?.trim() || null) : undefined;
            const supplier = await db.supplier.update({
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
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.supplier.findFirst({
                where: { id: req.params.id, deletedAt: null },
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
            await db.supplier.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });
            res.json({ success: true, message: 'Supplier deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete supplier' });
        }
    }
);

export default router;
