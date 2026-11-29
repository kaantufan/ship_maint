import { createHash } from 'node:crypto';
import {
    InventoryCommandKind,
    InventoryCommandStatus,
    LogAction,
    NotificationType,
    Prisma,
    StockMovementSource,
    StockMovementType,
    UserRole,
} from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { getAccessibleFacilityIds, isTenantAdmin, type FacilityScopeUser } from './facilityScopeService';
import {
    decimalReadToPrisma,
    decimalToString,
    parseQuantityDecimalString,
    parseStockDecimalString,
    toPrismaDecimal,
    type DecimalString,
} from '../lib/decimalString';

const INT_MAX = 2_147_483_647;
const DECIMAL_MAX = new Prisma.Decimal('999999999999999.999');
type DecimalInput = DecimalString | number;

export type InventoryAdjustmentCommand =
    | { type: 'RESTOCK'; quantity: DecimalInput; reason?: string; expectedVersion: number; idempotencyKey: string }
    | { type: 'REMOVE'; quantity: DecimalInput; reason: string; expectedVersion: number; idempotencyKey: string }
    | { type: 'COUNT_CORRECTION'; newQuantity: DecimalInput; reason: string; expectedVersion: number; idempotencyKey: string };

export type InventoryCommandResult =
    | { kind: 'ADJUSTMENT'; commandId: string; movementId: string; itemId: string; facilityId: string; previousStock: DecimalString; newStock: DecimalString; version: number; replayed: boolean }
    | { kind: 'ASSIGN_FACILITY'; commandId: string; movementId: null; itemId: string; facilityId: string; previousStock: DecimalString; newStock: DecimalString; version: number; replayed: boolean };

export interface InventoryActor extends FacilityScopeUser { name: string }
export interface CreateInventoryItemInput {
    name: string; partNumber?: string | null; description?: string | null; unit?: string;
    minimumStock?: DecimalInput; location?: string | null; supplierId?: string | null; facilityId: string;
}
export interface UpdateInventoryItemInput {
    name?: string; partNumber?: string | null; description?: string | null; unit?: string;
    minimumStock?: DecimalInput; location?: string | null; supplierId?: string | null; expectedVersion: number;
}
export interface AssignInventoryFacilityInput {
    facilityId: string; expectedVersion: number; idempotencyKey: string; reason: string;
}

export type LinkedStockParent =
    | { maintenanceRecordId: string; workOrderId?: never; purchaseOrderId?: never }
    | { workOrderId: string; maintenanceRecordId?: never; purchaseOrderId?: never }
    | {
        purchaseOrderId: string;
        purchaseOrderItemId: string;
        maintenanceRecordId?: never;
        workOrderId?: never;
    };

export interface LinkedStockDeltaInput {
    companyId: string;
    facilityId: string;
    itemId: string;
    direction: 'IN' | 'OUT';
    quantity: DecimalInput;
    expectedVersion: number;
    actor: { id: string; name: string };
    reason: string;
    parent: LinkedStockParent;
    /** Persisted command that owns this immutable ledger row. */
    inventoryCommandId?: string;
    procurementCommandId?: string;
}

export interface LinkedStockDeltaResult {
    /** Canonical immutable movement projection used by work-order commands. */
    id: string;
    type: StockMovementType;
    quantity: DecimalString;
    reason: string;
    inventoryItemId: string;
    inventoryCommandId: string | null;
    workOrderId: string | null;
    maintenanceRecordId: string | null;
    performedById: string;
    performedByNameSnapshot: string;
    companyId: string;
    movementId: string;
    itemId: string;
    facilityId: string;
    previousStock: DecimalString;
    newStock: DecimalString;
    version: number;
}

export class InventoryServiceError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
        this.name = 'InventoryServiceError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

const fail = (status: number, code: string, message: string): never => {
    throw new InventoryServiceError(status, code, message);
};

const linkedItemWhere = (input: LinkedStockDeltaInput) => ({
    id: input.itemId,
    companyId: input.companyId,
    facilityId: input.facilityId,
    deletedAt: null,
    facility: { isActive: true, deletedAt: null },
});

function validateLinkedStockDelta(input: LinkedStockDeltaInput): void {
    if (!['IN', 'OUT'].includes(input.direction)) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory movement direction is invalid');
    }
    try {
        parseQuantityDecimalString(input.quantity);
    } catch {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory quantity is out of range');
    }
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 || input.expectedVersion > INT_MAX) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'expectedVersion is out of range');
    }
    if (!input.companyId || !input.facilityId || !input.itemId || !input.actor?.id || !input.actor.name?.trim()) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Linked inventory evidence is incomplete');
    }
    if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 1000) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory movement reason is invalid');
    }
    if (!input.parent || typeof input.parent !== 'object' || Array.isArray(input.parent)) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory movement parent evidence is invalid');
    }
    const runtimeParent = input.parent as unknown as Record<string, unknown>;
    const keys = Object.keys(runtimeParent).sort();
    const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
    const maintenanceParent = keys.length === 1
        && keys[0] === 'maintenanceRecordId'
        && nonEmpty(runtimeParent.maintenanceRecordId);
    const workOrderParent = keys.length === 1
        && keys[0] === 'workOrderId'
        && nonEmpty(runtimeParent.workOrderId);
    const purchaseOrderParent = keys.length === 2
        && keys[0] === 'purchaseOrderId'
        && keys[1] === 'purchaseOrderItemId'
        && nonEmpty(runtimeParent.purchaseOrderId)
        && nonEmpty(runtimeParent.purchaseOrderItemId);
    if (!maintenanceParent && !workOrderParent && !purchaseOrderParent) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory movement parent evidence is invalid');
    }
}

