import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import {authenticate, requireRole, validateBomCreate, validateBomUpdate} from '../middleware';
import { getTenantPrisma } from '../config/tenantPrisma';
import logger from '../config/logger';
import {
    decimalReadToPrisma,
    decimalToString,
    parseQuantityDecimalString,
    toPrismaDecimal,
} from '../lib/decimalString';
import {
    FacilityScopeError,
    getAccessibleFacilityIds,
} from '../services/facilityScopeService';

const router = Router();

function buildActivePartParent(
    companyId: string,
    accessibleFacilityIds: string[] | null,
) {
    return {
        companyId,
        deletedAt: null,
        system: {
            companyId,
            deletedAt: null,
            ...(accessibleFacilityIds !== null
                ? { facilityId: { in: accessibleFacilityIds } }
                : {}),
            facility: { companyId, deletedAt: null, isActive: true },
        },
    };
}

function buildActivePartWhere(
    companyId: string,
    partId: string,
    accessibleFacilityIds: string[] | null,
) {
    return { id: partId, ...buildActivePartParent(companyId, accessibleFacilityIds) };
}

function buildActivePartParentForFacility(companyId: string, facilityId: string) {
    return {
        companyId,
        deletedAt: null,
        system: {
            companyId,
            deletedAt: null,
            facilityId,
            facility: { companyId, deletedAt: null, isActive: true },
        },
    };
}

function buildOperationalInventoryForFacility(companyId: string, facilityId: string) {
    return {
        companyId,
        deletedAt: null,
        facilityId,
        facility: { companyId, deletedAt: null, isActive: true },
    };
}

function buildOperationalBomWhere(
    companyId: string,
    partId: string,
    facilityId: string,
    bomId?: string,
) {
    return {
        ...(bomId ? { id: bomId } : {}),
        companyId,
        partId,
        part: buildActivePartParentForFacility(companyId, facilityId),
        inventoryItem: buildOperationalInventoryForFacility(companyId, facilityId),
    };
}

const operationalInventoryInclude = {
    inventoryItem: {
        select: {
            id: true,
            name: true,
            partNumber: true,
            unit: true,
            currentStock: true,
            minimumStock: true,
        },
    },
} as const;

type BomRow = {
    quantity: unknown;
    inventoryItem?: {
        currentStock: unknown;
        minimumStock: unknown;
        [key: string]: unknown;
    } | null;
    [key: string]: unknown;
};

function canonicalReadDecimal(value: unknown): string {
    return decimalToString(decimalReadToPrisma(value));
}

function serializeBomEntry(entry: BomRow) {
    return {
        ...entry,
        quantity: canonicalReadDecimal(entry.quantity),
        inventoryItem: entry.inventoryItem
            ? {
                ...entry.inventoryItem,
                currentStock: canonicalReadDecimal(entry.inventoryItem.currentStock),
                minimumStock: canonicalReadDecimal(entry.inventoryItem.minimumStock),
            }
            : entry.inventoryItem,
    };
}

function parseBomQuantity(value: unknown): ReturnType<typeof parseQuantityDecimalString> {
    try {
        return parseQuantityDecimalString(value);
    } catch {
        throw new Error('BOM quantity must be a canonical positive decimal quantity');
    }
}

function errorContains(error: unknown, marker: string): boolean {
    if (!(error instanceof Error) && (typeof error !== 'object' || error === null)) return false;
    const candidate = error as { message?: unknown; meta?: unknown };
    const message = typeof candidate.message === 'string' ? candidate.message : '';
    let metadata: string;
    try {
        metadata = JSON.stringify(candidate.meta ?? '');
    } catch {
        metadata = '';
    }
    return message.includes(marker) || metadata.includes(marker);
}

