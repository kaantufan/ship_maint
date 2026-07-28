import { Prisma } from '@prisma/client';
import { Router, type Request, type Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {
    authenticate, requireRole, validateInventoryAdjustment, validateInventoryDelete,
    validateInventoryFacilityAssignment, validateInventoryItemCreate, validateInventoryItemUpdate,
} from '../middleware';
import logger from '../config/logger';
import {
    assignLegacyInventoryFacility, createInventoryItem, deleteInventoryItem,
    InventoryServiceError, recordInventoryAdjustment, updateInventoryItem,
} from '../services/inventoryService';
import { assertEntityFacilityAccess, getAccessibleFacilityIds, isTenantAdmin } from '../services/facilityScopeService';

const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const sendError = (res: Response, status: number, code: string, message: string) =>
    res.status(status).json({ error: { code, message } });

function validationFailure(req: Request, res: Response): boolean {
    const errors = validationResult(req);
    if (errors.isEmpty()) return false;
    const unsupported = typeof req.body?.type === 'string'
        && ['IN', 'OUT', 'TRANSFER', 'ADJUSTMENT'].includes(req.body.type);
    sendError(
        res,
        400,
        unsupported ? 'UNSUPPORTED_INVENTORY_OPERATION' : 'INVALID_INVENTORY_COMMAND',
        unsupported ? 'This inventory operation is not supported' : 'Inventory command validation failed',
    );
    return true;
}

function serviceFailure(res: Response, error: unknown, operation: string): void {
    if (error instanceof InventoryServiceError) {
        sendError(res, error.status, error.code, error.message);
        return;
    }
    logger.error(`Inventory ${operation} error`, { error });
    sendError(res, 500, 'INVENTORY_OPERATION_FAILED', `Failed to ${operation} inventory`);
}

async function operationalScope(req: Request) {
    const db = getTenantPrisma(req.user!.companyId);
    const facilityIds = await getAccessibleFacilityIds(db, req.user!);
    return { db, facilityIds };
}

function operationalFacilityWhere(facilityIds: string[] | null) {
    return {
        deletedAt: null,
        facilityId: { not: null, ...(facilityIds === null ? {} : { in: facilityIds }) },
        facility: { deletedAt: null, isActive: true },
    };
}

async function hydrateSupplierSummaries(db: any, items: any[]) {
    const supplierIds = [...new Set(items
        .map((item) => item.supplierId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0))];
    const suppliers = supplierIds.length > 0
        ? await db.supplier.findMany({
            where: { id: { in: supplierIds }, deletedAt: null },
            select: { id: true, name: true },
        })
        : [];
    const byId = new Map(suppliers.map((supplier: { id: string; name: string }) => [supplier.id, supplier]));
    return items.map((item) => ({ ...item, supplier: item.supplierId ? byId.get(item.supplierId) ?? null : null }));
}

function inventoryDecimal(value: unknown): Prisma.Decimal {
    return new Prisma.Decimal(String(value));
}

// Static paths are intentionally declared before /:id.
router.get('/capabilities', authenticate, (req: Request, res: Response) => {
    const canManage = isTenantAdmin(req.user!.role);
    res.json({ success: true, data: { view: true, adjust: canManage, manageCatalog: canManage, assignLegacyFacility: canManage } });
});

router.get('/legacy-unassigned', authenticate, requireRole('ADMIN'), async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const items = await db.inventoryItem.findMany({
            where: { deletedAt: null, facilityId: null },
            orderBy: { name: 'asc' },
        });
        res.json({ success: true, data: await hydrateSupplierSummaries(db, items) });
    } catch (error) { serviceFailure(res, error, 'list legacy'); }
});

