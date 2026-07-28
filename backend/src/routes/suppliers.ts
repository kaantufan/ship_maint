import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateSupplierCreate, validateSupplierUpdate} from '../middleware';
import logger from '../config/logger';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
    parseOptionalFacilitySelector,
} from '../services/facilityScopeService';

const router = Router();

function operationalInventoryWhere(
    companyId: string,
    facilityIds: string[] | null,
    selectedFacilityId?: string,
) {
    return {
        companyId,
        deletedAt: null,
        facilityId: {
            not: null,
            ...(selectedFacilityId
                ? { equals: selectedFacilityId }
                : facilityIds !== null ? { in: facilityIds } : {}),
        },
        facility: { deletedAt: null, isActive: true },
    };
}

async function supplierInventoryScope(req: Request, db: any) {
    const selectedFacilityId = parseOptionalFacilitySelector(req.query.facilityId);
    const facilityIds = await getAccessibleFacilityIds(db, req.user!);
    if (selectedFacilityId !== undefined) {
        await assertEntityFacilityAccess(db, req.user!, selectedFacilityId, facilityIds);
    }
    return { facilityIds, selectedFacilityId };
}

function sendScopeError(res: Response, error: unknown): boolean {
    if (!(error instanceof FacilityScopeError)) return false;
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return true;
}

// List suppliers (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { facilityIds, selectedFacilityId } = await supplierInventoryScope(req, db);
        const noOperationalScope = facilityIds !== null && facilityIds.length === 0;
        const suppliers = noOperationalScope
            ? (await db.supplier.findMany({
                where: { deletedAt: null },
                orderBy: { name: 'asc' },
            })).map((supplier: any) => ({
                ...supplier,
                _count: { inventoryItems: 0 },
            }))
            : await db.supplier.findMany({
                where: { deletedAt: null },
                include: {
                    _count: {
                        select: {
                            inventoryItems: {
                                where: operationalInventoryWhere(
                                    req.user!.companyId,
                                    facilityIds,
                                    selectedFacilityId,
                                ),
                            },
                        },
                    },
                },
                orderBy: { name: 'asc' },
            });
        res.json({ success: true, data: suppliers });
    } catch (error) {
        if (sendScopeError(res, error)) return;
        res.status(500).json({
            error: { code: 'SUPPLIER_LIST_FAILED', message: 'Failed to fetch suppliers' },
        });
    }
});

// Get single supplier
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { facilityIds, selectedFacilityId } = await supplierInventoryScope(req, db);
        const noOperationalScope = facilityIds !== null && facilityIds.length === 0;
        const supplier = noOperationalScope
            ? await db.supplier.findFirst({
                where: { id: req.params.id, deletedAt: null },
            }).then((result: any) => result ? { ...result, inventoryItems: [] } : null)
            : await db.supplier.findFirst({
                where: { id: req.params.id, deletedAt: null },
                include: {
                    inventoryItems: {
                        where: operationalInventoryWhere(
                            req.user!.companyId,
                            facilityIds,
                            selectedFacilityId,
                        ),
                        select: { id: true, name: true, partNumber: true, currentStock: true },
                    },
                },
            });
        if (!supplier) {
            res.status(404).json({ error: { code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' } });
            return;
        }
        res.json({ success: true, data: supplier });
    } catch (error) {
        if (sendScopeError(res, error)) return;
        res.status(500).json({ error: { code: 'SUPPLIER_FETCH_FAILED', message: 'Failed to fetch supplier' } });
    }
});

// Create supplier (admin only)
router.post('/', authenticate, requireRole('ADMIN'), validateSupplierCreate,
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
router.put('/:id', authenticate, requireRole('ADMIN'), validateSupplierUpdate,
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
                res.status(404).json({ error: { code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' } });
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
        } catch {
            res.status(500).json({ success: false, error: 'Failed to update supplier' });
        }
    }
);

// Delete supplier (admin only)
// Soft deletion does not trigger the FK's onDelete behavior. Snapshot and unlink
// active inventory rows in the same transaction before hiding the supplier.
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const deleted = await db.$transaction(async (tx: any) => {
                const existing = await tx.supplier.findFirst({
                    where: {
                        id: req.params.id,
                        companyId: req.user!.companyId,
                        deletedAt: null,
                    },
                    select: { id: true, name: true },
                });
                if (!existing) return false;

                await tx.inventoryItem.updateMany({
                    where: {
                        companyId: req.user!.companyId,
                        supplierId: existing.id,
                        deletedAt: null,
                    },
                    data: {
                        supplierId: null,
                        supplierNameSnapshot: existing.name,
                    },
                });
                await tx.supplier.update({
                    where: { id: existing.id },
                    data: { deletedAt: new Date() },
                });
                return true;
            });
            if (!deleted) {
                res.status(404).json({ error: { code: 'SUPPLIER_NOT_FOUND', message: 'Supplier not found' } });
                return;
            }
            res.json({ success: true, message: 'Supplier deleted' });
        } catch {
            res.status(500).json({ error: { code: 'SUPPLIER_DELETE_FAILED', message: 'Failed to delete supplier' } });
        }
    }
);

export default router;
