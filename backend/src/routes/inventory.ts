import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateInventoryItemCreate, validateInventoryItemUpdate, validateStockMovement } from '../middleware';
import { UserRole, StockMovementType } from '@prisma/client';

const router = Router();

// List inventory items (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const { lowStock, search } = req.query;

        const where: any = { companyId: req.user!.companyId };
        if (search) {
            where.OR = [
                { name: { contains: search as string, mode: 'insensitive' } },
                { partNumber: { contains: search as string, mode: 'insensitive' } }
            ];
        }

        const items = await prisma.inventoryItem.findMany({
            where,
            include: {
                supplier: { select: { id: true, name: true } }
            },
            orderBy: { name: 'asc' }
        });

        // Filter low stock items if requested
        let result = items;
        if (lowStock === 'true') {
            result = items.filter(item => item.currentStock <= item.minimumStock);
        }

        res.json({ success: true, data: result });
    } catch (error) {
        console.error('Inventory fetch error:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch inventory items' });
    }
});

// Get single inventory item with movement history
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const item = await prisma.inventoryItem.findFirst({
            where: { id: req.params.id, companyId: req.user!.companyId },
            include: {
                supplier: { select: { id: true, name: true } },
                stockMovements: {
                    include: {
                        performedBy: { select: { id: true, name: true } }
                    },
                    orderBy: { createdAt: 'desc' },
                    take: 50
                }
            }
        });
        if (!item) {
            res.status(404).json({ success: false, error: 'Inventory item not found' });
            return;
        }
        res.json({ success: true, data: item });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch inventory item' });
    }
});

// Create inventory item
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateInventoryItemCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const { name, partNumber, description, unit, currentStock, minimumStock, location, supplierId } = req.body;

            const item = await prisma.inventoryItem.create({
                data: {
                    name, partNumber, description, unit,
                    currentStock: currentStock || 0,
                    minimumStock: minimumStock || 0,
                    location, supplierId,
                    companyId: req.user!.companyId
                },
                include: {
                    supplier: { select: { id: true, name: true } }
                }
            });

            // If initial stock > 0, create an IN movement
            if (currentStock && currentStock > 0) {
                await prisma.stockMovement.create({
                    data: {
                        type: StockMovementType.IN,
                        quantity: currentStock,
                        previousStock: 0,
                        newStock: currentStock,
                        reason: 'Başlangıç stoğu',
                        inventoryItemId: item.id,
                        performedById: req.user!.id,
                        companyId: req.user!.companyId
                    }
                });
            }

            res.status(201).json({ success: true, data: item });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Part number already exists' });
                return;
            }
            console.error('Inventory create error:', error);
            res.status(500).json({ success: false, error: 'Failed to create inventory item' });
        }
    }
);

// Update inventory item
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), validateInventoryItemUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const existing = await prisma.inventoryItem.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Inventory item not found' });
                return;
            }

            const { name, partNumber, description, unit, minimumStock, location, supplierId } = req.body;
            const item = await prisma.inventoryItem.update({
                where: { id: req.params.id },
                data: { name, partNumber, description, unit, minimumStock, location, supplierId },
                include: {
                    supplier: { select: { id: true, name: true } }
                }
            });
            res.json({ success: true, data: item });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Part number already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update inventory item' });
        }
    }
);

// Delete inventory item (admin only)
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.inventoryItem.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Inventory item not found' });
                return;
            }
            await prisma.inventoryItem.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Inventory item deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete inventory item' });
        }
    }
);

// ==================== STOCK MOVEMENTS ====================

// Record stock movement (IN, OUT, TRANSFER, ADJUSTMENT)
router.post('/:id/movements', authenticate, validateStockMovement,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const item = await prisma.inventoryItem.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!item) {
                res.status(404).json({ success: false, error: 'Inventory item not found' });
                return;
            }

            const { type, quantity, reason, maintenanceRecordId } = req.body;

            // Calculate new stock
            let newStock = item.currentStock;
            if (type === StockMovementType.IN) {
                newStock += quantity;
            } else if (type === StockMovementType.OUT) {
                newStock -= quantity;
                if (newStock < 0) {
                    res.status(400).json({ success: false, error: 'Insufficient stock' });
                    return;
                }
            } else if (type === StockMovementType.TRANSFER) {
                newStock -= quantity;
                if (newStock < 0) {
                    res.status(400).json({ success: false, error: 'Insufficient stock for transfer' });
                    return;
                }
            } else if (type === StockMovementType.ADJUSTMENT) {
                newStock = quantity; // Absolute value for adjustments
            }

            // Transaction: create movement + update stock
            const [movement] = await prisma.$transaction([
                prisma.stockMovement.create({
                    data: {
                        type: type as StockMovementType,
                        quantity,
                        previousStock: item.currentStock,
                        newStock,
                        reason,
                        inventoryItemId: item.id,
                        performedById: req.user!.id,
                        maintenanceRecordId,
                        companyId: req.user!.companyId
                    },
                    include: {
                        performedBy: { select: { id: true, name: true } }
                    }
                }),
                prisma.inventoryItem.update({
                    where: { id: item.id },
                    data: { currentStock: newStock }
                })
            ]);

            // Check low stock after movement
            if (newStock <= item.minimumStock && type !== StockMovementType.IN) {
                const admins = await prisma.user.findMany({
                    where: { companyId: req.user!.companyId, role: UserRole.SYSTEM_ADMIN, isActive: true }
                });
                await prisma.notification.createMany({
                    data: admins.map(admin => ({
                        type: 'LOW_STOCK' as any,
                        title: 'Düşük Stok Uyarısı',
                        message: `${item.name} stok seviyesi minimumun altına düştü (Mevcut: ${newStock}, Minimum: ${item.minimumStock})`,
                        userId: admin.id,
                        companyId: req.user!.companyId
                    }))
                });
            }

            res.status(201).json({ success: true, data: movement });
        } catch (error) {
            console.error('Stock movement error:', error);
            res.status(500).json({ success: false, error: 'Failed to record stock movement' });
        }
    }
);

// Get stock movements for an item
router.get('/:id/movements', authenticate, async (req: Request, res: Response) => {
    try {
        const item = await prisma.inventoryItem.findFirst({
            where: { id: req.params.id, companyId: req.user!.companyId }
        });
        if (!item) {
            res.status(404).json({ success: false, error: 'Inventory item not found' });
            return;
        }

        const movements = await prisma.stockMovement.findMany({
            where: { inventoryItemId: req.params.id },
            include: {
                performedBy: { select: { id: true, name: true } },
                maintenanceRecord: { select: { id: true, workDescription: true } }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json({ success: true, data: movements });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch stock movements' });
    }
});

export default router;