/**
 * Apply a stock delta inside the caller's interactive transaction.
 *
 * This helper deliberately never opens a transaction: the domain parent write,
 * item CAS, and immutable ledger row must commit or roll back as one unit.
 */
export async function applyLinkedStockDelta(
    tx: TenantPrismaClient,
    input: LinkedStockDeltaInput,
): Promise<LinkedStockDeltaResult> {
    validateLinkedStockDelta(input);

    if (input.inventoryCommandId) {
        const command = await tx.inventoryCommand.findFirst({
            where: {
                id: input.inventoryCommandId,
                status: InventoryCommandStatus.PENDING,
                ...(input.parent.workOrderId ? { workOrderId: input.parent.workOrderId } : {}),
            },
            select: { id: true, companyId: true, kind: true, workOrderFacilityId: true },
        });
        if (!command) {
            throw new InventoryServiceError(409, 'INVENTORY_COMMAND_CONTEXT_INVALID', 'Inventory command does not belong to this movement');
        }
        if (command.companyId !== input.companyId) {
            fail(409, 'INVENTORY_COMMAND_CONTEXT_INVALID', 'Inventory command does not belong to this tenant');
        }
        if (input.parent.workOrderId && command.workOrderFacilityId !== input.facilityId) {
            fail(409, 'INVENTORY_COMMAND_CONTEXT_INVALID', 'Inventory command facility does not match this movement');
        }
    }

    const select = {
        id: true, currentStock: true, version: true, facilityId: true,
    } as const;
    const current = await tx.inventoryItem.findFirst({
        where: linkedItemWhere(input),
        select,
    });
    if (!current || !current.facilityId) {
        throw new InventoryServiceError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
    }
    if (current.version !== input.expectedVersion || current.version === INT_MAX) {
        fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory stock was modified; refresh and retry');
    }
    const quantity = toPrismaDecimal(parseQuantityDecimalString(input.quantity));
    const currentStock = decimalReadToPrisma(current.currentStock);
    if (input.direction === 'OUT' && currentStock.lessThan(quantity)) {
        fail(409, 'INSUFFICIENT_STOCK', 'Insufficient stock');
    }
    if (input.direction === 'IN' && currentStock.plus(quantity).greaterThan(DECIMAL_MAX)) {
        fail(409, 'INVENTORY_STOCK_OVERFLOW', 'Resulting stock exceeds the supported range');
    }

    const where: any = {
        ...linkedItemWhere(input),
        version: { equals: input.expectedVersion, lt: INT_MAX },
        currentStock: input.direction === 'OUT'
            ? { gte: quantity }
            : { lte: DECIMAL_MAX.minus(quantity) },
    };
    const updated = await tx.inventoryItem.updateMany({
        where,
        data: {
            currentStock: input.direction === 'OUT'
                ? { decrement: quantity }
                : { increment: quantity },
            version: { increment: 1 },
        },
    });
    if (updated.count !== 1) {
        const latest = await tx.inventoryItem.findFirst({
            where: linkedItemWhere(input),
            select,
        });
        if (!latest || !latest.facilityId) {
            throw new InventoryServiceError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
        }
        if (latest.version !== input.expectedVersion || latest.version === INT_MAX) {
            fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory stock was modified; refresh and retry');
        }
        const latestStock = decimalReadToPrisma(latest.currentStock);
        if (input.direction === 'OUT' && latestStock.lessThan(quantity)) {
            fail(409, 'INSUFFICIENT_STOCK', 'Insufficient stock');
        }
        if (input.direction === 'IN' && latestStock.plus(quantity).greaterThan(DECIMAL_MAX)) {
            fail(409, 'INVENTORY_STOCK_OVERFLOW', 'Resulting stock exceeds the supported range');
        }
        fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory stock was modified; refresh and retry');
    }

    const newStock = input.direction === 'OUT'
        ? currentStock.minus(quantity)
        : currentStock.plus(quantity);
    const persistedReason = 'purchaseOrderItemId' in input.parent
        ? `PO_RECEIPT purchaseOrderId=${input.parent.purchaseOrderId} purchaseOrderItemId=${input.parent.purchaseOrderItemId} ${input.reason.trim()}`
        : input.reason.trim();
    if (persistedReason.length > 1000) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory movement reason is invalid');
    }
    const movement = await tx.stockMovement.create({
        data: {
            type: input.direction === 'OUT' ? StockMovementType.OUT : StockMovementType.IN,
            source: input.parent.workOrderId
                ? (input.direction === 'OUT' ? StockMovementSource.WORK_ORDER_USE : StockMovementSource.WORK_ORDER_RETURN)
                : input.parent.purchaseOrderId
                    ? StockMovementSource.PURCHASE_RECEIPT
                    : input.parent.maintenanceRecordId
                        ? StockMovementSource.LEGACY_MAINTENANCE_BOM
                        : StockMovementSource.ADJUSTMENT,
            quantity,
            previousStock: currentStock,
            newStock,
            reason: persistedReason,
            inventoryItemId: input.itemId,
            facilityId: input.facilityId,
            maintenanceRecordId: input.parent.maintenanceRecordId,
            workOrderId: input.parent.workOrderId,
            inventoryCommandId: input.inventoryCommandId,
            procurementCommandId: input.procurementCommandId,
            performedById: input.actor.id,
            performedByNameSnapshot: input.actor.name.trim(),
            companyId: input.companyId,
        },
    });

    // Keep the service result compatible with the older inventory callers
    // (`movementId`, `itemId`, and `version`) while also returning the exact
    // immutable projection persisted in stock_movements.  Work-order command
    // guards compare this projection with the canonical row at completion;
    // returning only a delta summary would make a valid command unverifiable.
    const canonicalMovement = {
        id: movement.id as string,
        type: input.direction === 'OUT' ? StockMovementType.OUT : StockMovementType.IN,
        quantity: decimalToString(quantity),
        reason: persistedReason,
        inventoryItemId: input.itemId,
        inventoryCommandId: input.inventoryCommandId ?? null,
        workOrderId: input.parent.workOrderId ?? null,
        maintenanceRecordId: input.parent.maintenanceRecordId ?? null,
        performedById: input.actor.id,
        performedByNameSnapshot: input.actor.name.trim(),
        companyId: input.companyId,
    } as const;

    return {
        ...canonicalMovement,
        movementId: movement.id,
        itemId: input.itemId,
        facilityId: input.facilityId,
        previousStock: decimalToString(currentStock),
        newStock: decimalToString(newStock),
        version: input.expectedVersion + 1,
    };
}
const requireAdmin = (actor: FacilityScopeUser) => {
    if (!isTenantAdmin(actor.role)) fail(403, 'INSUFFICIENT_ROLE', 'Administrator role is required');
};
const normalizeReason = (reason?: string): string | null => {
    const value = reason?.trim();
    return value ? value : null;
};
const normalizePartNumber = (partNumber?: string | null): string | null | undefined => {
    if (partNumber === undefined) return undefined;
    const value = partNumber?.trim();
    return value ? value : null;
};
const isP2002 = (error: unknown): boolean => Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');
const isMappingConstraintError = (error: unknown): boolean => {
    const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
    return code !== undefined && ['P2002', 'P2003', 'P2004', 'P2010', 'P2034'].includes(code);
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const assertExactFields = (value: object, allowed: ReadonlySet<string>): void => {
    if (Object.keys(value).some((field) => !allowed.has(field))) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory command contains unsupported fields');
    }
};