function sendBomConstraintError(res: Response, error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 'P2002') {
        res.status(409).json({
            error: {
                code: 'BOM_ENTRY_EXISTS',
                message: 'This inventory item is already in the BOM for this part',
            },
        });
        return true;
    }
    if (code === 'P2003') {
        res.status(404).json({
            error: {
                code: 'BOM_REFERENCE_NOT_FOUND',
                message: 'Part or inventory item not found',
            },
        });
        return true;
    }
    if (errorContains(error, 'BOM_OPERATIONAL_SCOPE_VIOLATION')) {
        res.status(409).json({
            error: {
                code: 'BOM_OPERATIONAL_SCOPE_CONFLICT',
                message: 'BOM operational scope changed; refresh and retry',
            },
        });
        return true;
    }
    return false;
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
                where: buildActivePartWhere(
                    user.companyId,
                    req.params.partId,
                    accessibleFacilityIds,
                ),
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
                // Repeat both parent and inventory predicates at the read so a
                // concurrent parent change cannot widen the serialized rows.
                where: buildOperationalBomWhere(
                    user.companyId,
                    req.params.partId,
                    partFacilityId,
                ),
                include: operationalInventoryInclude,
                orderBy: { createdAt: 'asc' }
            });

            res.json({ success: true, data: bomEntries.map((entry) => serializeBomEntry(entry as BomRow)) });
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
                where: buildActivePartWhere(user.companyId, req.params.partId, null),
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
                    companyId: user.companyId,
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

            let quantity: ReturnType<typeof parseQuantityDecimalString>;
            try {
                quantity = parseBomQuantity(req.body.quantity);
            } catch {
                return res.status(400).json({
                    error: {
                        code: 'INVALID_DECIMAL',
                        message: 'BOM quantity must be a canonical positive decimal quantity',
                    },
                });
            }
            const bomEntry = await db.billOfMaterial.create({
                data: {
                    partId: req.params.partId,
                    inventoryItemId: req.body.inventoryItemId,
                    quantity: toPrismaDecimal(quantity),
                    notes: req.body.notes || null,
                    companyId: user.companyId
                },
                include: operationalInventoryInclude,
            });

            res.status(201).json({ success: true, data: serializeBomEntry(bomEntry as BomRow) });
        } catch (err) {
            if (sendBomConstraintError(res, err)) return;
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

            const part = await db.part.findFirst({
                where: buildActivePartWhere(user.companyId, req.params.partId, null),
                select: {
                    id: true,
                    system: { select: { facilityId: true } },
                },
            });

            if (!part) {
                return res.status(404).json({
                    error: { code: 'BOM_ENTRY_NOT_FOUND', message: 'BOM entry not found' },
                });
            }

            const updateData: { quantity?: ReturnType<typeof toPrismaDecimal>; notes?: string | null } = {};
            if (req.body.quantity !== undefined) {
                try {
                    updateData.quantity = toPrismaDecimal(parseBomQuantity(req.body.quantity));
                } catch {
                    return res.status(400).json({
                        error: {
                            code: 'INVALID_DECIMAL',
                            message: 'BOM quantity must be a canonical positive decimal quantity',
                        },
                    });
                }
            }
            if (req.body.notes !== undefined) updateData.notes = req.body.notes;

            const operationalWhere = buildOperationalBomWhere(
                user.companyId,
                req.params.partId,
                part.system.facilityId,
                req.params.bomId,
            );
            const updated = await db.billOfMaterial.updateMany({
                where: operationalWhere,
                data: updateData,
            });
            if (updated.count !== 1) {
                return res.status(404).json({
                    error: { code: 'BOM_ENTRY_NOT_FOUND', message: 'BOM entry not found' },
                });
            }

            const bomEntry = await db.billOfMaterial.findFirst({
                where: operationalWhere,
                include: operationalInventoryInclude,
            });
            if (!bomEntry) {
                return res.status(409).json({
                    error: {
                        code: 'BOM_OPERATIONAL_SCOPE_CONFLICT',
                        message: 'BOM operational scope changed; refresh and retry',
                    },
                });
            }

            res.json({ success: true, data: serializeBomEntry(bomEntry as BomRow) });
        } catch (err) {
            if (sendBomConstraintError(res, err)) return;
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

            const part = await db.part.findFirst({
                where: buildActivePartWhere(user.companyId, req.params.partId, null),
                select: {
                    id: true,
                    system: { select: { facilityId: true } },
                },
            });

            if (!part) {
                return res.status(404).json({
                    error: { code: 'BOM_ENTRY_NOT_FOUND', message: 'BOM entry not found' },
                });
            }

            const deleted = await db.billOfMaterial.deleteMany({
                where: buildOperationalBomWhere(
                    user.companyId,
                    req.params.partId,
                    part.system.facilityId,
                    req.params.bomId,
                ),
            });
            if (deleted.count !== 1) {
                return res.status(404).json({
                    error: { code: 'BOM_ENTRY_NOT_FOUND', message: 'BOM entry not found' },
                });
            }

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