router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        for (const name of ['facilityId', 'search', 'lowStock', 'shortageOnly']) {
            if (Array.isArray(req.query[name]) || (req.query[name] && typeof req.query[name] === 'object')) {
                sendError(res, 400, 'INVALID_INVENTORY_COMMAND', `Invalid ${name} query value`); return;
            }
        }
        for (const name of ['lowStock', 'shortageOnly']) {
            const value = req.query[name];
            if (value !== undefined && value !== 'true' && value !== 'false') {
                sendError(res, 400, 'INVALID_INVENTORY_COMMAND', `Invalid ${name} query value`); return;
            }
        }
        const { db, facilityIds } = await operationalScope(req);
        const selector = typeof req.query.facilityId === 'string' ? req.query.facilityId : undefined;
        if (selector) {
            if (!UUID.test(selector)) { sendError(res, 403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility'); return; }
            await assertEntityFacilityAccess(db, req.user!, selector, facilityIds);
        }
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
        const items = await db.inventoryItem.findMany({
            where: {
                ...operationalFacilityWhere(facilityIds),
                ...(selector ? { facilityId: selector } : {}),
                ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { partNumber: { contains: search, mode: 'insensitive' } }] } : {}),
            },
            include: { facility: { select: { id: true, name: true } } },
            orderBy: { name: 'asc' },
        });
        let result = await hydrateSupplierSummaries(db, items);
        if (req.query.lowStock === 'true') {
            result = result.filter((item) =>
                inventoryDecimal(item.currentStock).lessThanOrEqualTo(inventoryDecimal(item.minimumStock))
            );
        }
        if (req.query.shortageOnly === 'true') {
            result = result.filter((item) => inventoryDecimal(item.currentStock).isZero());
        }
        res.json({ success: true, data: result });
    } catch (error: any) {
        if (error?.code === 'FACILITY_ACCESS_DENIED') sendError(res, 403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility');
        else serviceFailure(res, error, 'list');
    }
});

router.post('/', authenticate, requireRole('ADMIN'), validateInventoryItemCreate, async (req: Request, res: Response) => {
    if (validationFailure(req, res)) return;
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const item = await createInventoryItem(db, req.body, req.user!);
        res.status(201).json({ success: true, data: item });
    } catch (error) { serviceFailure(res, error, 'create'); }
});

router.post('/:id/assign-facility', authenticate, requireRole('ADMIN'), validateInventoryFacilityAssignment, async (req: Request, res: Response) => {
    if (validationFailure(req, res)) return;
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const result = await assignLegacyInventoryFacility(db, req.params.id, req.body, req.user!);
        res.status(result.replayed ? 200 : 201).json({ success: true, data: result });
    } catch (error) { serviceFailure(res, error, 'assign facility'); }
});

router.get('/:id/movements', authenticate, async (req: Request, res: Response) => {
    try {
        const { db, facilityIds } = await operationalScope(req);
        const item = await db.inventoryItem.findFirst({
            where: { id: req.params.id, ...operationalFacilityWhere(facilityIds) }, select: { id: true, facilityId: true },
        });
        if (!item) { sendError(res, 404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found'); return; }
        const movements = await db.stockMovement.findMany({
            where: { inventoryItemId: item.id, facilityId: item.facilityId },
            include: { performedBy: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' },
        });
        res.json({ success: true, data: movements });
    } catch (error) { serviceFailure(res, error, 'read history'); }
});

router.post('/:id/movements', authenticate, requireRole('ADMIN'), validateInventoryAdjustment, async (req: Request, res: Response) => {
    if (validationFailure(req, res)) return;
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const result = await recordInventoryAdjustment(db, req.params.id, req.body, req.user!);
        res.status(result.replayed ? 200 : 201).json({ success: true, data: result });
    } catch (error) { serviceFailure(res, error, 'adjust'); }
});

router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const { db, facilityIds } = await operationalScope(req);
        const item = await db.inventoryItem.findFirst({
            where: { id: req.params.id, ...operationalFacilityWhere(facilityIds) },
            include: { facility: { select: { id: true, name: true } } },
        });
        if (!item) { sendError(res, 404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found'); return; }
        res.json({ success: true, data: (await hydrateSupplierSummaries(db, [item]))[0] });
    } catch (error) { serviceFailure(res, error, 'read'); }
});

router.put('/:id', authenticate, requireRole('ADMIN'), validateInventoryItemUpdate, async (req: Request, res: Response) => {
    if (validationFailure(req, res)) return;
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const item = await updateInventoryItem(db, req.params.id, req.body, req.user!);
        res.json({ success: true, data: item });
    } catch (error) { serviceFailure(res, error, 'update'); }
});

router.delete('/:id', authenticate, requireRole('ADMIN'), validateInventoryDelete, async (req: Request, res: Response) => {
    if (validationFailure(req, res)) return;
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const result = await deleteInventoryItem(db, req.params.id, req.body.expectedVersion, req.user!);
        res.json({ success: true, data: result });
    } catch (error) { serviceFailure(res, error, 'delete'); }
});

export default router;
