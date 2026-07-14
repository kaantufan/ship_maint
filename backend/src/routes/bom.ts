import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import {authenticate, requireRole, validateBomCreate, validateBomUpdate} from '../middleware';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import {
    FacilityScopeError,
    getAccessibleFacilityIds,
} from '../services/facilityScopeService';

const router = Router();

function buildActivePartParent(accessibleFacilityIds: string[] | null) {
    return {
        deletedAt: null,
        system: {
            deletedAt: null,
            ...(accessibleFacilityIds !== null
                ? { facilityId: { in: accessibleFacilityIds } }
                : {}),
            facility: { deletedAt: null, isActive: true },
        },
    };
}

function buildActivePartWhere(partId: string, accessibleFacilityIds: string[] | null) {
    return { id: partId, ...buildActivePartParent(accessibleFacilityIds) };
}

function buildActivePartParentForFacility(facilityId: string) {
    return {
        deletedAt: null,
        system: {
            deletedAt: null,
            facilityId,
            facility: { deletedAt: null, isActive: true },
        },
    };
}

function buildOperationalInventoryForFacility(companyId: string, facilityId: string) {
    return {
        companyId,
        deletedAt: null,
        facilityId,
        facility: { deletedAt: null, isActive: true },
    };
}

// ─── GET /parts/:partId/bom — List BOM entries for a part ───────────

router.get(
    '/:partId/bom',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);
            const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

            // Resolve the component through its facility parent so a foreign or
            // unassigned UUID never exposes BOM or stock metadata.
            const part = await db.part.findFirst({
                where: buildActivePartWhere(req.params.partId, accessibleFacilityIds),
                select: {
                    id: true,
                    system: { select: { facilityId: true } },
                },
            });

            if (!part) {
                return res.status(404).json({
                    error: { code: 'PART_NOT_FOUND', message: 'Part not found' },
                });
            }

            const partFacilityId = part.system.facilityId;

            const bomEntries = await db.billOfMaterial.findMany({
                where: {
                    partId: req.params.partId,
                    // Repeat both parent and inventory predicates at the read so
                    // a concurrent parent change cannot widen the serialized rows.
                    part: buildActivePartParentForFacility(partFacilityId),
                    inventoryItem: buildOperationalInventoryForFacility(
                        user.companyId,
                        partFacilityId,
                    ),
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
                },
                orderBy: { createdAt: 'asc' }
            });

            res.json({ success: true, data: bomEntries });
        } catch (err) {
            if (err instanceof FacilityScopeError) {
                return res.status(err.status).json({
                    error: { code: err.code, message: err.message },
                });
            }
            logger.error('Failed to fetch BOM', { error: err });
            res.status(500).json({
                error: { code: 'BOM_LIST_FAILED', message: 'Failed to fetch BOM' },
            });
        }
    }
);

// ─── POST /parts/:partId/bom — Add inventory item to part's BOM ────

router.post(
    '/:partId/bom',
    authenticate,
    requireRole('ADMIN'),
    validateBomCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Validation failed' },
                    details: errors.array(),
                });
                return;
            }

            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            // Verify part exists
            const part = await db.part.findFirst({
                where: buildActivePartWhere(req.params.partId, null),
                select: {
                    id: true,
                    system: { select: { facilityId: true } },
                },
            });

            if (!part) {
                return res.status(404).json({
                    error: { code: 'PART_NOT_FOUND', message: 'Part not found' },
                });
            }

            // Verify inventory item exists
            const inventoryItem = await db.inventoryItem.findFirst({
                where: {
                    id: req.body.inventoryItemId,
                    ...buildOperationalInventoryForFacility(
                        user.companyId,
                        part.system.facilityId,
                    ),
                },
                select: { id: true },
            });

            if (!inventoryItem) {
                return res.status(404).json({
                    error: {
                        code: 'INVENTORY_ITEM_NOT_FOUND',
                        message: 'Inventory item not found',
                    },
                });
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
                    error: {
                        code: 'BOM_ENTRY_EXISTS',
                        message: 'This inventory item is already in the BOM for this part',
                    },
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
            res.status(500).json({
                error: { code: 'BOM_CREATE_FAILED', message: 'Failed to create BOM entry' },
            });
        }
    }
);

// ─── PUT /parts/:partId/bom/:bomId — Update BOM entry ──────────────

router.put(
    '/:partId/bom/:bomId',
    authenticate,
    requireRole('ADMIN'),
    validateBomUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({
                    error: { code: 'VALIDATION_ERROR', message: 'Validation failed' },
                    details: errors.array(),
                });
                return;
            }

            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            const existing = await db.billOfMaterial.findFirst({
                where: {
                    id: req.params.bomId,
                    partId: req.params.partId,
                    part: buildActivePartParent(null),
                }
            });

            if (!existing) {
                return res.status(404).json({
                    error: { code: 'BOM_ENTRY_NOT_FOUND', message: 'BOM entry not found' },
                });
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
            res.status(500).json({
                error: { code: 'BOM_UPDATE_FAILED', message: 'Failed to update BOM entry' },
            });
        }
    }
);

// ─── DELETE /parts/:partId/bom/:bomId — Remove BOM entry ───────────

router.delete(
    '/:partId/bom/:bomId',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const user = (req as any).user;
            const db = getTenantPrisma(user.companyId);

            const existing = await db.billOfMaterial.findFirst({
                where: {
                    id: req.params.bomId,
                    partId: req.params.partId,
                    part: buildActivePartParent(null),
                }
            });

            if (!existing) {
                return res.status(404).json({
                    error: { code: 'BOM_ENTRY_NOT_FOUND', message: 'BOM entry not found' },
                });
            }

            await db.billOfMaterial.delete({ where: { id: req.params.bomId } });

            res.json({ success: true, message: 'BOM entry deleted' });
        } catch (err) {
            logger.error('Failed to delete BOM entry', { error: err });
            res.status(500).json({
                error: { code: 'BOM_DELETE_FAILED', message: 'Failed to delete BOM entry' },
            });
        }
    }
);

export default router;
