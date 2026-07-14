import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateInventoryItemCreate, validateInventoryItemUpdate, validateStockMovement} from '../middleware';
import logger from '../config/logger';
import { createInventoryItem, recordStockMovement } from '../services/inventoryService';
import { BusinessRuleError, OptimisticLockError } from '../services/workOrderService';

const router = Router();

const STOCK_MOVEMENT_FIELDS = new Set(['type', 'quantity', 'reason', 'expectedVersion']);

// List inventory items (company-scoped via extension)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const { lowStock, shortageOnly, search } = req.query;
        const db = getTenantPrisma(req.user!.companyId);

        const where: any = { deletedAt: null };
        if (search) {
            where.OR = [
                { name: { contains: search as string, mode: 'insensitive' } },
                { partNumber: { contains: search as string, mode: 'insensitive' } }
            ];
        }

        const items = await db.inventoryItem.findMany({
            where,
            include: {
                supplier: { select: { id: true, name: true } }
            },
            orderBy: { name: 'asc' }
        });

        let result = items;
        if (lowStock === 'true') {
            result = items.filter(item => item.currentStock <= item.minimumStock);
        }
        if (shortageOnly === 'true') {
            result = result.filter(item => item.currentStock < 0);
        }

        res.json({ success: true, data: result });
    } catch (error) {
        logger.error('Inventory fetch error', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch inventory items' });
    }
});

// Get single inventory item with movement history
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const item = await db.inventoryItem.findFirst({
            where: { id: req.params.id, deletedAt: null },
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
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch inventory item' });
    }
});

// Create inventory item
router.post('/', authenticate, requireRole('ADMIN'), validateInventoryItemCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const item = await createInventoryItem(db, req.body, req.user!);
            res.status(201).json({ success: true, data: item });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Part number already exists' });
                return;
            }
            logger.error('Inventory create error', { error });
            res.status(500).json({ success: false, error: 'Failed to create inventory item' });
        }
    }
);

// Update inventory item
router.put('/:id', authenticate, requireRole('ADMIN'), validateInventoryItemUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.inventoryItem.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Inventory item not found' });
                return;
            }

            const { name, partNumber, description, unit, minimumStock, location, supplierId } = req.body;

            // Update supplierNameSnapshot when supplierId changes
            let supplierNameSnapshot: string | null | undefined = undefined;
            if (supplierId !== undefined) {
                if (supplierId) {
                    const s = await db.supplier.findFirst({ where: { id: supplierId }, select: { name: true } });
                    supplierNameSnapshot = s?.name ?? null;
                } else {
                    supplierNameSnapshot = null;
                }
            }

            const item = await db.inventoryItem.update({
                where: { id: req.params.id },
                data: {
                    name, partNumber, description, unit, minimumStock, location, supplierId,
                    ...(supplierNameSnapshot !== undefined ? { supplierNameSnapshot } : {})
                },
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
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.inventoryItem.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Inventory item not found' });
                return;
            }
            await db.inventoryItem.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });
            res.json({ success: true, message: 'Inventory item deleted' });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to delete inventory item' });
        }
    }
);

// ==================== STOCK MOVEMENTS ====================

// Record stock movement (IN, OUT, TRANSFER, ADJUSTMENT)
router.post('/:id/movements', authenticate, requireRole('ADMIN'), validateStockMovement,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: {
                        code: 'INVALID_STOCK_MOVEMENT',
                        message: 'Validation failed',
                        details: errors.array(),
                    },
                });
                return;
            }

            const unsupportedFields = Object.keys(req.body ?? {})
                .filter(field => !STOCK_MOVEMENT_FIELDS.has(field));
            if (unsupportedFields.length > 0) {
                res.status(400).json({
                    error: {
                        code: 'UNSUPPORTED_STOCK_MOVEMENT_FIELDS',
                        message: `Unsupported stock movement fields: ${unsupportedFields.join(', ')}`
                    }
                });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { type, quantity, reason, expectedVersion } = req.body;
            const movement = await recordStockMovement(
                db,
                req.params.id,
                { type, quantity, reason, expectedVersion },
                req.user!
            );
            res.status(201).json({ success: true, data: movement });
        } catch (error) {
            if (error instanceof BusinessRuleError) {
                const notFound = error.message.includes('not found');
                res.status(notFound ? 404 : 400).json({
                    error: {
                        code: notFound ? 'INVENTORY_ITEM_NOT_FOUND' : 'STOCK_MOVEMENT_REJECTED',
                        message: error.message,
                    },
                });
                return;
            }
            if (error instanceof OptimisticLockError) {
                res.status(409).json({
                    error: { code: 'INVENTORY_VERSION_CONFLICT', message: error.message },
                });
                return;
            }
            logger.error('Stock movement error', { error });
            res.status(500).json({
                error: {
                    code: 'STOCK_MOVEMENT_FAILED',
                    message: 'Failed to record stock movement',
                },
            });
        }
    }
);

// Get stock movements for an item
router.get('/:id/movements', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const item = await db.inventoryItem.findFirst({
            where: { id: req.params.id }
        });
        if (!item) {
            res.status(404).json({ success: false, error: 'Inventory item not found' });
            return;
        }

        const movements = await db.stockMovement.findMany({
            where: { inventoryItemId: req.params.id },
            include: {
                performedBy: { select: { id: true, name: true } },
                maintenanceRecord: { select: { id: true, workDescription: true } }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json({ success: true, data: movements });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch stock movements' });
    }
});

export default router;