function hashPayload(payload: Record<string, unknown>): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function validateActorAndIntegers(actor: InventoryActor, expectedVersion: number): void {
    requireAdmin(actor);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion > INT_MAX) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'expectedVersion is out of range');
    }
    if (expectedVersion === INT_MAX) {
        fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory item version is exhausted');
    }
}

function assertCatalogString(
    value: unknown,
    field: string,
    max: number,
    options: { nullable?: boolean; nonEmpty?: boolean } = {},
): void {
    if (value === undefined || (value === null && options.nullable)) return;
    if (typeof value !== 'string') throw new InventoryServiceError(400, 'INVALID_INVENTORY_COMMAND', `${field} must be a string`);
    const trimmed = value.trim();
    if (options.nonEmpty && trimmed.length === 0) fail(400, 'INVALID_INVENTORY_COMMAND', `${field} cannot be empty`);
    if (trimmed.length > max) fail(400, 'INVALID_INVENTORY_COMMAND', `${field} is too long`);
}

function validateCatalogInput(input: CreateInventoryItemInput | UpdateInventoryItemInput, create: boolean): void {
    assertCatalogString(input.name, 'name', 255, { nonEmpty: true });
    if (create && typeof input.name !== 'string') fail(400, 'INVALID_INVENTORY_COMMAND', 'name is required');
    assertCatalogString(input.partNumber, 'partNumber', 100, { nullable: true });
    assertCatalogString(input.description, 'description', 1000, { nullable: true });
    assertCatalogString(input.unit, 'unit', 50, { nonEmpty: true });
    assertCatalogString(input.location, 'location', 255, { nullable: true });
    if (input.minimumStock !== undefined) {
        try {
            parseStockDecimalString(input.minimumStock);
        } catch {
            fail(400, 'INVALID_INVENTORY_COMMAND', 'minimumStock is out of range');
        }
    }
}

type LockedSupplier = { id: string; name: string };

async function lockActiveSupplier(
    tx: any,
    supplierId: string,
    companyId: string,
    mode: 'ASSOCIATION' | 'DELETION',
): Promise<LockedSupplier | null> {
    const rows = mode === 'ASSOCIATION'
        ? await tx.$queryRaw(Prisma.sql`
            SELECT "id", "name"
            FROM "suppliers"
            WHERE "id" = ${supplierId}
              AND "companyId" = ${companyId}
              AND "deletedAt" IS NULL
            FOR KEY SHARE
        `) as LockedSupplier[]
        : await tx.$queryRaw(Prisma.sql`
            SELECT "id", "name"
            FROM "suppliers"
            WHERE "id" = ${supplierId}
              AND "companyId" = ${companyId}
              AND "deletedAt" IS NULL
            FOR UPDATE
        `) as LockedSupplier[];
    return rows[0] ?? null;
}

