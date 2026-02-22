import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { authenticate, authorize, validateBomCreate, validateBomUpdate } from '../middleware';
import { UserRole } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';

const router = Router();

// ─── GET /parts/:partId/bom — List BOM entries for a part ───────────

router.get(
    '/:partId/bom',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            // Verify part exists
            const part = await db.part.findFirst({
                where: { id: req.params.partId, deletedAt: null }
            });

            if (!part) {
                return res.status(404).json({ success: false, error: 'Part not found' });
            }

            const bomEntries = await db.billOfMaterial.findMany({
                where: { partId: req.params.partId },
                include: {
                    inventoryItem: {
                        select: {
                            id: true,
                            name: true,
                            partNumber: true,
                            unit: true,
                            currentStock: true,
                            minimumStock: true
                        }
                    }
                },
                orderBy: { createdAt: 'asc' }
            });

            res.json({ success: true, data: bomEntries });
        } catch (err) {
            logger.error('Failed to fetch BOM', { error: err });
            res.status(500).json({ success: false, error: 'Failed to fetch BOM' });
        }
    }
);

// ─── POST /parts/:partId/bom — Add inventory item to part's BOM ────

router.post(
    '/:partId/bom',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateBomCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            // Verify part exists
            const part = await db.part.findFirst({
                where: { id: req.params.partId, deletedAt: null }
            });

            if (!part) {
                return res.status(404).json({ success: false, error: 'Part not found' });
            }

            // Verify inventory item exists
            const inventoryItem = await db.inventoryItem.findFirst({
                where: { id: req.body.inventoryItemId, deletedAt: null }
            });

            if (!inventoryItem) {
                return res.status(404).json({ success: false, error: 'Inventory item not found' });
            }

            // Check for duplicate
            const existing = await db.billOfMaterial.findFirst({
                where: {
                    partId: req.params.partId,
                    inventoryItemId: req.body.inventoryItemId
                }
            });

            if (existing) {
                return res.status(409).json({
                    success: false,
                    error: 'This inventory item is already in the BOM for this part'
                });
            }

            const bomEntry = await db.billOfMaterial.create({
                data: {
                    partId: req.params.partId,
                    inventoryItemId: req.body.inventoryItemId,
                    quantity: req.body.quantity,
                    notes: req.body.notes || null,
                    companyId: user.companyId
                },
                include: {
                    inventoryItem: {
                        select: {
                            id: true,
                            name: true,
                            partNumber: true,
                            unit: true,
                            currentStock: true,
                            minimumStock: true
                        }
                    }
                }
            });

            res.status(201).json({ success: true, data: bomEntry });
        } catch (err) {
            logger.error('Failed to create BOM entry', { error: err });
            res.status(500).json({ success: false, error: 'Failed to create BOM entry' });
        }
    }
);

// ─── PUT /parts/:partId/bom/:bomId — Update BOM entry ──────────────

router.put(
    '/:partId/bom/:bomId',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateBomUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            const existing = await db.billOfMaterial.findFirst({
                where: { id: req.params.bomId, partId: req.params.partId }
            });

            if (!existing) {
                return res.status(404).json({ success: false, error: 'BOM entry not found' });
            }

            const updateData: any = {};
            if (req.body.quantity !== undefined) updateData.quantity = req.body.quantity;
            if (req.body.notes !== undefined) updateData.notes = req.body.notes;

            const bomEntry = await db.billOfMaterial.update({
                where: { id: req.params.bomId },
                data: updateData,
                include: {
                    inventoryItem: {
                        select: {
                            id: true,
                            name: true,
                            partNumber: true,
                            unit: true,
                            currentStock: true,
                            minimumStock: true
                        }
                    }
                }
            });

            res.json({ success: true, data: bomEntry });
        } catch (err) {
            logger.error('Failed to update BOM entry', { error: err });
            res.status(500).json({ success: false, error: 'Failed to update BOM entry' });
        }
    }
);

// ─── DELETE /parts/:partId/bom/:bomId — Remove BOM entry ───────────

router.delete(
    '/:partId/bom/:bomId',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            const existing = await db.billOfMaterial.findFirst({
                where: { id: req.params.bomId, partId: req.params.partId }
            });

            if (!existing) {
                return res.status(404).json({ success: false, error: 'BOM entry not found' });
            }

            await db.billOfMaterial.delete({ where: { id: req.params.bomId } });

            res.json({ success: true, message: 'BOM entry deleted' });
        } catch (err) {
            logger.error('Failed to delete BOM entry', { error: err });
            res.status(500).json({ success: false, error: 'Failed to delete BOM entry' });
        }
    }
);

export default router;