async function lockActiveSupplierForAssociation(
    tx: any,
    supplierId: string,
    companyId: string,
): Promise<LockedSupplier | null> {
    return lockActiveSupplier(tx, supplierId, companyId, 'ASSOCIATION');
}

async function lockActiveSupplierForDeletion(
    tx: any,
    supplierId: string,
    companyId: string,
): Promise<LockedSupplier | null> {
    return lockActiveSupplier(tx, supplierId, companyId, 'DELETION');
}

async function validateSupplier(
    tx: any,
    supplierId: string | null | undefined,
    companyId: string,
) {
    if (supplierId === undefined) return undefined;
    if (supplierId === null) return null;
    const supplier = await lockActiveSupplierForAssociation(tx, supplierId, companyId);
    if (!supplier) fail(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
    return supplier;
}

async function requireActiveFacility(tx: any, facilityId: string) {
    const facility = await tx.facility.findFirst({
        where: { id: facilityId, deletedAt: null, isActive: true },
        select: { id: true },
    });
    if (!facility) fail(403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility');
}

function canonicalMinimumStock(value: DecimalInput | undefined): DecimalString {
    try {
        return parseStockDecimalString(value === undefined ? '0' : value);
    } catch {
        return fail(400, 'INVALID_INVENTORY_COMMAND', 'minimumStock is out of range');
    }
}

async function findAuthorizedOperationalItem(db: TenantPrismaClient, itemId: string, actor: FacilityScopeUser) {
    const facilityIds = await getAccessibleFacilityIds(db, actor);
    const item = await db.inventoryItem.findFirst({
        where: {
            id: itemId,
            deletedAt: null,
            facilityId: { not: null, ...(facilityIds === null ? {} : { in: facilityIds }) },
            facility: { deletedAt: null, isActive: true },
        },
        select: { id: true, name: true, currentStock: true, minimumStock: true, version: true, facilityId: true },
    });
    if (!item?.facilityId) {
        if (isTenantAdmin(actor.role)) {
            const legacy = await db.inventoryItem.findFirst({
                where: { id: itemId, deletedAt: null, facilityId: null }, select: { id: true },
            });
            if (legacy) fail(409, 'INVENTORY_FACILITY_UNASSIGNED', 'Inventory item must be assigned to a facility first');
        }
        fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
    }
    return item as typeof item & { facilityId: string };
}

async function findAdminCatalogItem(db: TenantPrismaClient, itemId: string, actor: FacilityScopeUser) {
    requireAdmin(actor);
    const item = await db.inventoryItem.findFirst({ where: { id: itemId, deletedAt: null } });
    if (!item) throw new InventoryServiceError(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
    if (item.facilityId) {
        const active = await db.facility.findFirst({ where: { id: item.facilityId, deletedAt: null, isActive: true }, select: { id: true } });
        if (!active) fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
    }
    return item;
}

function commandPayload(actor: InventoryActor, itemId: string, input: InventoryAdjustmentCommand) {
    return {
        companyId: actor.companyId,
        actorId: actor.id,
        itemId,
        type: input.type,
        quantity: input.type === 'COUNT_CORRECTION' ? null : input.quantity,
        newQuantity: input.type === 'COUNT_CORRECTION' ? input.newQuantity : null,
        reason: normalizeReason(input.reason),
        expectedVersion: input.expectedVersion,
        idempotencyKey: input.idempotencyKey.toLowerCase(),
    };
}

function mappingPayload(actor: InventoryActor, itemId: string, input: AssignInventoryFacilityInput) {
    return {
        companyId: actor.companyId, actorId: actor.id, itemId, type: 'ASSIGN_FACILITY',
        facilityId: input.facilityId, reason: normalizeReason(input.reason),
        expectedVersion: input.expectedVersion, idempotencyKey: input.idempotencyKey.toLowerCase(),
    };
}

function normalizeLegacyDecimal(value: unknown): DecimalString | null {
    try {
        if (typeof value !== 'number' && typeof value !== 'string') return null;
        const decimal = new Prisma.Decimal(value);
        if (!decimal.isFinite() || decimal.isNegative() || decimal.decimalPlaces() > 3 || decimal.greaterThan(DECIMAL_MAX)) return null;
        return decimalToString(decimal);
    } catch {
        return null;
    }
}

function replayCompleted(
    command: any,
    actor: InventoryActor,
    hash: string,
    expected: { kind: 'ADJUSTMENT' | 'ASSIGN_FACILITY'; commandKind: InventoryCommandKind; itemId: string; facilityId: string },
): InventoryCommandResult {
    if (command.actorId !== actor.id || command.payloadHash !== hash || command.status !== InventoryCommandStatus.COMPLETED || !command.result) {
        fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency key was already used for another command');
    }
    const result = command.result;
    const exactKeys = ['kind', 'commandId', 'movementId', 'itemId', 'facilityId', 'previousStock', 'newStock', 'version', 'replayed'];
    const validObject = typeof result === 'object' && result !== null && !Array.isArray(result)
        && Object.keys(result).length === exactKeys.length
        && exactKeys.every((key) => Object.prototype.hasOwnProperty.call(result, key));
    const movementValid = expected.kind === 'ADJUSTMENT'
        ? typeof result?.movementId === 'string' && result.movementId.length > 0
        : result?.movementId === null;
    const previousStock = normalizeLegacyDecimal(result?.previousStock);
    const newStock = normalizeLegacyDecimal(result?.newStock);
    const contextValid = typeof command.id === 'string' && command.kind === expected.commandKind
        && result?.kind === expected.kind && result?.commandId === command.id
        && result?.itemId === expected.itemId && result?.facilityId === expected.facilityId
        && movementValid && result?.replayed === false
        && previousStock !== null && newStock !== null
        && Number.isSafeInteger(result?.version) && result.version >= 1 && result.version <= INT_MAX;
    const mappingContextValid = expected.kind !== 'ASSIGN_FACILITY'
        || (command.mappingItemId === expected.itemId && command.mappingFacilityId === expected.facilityId);
    if (!validObject || !contextValid || !mappingContextValid) {
        fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Stored idempotency result failed integrity validation');
    }
    return { ...result, previousStock, newStock, replayed: true } as InventoryCommandResult;
}

export async function createInventoryItem(db: TenantPrismaClient, input: CreateInventoryItemInput, actor: InventoryActor) {
    requireAdmin(actor);
    assertExactFields(input, new Set(['name', 'partNumber', 'description', 'unit', 'minimumStock', 'location', 'supplierId', 'facilityId']));
    validateCatalogInput(input, true);
    if ('currentStock' in input) fail(400, 'INVALID_INVENTORY_COMMAND', 'Opening stock must be recorded with RESTOCK');
    try {
        return await db.$transaction(async (tx: any) => {
            await requireActiveFacility(tx, input.facilityId);
            const supplier = await validateSupplier(tx, input.supplierId, actor.companyId);
            const item = await tx.inventoryItem.create({
                data: {
                    name: input.name.trim(), partNumber: normalizePartNumber(input.partNumber),
                    description: input.description, unit: input.unit?.trim() || 'adet', currentStock: new Prisma.Decimal(0),
                    minimumStock: toPrismaDecimal(canonicalMinimumStock(input.minimumStock)), location: input.location,
                    supplierId: supplier?.id ?? null, supplierNameSnapshot: supplier?.name ?? null,
                    facilityId: input.facilityId, companyId: actor.companyId,
                },
            });
            return { ...item, supplier: supplier ? { id: supplier.id, name: supplier.name } : null };
        });
    } catch (error) {
        if (error instanceof InventoryServiceError) throw error;
        if (isP2002(error)) fail(409, 'PART_NUMBER_CONFLICT', 'Part number already exists in this facility');
        throw error;
    }
}

export async function updateInventoryItem(db: TenantPrismaClient, itemId: string, input: UpdateInventoryItemInput, actor: InventoryActor) {
    validateActorAndIntegers(actor, input.expectedVersion);
    assertExactFields(input, new Set(['name', 'partNumber', 'description', 'unit', 'minimumStock', 'location', 'supplierId', 'expectedVersion']));
    validateCatalogInput(input, false);
    const catalogFields = Object.keys(input).filter((field) => field !== 'expectedVersion');
    if (catalogFields.length === 0) fail(400, 'INVALID_INVENTORY_COMMAND', 'At least one catalog field is required');
    const existing = await findAdminCatalogItem(db, itemId, actor);
    try {
        return await db.$transaction(async (tx: any) => {
            const supplier = await validateSupplier(tx, input.supplierId, actor.companyId);
            const data: Record<string, unknown> = {};
            for (const field of ['name', 'description', 'unit', 'minimumStock', 'location'] as const) {
                if (input[field] !== undefined) data[field] = typeof input[field] === 'string' ? input[field]!.trim() : input[field];
            }
            if (input.partNumber !== undefined) data.partNumber = normalizePartNumber(input.partNumber);
            if (input.supplierId !== undefined) {
                data.supplierId = supplier?.id ?? null;
                data.supplierNameSnapshot = supplier?.name ?? null;
            }
            if (Object.entries(data).every(([field, value]) => (existing as any)[field] === value)) {
                fail(400, 'INVALID_INVENTORY_COMMAND', 'Catalog update does not change any value');
            }
            data.version = { increment: 1 };
            const updated = await tx.inventoryItem.updateMany({
                where: { id: itemId, deletedAt: null, version: { equals: input.expectedVersion, lt: INT_MAX } },
                data,
            });
            if (updated.count !== 1) fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory item was modified; refresh and retry');
            const item = await tx.inventoryItem.findFirst({ where: { id: itemId, deletedAt: null } });
            if (!item) fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
            const linkedSupplier = item.supplierId
                ? await tx.supplier.findFirst({ where: { id: item.supplierId, deletedAt: null }, select: { id: true, name: true } })
                : null;
            return { ...item, supplier: linkedSupplier };
        });
    } catch (error) {
        if (error instanceof InventoryServiceError) throw error;
        if (isP2002(error)) fail(409, 'PART_NUMBER_CONFLICT', 'Part number already exists in this facility');
        throw error;
    }
}

export async function deleteSupplierWithInventoryCleanup(
    db: TenantPrismaClient,
    supplierId: string,
    actor: FacilityScopeUser,
) {
    requireAdmin(actor);
    return db.$transaction(async (tx: any) => {
        const lockedSupplier = await lockActiveSupplierForDeletion(tx, supplierId, actor.companyId);
        if (!lockedSupplier) {
            throw new InventoryServiceError(404, 'SUPPLIER_NOT_FOUND', 'Supplier not found');
        }
        const existing = lockedSupplier;

        await tx.inventoryItem.updateMany({
            where: {
                companyId: actor.companyId,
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
        return { id: existing.id };
    });
}

export async function deleteInventoryItem(db: TenantPrismaClient, itemId: string, expectedVersion: number, actor: InventoryActor) {
    validateActorAndIntegers(actor, expectedVersion);
    await findAdminCatalogItem(db, itemId, actor);
    return db.$transaction(async (tx: any) => {
        const bomCount = await tx.billOfMaterial.count({ where: { inventoryItemId: itemId } });
        if (bomCount > 0) fail(409, 'INVENTORY_ITEM_IN_USE', 'Inventory item is referenced by a bill of materials');
        const updated = await tx.inventoryItem.updateMany({
            where: { id: itemId, deletedAt: null, version: { equals: expectedVersion, lt: INT_MAX } },
            data: { deletedAt: new Date(), version: { increment: 1 } },
        });
        if (updated.count !== 1) fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory item was modified; refresh and retry');
        return { id: itemId, version: expectedVersion + 1 };
    });
}

export async function recordInventoryAdjustment(
    db: TenantPrismaClient,
    itemId: string,
    input: InventoryAdjustmentCommand,
    actor: InventoryActor,
): Promise<InventoryCommandResult> {
    validateActorAndIntegers(actor, input.expectedVersion);
    if (!['RESTOCK', 'REMOVE', 'COUNT_CORRECTION'].includes(input.type)) {
        fail(400, 'UNSUPPORTED_INVENTORY_OPERATION', 'This inventory operation is not supported');
    }
    const commandFields = new Set([
        'type', input.type === 'COUNT_CORRECTION' ? 'newQuantity' : 'quantity',
        'reason', 'expectedVersion', 'idempotencyKey',
    ]);
    assertExactFields(input, commandFields);
    if (typeof input.idempotencyKey !== 'string' || !UUID_PATTERN.test(input.idempotencyKey)) fail(400, 'INVALID_INVENTORY_COMMAND', 'idempotencyKey must be a UUID');
    if (input.reason !== undefined && typeof input.reason !== 'string') {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'reason is invalid');
    }
    const reason = normalizeReason(input.reason);
    if ((input.type === 'REMOVE' || input.type === 'COUNT_CORRECTION') && !reason) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'A reason is required for this operation');
    }
    if (input.reason !== undefined && input.reason.trim().length > 1000) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'reason is invalid');
    }
    const amount = input.type === 'COUNT_CORRECTION' ? input.newQuantity : input.quantity;
    let canonicalAmount: DecimalString = '0' as DecimalString;
    try {
        canonicalAmount = input.type === 'COUNT_CORRECTION'
            ? parseStockDecimalString(amount)
            : parseQuantityDecimalString(amount);
    } catch {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Inventory quantity is out of range');
    }
    const amountDecimal = toPrismaDecimal(canonicalAmount);
    const authorized = await findAuthorizedOperationalItem(db, itemId, actor);
    const idempotencyKey = input.idempotencyKey.toLowerCase();
    const normalized = commandPayload(actor, itemId, input);
    const payloadHash = hashPayload(normalized);
    const existing = await db.inventoryCommand.findFirst({ where: { idempotencyKey } });
    if (existing) return replayCompleted(existing, actor, payloadHash, {
        kind: 'ADJUSTMENT', commandKind: input.type as InventoryCommandKind, itemId, facilityId: authorized.facilityId,
    });
    if (authorized.version !== input.expectedVersion) {
        fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory stock was modified; refresh and retry');
    }
    if (authorized.version === INT_MAX) fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory item version is exhausted');
    const newStock = input.type === 'COUNT_CORRECTION'
        ? amountDecimal
        : input.type === 'RESTOCK' ? authorized.currentStock.plus(amountDecimal) : authorized.currentStock.minus(amountDecimal);
    if (newStock.lessThan(0) || newStock.greaterThan(DECIMAL_MAX)) {
        fail(input.type === 'REMOVE' ? 409 : 400, input.type === 'REMOVE' ? 'INSUFFICIENT_STOCK' : 'INVALID_INVENTORY_COMMAND', 'Resulting stock is out of range');
    }
    if (input.type === 'COUNT_CORRECTION' && newStock.equals(authorized.currentStock)) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Count correction must change stock');
    }
    try {
        return await db.$transaction(async (tx: any) => {
            const current = await tx.inventoryItem.findFirst({
                where: { id: itemId, deletedAt: null, facilityId: authorized.facilityId, facility: { isActive: true, deletedAt: null } },
                select: { id: true, name: true, currentStock: true, minimumStock: true, version: true, facilityId: true },
            });
            if (!current?.facilityId) fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item not found');
            const command = await tx.inventoryCommand.create({
                data: {
                    idempotencyKey, kind: input.type as InventoryCommandKind,
                    payloadHash, status: InventoryCommandStatus.PENDING, actorId: actor.id,
                    actorNameSnapshot: actor.name, companyId: actor.companyId,
                },
            });
            const txNewStock = input.type === 'COUNT_CORRECTION' ? amountDecimal
                : input.type === 'RESTOCK' ? current.currentStock.plus(amountDecimal) : current.currentStock.minus(amountDecimal);
            if (input.type === 'COUNT_CORRECTION' && txNewStock.equals(current.currentStock)) fail(400, 'INVALID_INVENTORY_COMMAND', 'Count correction must change stock');
            const where: any = {
                id: itemId, facilityId: current.facilityId, deletedAt: null,
                version: { equals: input.expectedVersion, lt: INT_MAX },
            };
            if (input.type === 'REMOVE') where.currentStock = { gte: amountDecimal };
            if (input.type === 'RESTOCK') where.currentStock = { lte: DECIMAL_MAX.minus(amountDecimal) };
            const updated = await tx.inventoryItem.updateMany({
                where, data: { currentStock: txNewStock, version: { increment: 1 } },
            });
            if (updated.count !== 1) {
                if (input.type === 'REMOVE' && current.currentStock.lessThan(amountDecimal)) fail(409, 'INSUFFICIENT_STOCK', 'Insufficient stock');
                fail(409, 'INVENTORY_VERSION_CONFLICT', 'Inventory stock was modified; refresh and retry');
            }
            const delta = txNewStock.minus(current.currentStock);
            const movement = await tx.stockMovement.create({
                data: {
                    type: input.type === 'RESTOCK' ? StockMovementType.IN : input.type === 'REMOVE' ? StockMovementType.OUT : StockMovementType.ADJUSTMENT,
                    source: StockMovementSource.ADJUSTMENT,
                    quantity: input.type === 'COUNT_CORRECTION' ? delta : amountDecimal,
                    previousStock: current.currentStock, newStock: txNewStock, reason: normalizeReason(input.reason),
                    inventoryItemId: itemId, facilityId: current.facilityId, inventoryCommandId: command.id,
                    performedById: actor.id, performedByNameSnapshot: actor.name, companyId: actor.companyId,
                },
            });
            await tx.activityLog.create({
                data: {
                    action: LogAction.UPDATE, entityType: 'InventoryItem', entityId: itemId,
                    description: `Inventory ${input.type.toLowerCase()} command completed`,
                    metadata: { commandId: command.id, facilityId: current.facilityId, previousStock: current.currentStock, newStock: txNewStock },
                    userId: actor.id, userNameSnapshot: actor.name, companyId: actor.companyId,
                },
            });
            if (current.currentStock.greaterThan(current.minimumStock) && txNewStock.lessThanOrEqualTo(current.minimumStock)) {
                const admins = await tx.user.findMany({
                    where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] }, isActive: true, deletedAt: null }, select: { id: true },
                });
                if (admins.length) await tx.notification.createMany({
                    data: admins.map(({ id }: { id: string }) => ({
                        type: NotificationType.LOW_STOCK, title: 'Low Stock Warning',
                        message: `${current.name} stock is at ${txNewStock} (minimum ${current.minimumStock})`,
                        metadata: {
                            inventoryItemId: itemId, facilityId: current.facilityId, commandId: command.id,
                            i18nKey: 'notifications.events.lowStock',
                            i18nParams: { item: current.name, stock: decimalToString(txNewStock), minimum: decimalToString(current.minimumStock) },
                        },
                        userId: id, companyId: actor.companyId,
                    })),
                });
            }
            const result: InventoryCommandResult = {
                kind: 'ADJUSTMENT', commandId: command.id, movementId: movement.id, itemId,
                facilityId: current.facilityId, previousStock: decimalToString(current.currentStock), newStock: decimalToString(txNewStock),
                version: input.expectedVersion + 1, replayed: false,
            };
            await tx.inventoryCommand.update({
                where: { id: command.id }, data: { status: InventoryCommandStatus.COMPLETED, result, completedAt: new Date() },
            });
            return result;
        });
    } catch (error) {
        if (error instanceof InventoryServiceError) throw error;
        if (isP2002(error)) {
            await findAuthorizedOperationalItem(db, itemId, actor);
            const winner = await db.inventoryCommand.findFirst({ where: { idempotencyKey } });
            if (winner) return replayCompleted(winner, actor, payloadHash, {
                kind: 'ADJUSTMENT', commandKind: input.type as InventoryCommandKind, itemId, facilityId: authorized.facilityId,
            });
        }
        throw error;
    }
}

export async function assignLegacyInventoryFacility(
    db: TenantPrismaClient,
    itemId: string,
    input: AssignInventoryFacilityInput,
    actor: InventoryActor,
): Promise<InventoryCommandResult> {
    validateActorAndIntegers(actor, input.expectedVersion);
    assertExactFields(input, new Set(['facilityId', 'expectedVersion', 'idempotencyKey', 'reason']));
    if (typeof input.idempotencyKey !== 'string' || !UUID_PATTERN.test(input.idempotencyKey) || typeof input.reason !== 'string'
        || input.reason.trim().length === 0 || input.reason.trim().length > 1000) {
        fail(400, 'INVALID_INVENTORY_COMMAND', 'Legacy mapping command is invalid');
    }
    const payloadHash = hashPayload(mappingPayload(actor, itemId, input));
    const idempotencyKey = input.idempotencyKey.toLowerCase();
    const item = await findAdminCatalogItem(db, itemId, actor);
    const stored = await db.inventoryCommand.findFirst({ where: { idempotencyKey } });
    if (stored) {
        await requireActiveFacility(db, input.facilityId);
        return replayCompleted(stored, actor, payloadHash, {
            kind: 'ASSIGN_FACILITY', commandKind: InventoryCommandKind.ASSIGN_FACILITY, itemId, facilityId: input.facilityId,
        });
    }
    if (item.facilityId !== null) fail(409, 'INVENTORY_FACILITY_IMMUTABLE', 'Inventory facility is already assigned');
    await requireActiveFacility(db, input.facilityId);
    const boms = await db.billOfMaterial.findMany({
        where: { inventoryItemId: itemId }, select: { part: { select: { system: { select: { facilityId: true } } } } },
    });
    if (boms.some((bom: any) => bom.part.system.facilityId !== input.facilityId)) {
        fail(409, 'LEGACY_INVENTORY_MAPPING_CONFLICT', 'Bill of materials belongs to another facility');
    }
    const movements = await db.stockMovement.findMany({ where: { inventoryItemId: itemId }, select: { facilityId: true } });
    if (movements.some((movement: any) => movement.facilityId && movement.facilityId !== input.facilityId)) {
        fail(409, 'LEGACY_INVENTORY_MAPPING_CONFLICT', 'Movement history belongs to another facility');
    }
    try {
        return await db.$transaction(async (tx: any) => {
            const command = await tx.inventoryCommand.create({
                data: {
                    idempotencyKey, kind: InventoryCommandKind.ASSIGN_FACILITY,
                    payloadHash, status: InventoryCommandStatus.PENDING, actorId: actor.id,
                    actorNameSnapshot: actor.name, mappingItemId: itemId, mappingFacilityId: input.facilityId,
                    companyId: actor.companyId,
                },
            });
            await tx.$queryRaw(Prisma.sql`SELECT set_config('neryth.inventory_mapping_command_id', ${command.id}, true)`);
            const updated = await tx.inventoryItem.updateMany({
                where: { id: itemId, facilityId: null, deletedAt: null, version: { equals: input.expectedVersion, lt: INT_MAX } },
                data: { facilityId: input.facilityId, version: { increment: 1 } },
            });
            if (updated.count !== 1) fail(409, 'LEGACY_INVENTORY_MAPPING_CONFLICT', 'Legacy inventory mapping lost a concurrent race');
            await tx.stockMovement.updateMany({
                where: { inventoryItemId: itemId, facilityId: null }, data: { facilityId: input.facilityId },
            });
            await tx.activityLog.create({
                data: {
                    action: LogAction.UPDATE, entityType: 'InventoryItem', entityId: itemId,
                    description: 'Legacy inventory facility assigned',
                    metadata: { commandId: command.id, facilityId: input.facilityId, reason: input.reason.trim() },
                    userId: actor.id, userNameSnapshot: actor.name, companyId: actor.companyId,
                },
            });
            const result: InventoryCommandResult = {
                kind: 'ASSIGN_FACILITY', commandId: command.id, movementId: null, itemId,
                facilityId: input.facilityId, previousStock: decimalToString(item.currentStock), newStock: decimalToString(item.currentStock),
                version: input.expectedVersion + 1, replayed: false,
            };
            await tx.inventoryCommand.update({
                where: { id: command.id }, data: { status: InventoryCommandStatus.COMPLETED, result, completedAt: new Date() },
            });
            return result;
        });
    } catch (error) {
        if (error instanceof InventoryServiceError) throw error;
        if (isP2002(error)) {
            const replayItem = await findAdminCatalogItem(db, itemId, actor);
            await requireActiveFacility(db, input.facilityId);
            if (replayItem.facilityId !== input.facilityId) {
                fail(409, 'LEGACY_INVENTORY_MAPPING_CONFLICT', 'Legacy inventory mapping winner has a different facility');
            }
            const winner = await db.inventoryCommand.findFirst({ where: { idempotencyKey } });
            if (winner) return replayCompleted(winner, actor, payloadHash, {
                kind: 'ASSIGN_FACILITY', commandKind: InventoryCommandKind.ASSIGN_FACILITY, itemId, facilityId: input.facilityId,
            });
        }
        if (isMappingConstraintError(error)) {
            fail(409, 'LEGACY_INVENTORY_MAPPING_CONFLICT', 'Legacy inventory mapping conflicted with another write');
        }
        throw error;
    }
}
