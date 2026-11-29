import { createHash } from 'node:crypto';
import {
    InventoryCommandKind,
    InventoryCommandStatus,
    NotificationType,
    UserRole,
    WorkOrderStatus,
} from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
    decimalToString,
    parseQuantityDecimalString,
    toPrismaDecimal,
    type DecimalString,
} from '../lib/decimalString';
import {
    applyLinkedStockDelta,
    InventoryServiceError,
} from './inventoryService';

const MAX_BATCH_ITEMS = 50;
const MAX_REASON_LENGTH = 1000;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const DEFAULT_BOM_APPLY_REASON = 'Planned BOM consumption';

export type MaterialActor = {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
};

export type ConsumeMaterialItem = {
    inventoryItemId: string;
    quantity: DecimalString;
    expectedVersion: number;
};

export type ConsumeMaterialsInput = {
    items: ConsumeMaterialItem[];
    idempotencyKey: string;
    reason?: string;
};

export type ApplyBomInput = {
    idempotencyKey: string;
    reason?: string;
};

type WorkOrderMaterialCommandOptions = {
    commandSource?: 'BOM_APPLY';
    expectedPartId?: string;
};

export type ReturnMaterialInput = {
    inventoryItemId: string;
    quantity: DecimalString;
    lineExpectedVersion: number;
    inventoryExpectedVersion: number;
    idempotencyKey: string;
    reason: string;
};

export class WorkOrderMaterialError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = 'WorkOrderMaterialError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

const fail = (status: number, code: string, message: string): never => {
    throw new WorkOrderMaterialError(status, code, message);
};

const isTenantAdmin = (role: UserRole): boolean =>
    role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;

const isManagerOrAbove = (role: UserRole): boolean =>
    role === UserRole.MANAGER || isTenantAdmin(role);

const isP2002 = (error: unknown): boolean =>
    Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');

function ensurePositiveInt(value: unknown, field: string): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 2_147_483_647) {
        fail(400, 'INVALID_MATERIAL_COMMAND', `${field} must be a positive integer`);
    }
    return value as number;
}

function ensureDecimalQuantity(value: unknown, field: string): DecimalString {
    try {
        return parseQuantityDecimalString(value);
    } catch {
        return fail(400, 'INVALID_MATERIAL_COMMAND', `${field} must be a canonical decimal quantity`);
    }
}

function ensureVersion(value: unknown, field: string): number {
    return ensurePositiveInt(value, field);
}

function ensureIdempotencyKey(value: unknown): string {
    const stringValue = typeof value === 'string'
        ? value
        : fail(400, 'INVALID_MATERIAL_COMMAND', 'idempotencyKey must be 8-128 safe characters');
    const trimmed = stringValue.trim();
    if (!IDEMPOTENCY_KEY_PATTERN.test(trimmed)) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'idempotencyKey must be 8-128 safe characters');
    }
    return trimmed.toLowerCase();
}

function ensureReason(value: unknown, required: boolean): string {
    if (value === undefined || value === null) {
        if (required) fail(400, 'INVALID_MATERIAL_COMMAND', 'reason is required');
        return 'Work-order material movement';
    }
    const stringValue = typeof value === 'string'
        ? value
        : fail(400, 'INVALID_MATERIAL_COMMAND', 'reason is invalid');
    const trimmed = stringValue.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_REASON_LENGTH) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'reason is invalid');
    }
    return trimmed;
}

function assertExactFields(value: Record<string, unknown>, allowed: ReadonlySet<string>): void {
    if (Object.keys(value).some((key) => !allowed.has(key))) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'Request contains unsupported fields');
    }
}

function normalizeConsumeInput(input: unknown): Required<ConsumeMaterialsInput> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'Request body must be an object');
    }
    const body = input as Record<string, unknown>;
    assertExactFields(body, new Set(['items', 'idempotencyKey', 'reason']));
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_BATCH_ITEMS) {
        fail(400, 'INVALID_MATERIAL_COMMAND', `items must contain 1-${MAX_BATCH_ITEMS} entries`);
    }
    const rawItems = body.items as unknown[];
    const items = rawItems.map((raw: unknown, index: number) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            fail(400, 'INVALID_MATERIAL_COMMAND', `items[${index}] is invalid`);
        }
        const item = raw as Record<string, unknown>;
        assertExactFields(item, new Set(['inventoryItemId', 'quantity', 'expectedVersion']));
        const rawInventoryItemId = item.inventoryItemId;
        const inventoryItemIdValue = typeof rawInventoryItemId === 'string'
            ? rawInventoryItemId
            : fail(400, 'INVALID_MATERIAL_COMMAND', `items[${index}].inventoryItemId is invalid`);
        const inventoryItemId = inventoryItemIdValue.trim();
        if (!inventoryItemId) fail(400, 'INVALID_MATERIAL_COMMAND', `items[${index}].inventoryItemId is invalid`);
        return {
            inventoryItemId,
            quantity: ensureDecimalQuantity(item.quantity, `items[${index}].quantity`),
            expectedVersion: ensureVersion(item.expectedVersion, `items[${index}].expectedVersion`),
        };
    });
    const uniqueIds = new Set(items.map((item) => item.inventoryItemId));
    if (uniqueIds.size !== items.length) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'An inventory item may appear only once per command');
    }
    return {
        items: [...items].sort((a, b) => a.inventoryItemId.localeCompare(b.inventoryItemId)),
        idempotencyKey: ensureIdempotencyKey(body.idempotencyKey),
        reason: ensureReason(body.reason, false),
    };
}

function normalizeReturnInput(input: unknown): ReturnMaterialInput {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'Request body must be an object');
    }
    const body = input as Record<string, unknown>;
    assertExactFields(body, new Set([
        'inventoryItemId',
        'quantity',
        'lineExpectedVersion',
        'inventoryExpectedVersion',
        'idempotencyKey',
        'reason',
    ]));
    const inventoryItemIdValue = typeof body.inventoryItemId === 'string'
        ? body.inventoryItemId
        : fail(400, 'INVALID_MATERIAL_COMMAND', 'inventoryItemId is invalid');
    const inventoryItemId = inventoryItemIdValue.trim();
    if (!inventoryItemId) fail(400, 'INVALID_MATERIAL_COMMAND', 'inventoryItemId is invalid');
    return {
        inventoryItemId,
        quantity: ensureDecimalQuantity(body.quantity, 'quantity'),
        lineExpectedVersion: ensureVersion(body.lineExpectedVersion, 'lineExpectedVersion'),
        inventoryExpectedVersion: ensureVersion(body.inventoryExpectedVersion, 'inventoryExpectedVersion'),
        idempotencyKey: ensureIdempotencyKey(body.idempotencyKey),
        reason: ensureReason(body.reason, true),
    };
}

function normalizeApplyBomInput(input: unknown): Required<ApplyBomInput> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        fail(400, 'INVALID_MATERIAL_COMMAND', 'Request body must be an object');
    }
    const body = input as Record<string, unknown>;
    assertExactFields(body, new Set(['idempotencyKey', 'reason']));
    return {
        idempotencyKey: ensureIdempotencyKey(body.idempotencyKey),
        reason: body.reason === undefined || body.reason === null
            ? DEFAULT_BOM_APPLY_REASON
            : ensureReason(body.reason, false),
    };
}

function stableHash(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function loadWorkOrder(db: TenantPrismaClient, workOrderId: string, actor: MaterialActor) {
    const workOrder = await db.workOrder.findFirst({
        where: {
            id: workOrderId,
            deletedAt: null,
            facility: { deletedAt: null, isActive: true },
        },
        select: {
            id: true,
            companyId: true,
            facilityId: true,
            partId: true,
            status: true,
            assignedToId: true,
            title: true,
        },
    });
    if (!workOrder) throw new WorkOrderMaterialError(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found');
    const facilityId = workOrder.facilityId;
    if (!facilityId) throw new WorkOrderMaterialError(422, 'WORK_ORDER_FACILITY_REQUIRED', 'Work order must belong to a facility');
    if (workOrder.companyId !== actor.companyId) throw new WorkOrderMaterialError(403, 'WORK_ORDER_FORBIDDEN', 'No access to this work order');

    if (!isTenantAdmin(actor.role)) {
        const assignment = await db.facilityAssignment.findFirst({
            where: {
                userId: actor.id,
                facilityId,
                facility: { deletedAt: null, isActive: true },
            },
            select: { id: true },
        });
        if (!assignment) fail(403, 'FACILITY_FORBIDDEN', 'No access to this facility');
    }
    return { ...workOrder, facilityId };
}

type ActiveBomPart = { id: string; system: { facilityId: string } };

async function loadActiveBomPart(
    db: TenantPrismaClient,
    workOrder: { companyId: string; facilityId: string; partId?: string | null },
): Promise<ActiveBomPart> {
    const partId = workOrder.partId;
    if (!partId) {
        fail(422, 'WORK_ORDER_PART_REQUIRED', 'A work order part is required to apply a BOM');
    }
    const activePartId = partId as string;

    const part = await db.part.findFirst({
        where: {
            id: activePartId,
            companyId: workOrder.companyId,
            deletedAt: null,
            system: {
                companyId: workOrder.companyId,
                facilityId: workOrder.facilityId,
                deletedAt: null,
                facility: {
                    id: workOrder.facilityId,
                    companyId: workOrder.companyId,
                    deletedAt: null,
                    isActive: true,
                },
            },
        },
        select: { id: true, system: { select: { facilityId: true } } },
    }) as { id: string; system: { facilityId: string } } | null;
    if (!part) {
        throw new WorkOrderMaterialError(404, 'BOM_PARENT_NOT_FOUND', 'The work-order part is not active in its facility');
    }
    if (part.system.facilityId !== workOrder.facilityId) {
        throw new WorkOrderMaterialError(404, 'BOM_PARENT_NOT_FOUND', 'The work-order part is not active in its facility');
    }
    return part;
}

/**
 * Resolve the work order's operational BOM into the explicit consume payload.
 *
 * BOM rows are intentionally read with strict parent predicates and the
 * inventory scope projected, then checked again in memory. A partially
 * deleted, inactive, foreign, or cross-facility row therefore fails closed
 * instead of silently consuming a subset of the planned materials.
 */
async function buildBomConsumeInput(
    db: TenantPrismaClient,
    workOrder: { id: string; companyId: string; facilityId: string; partId?: string | null },
    input: Required<ApplyBomInput>,
    activePart?: ActiveBomPart,
): Promise<ConsumeMaterialsInput> {
    const part = activePart ?? await loadActiveBomPart(db, workOrder);

    const bomRows = await db.billOfMaterial.findMany({
        where: {
            companyId: workOrder.companyId,
            partId: part.id,
            part: {
                companyId: workOrder.companyId,
                deletedAt: null,
                system: {
                    companyId: workOrder.companyId,
                    facilityId: workOrder.facilityId,
                    deletedAt: null,
                    facility: {
                        id: workOrder.facilityId,
                        companyId: workOrder.companyId,
                        deletedAt: null,
                        isActive: true,
                    },
                },
            },
        },
        include: {
            inventoryItem: {
                select: {
                    id: true,
                    companyId: true,
                    facilityId: true,
                    deletedAt: true,
                    name: true,
                    partNumber: true,
                    unit: true,
                    version: true,
                    facility: { select: { id: true, companyId: true, deletedAt: true, isActive: true } },
                },
            },
        },
        orderBy: { createdAt: 'asc' },
    });

    if (bomRows.length === 0) {
        fail(422, 'BOM_NOT_DEFINED', 'No active BOM materials are defined for this work-order part');
    }

    const items = bomRows.map((row: any, index) => {
        const item = row.inventoryItem;
        if (
            !item
            || item.companyId !== workOrder.companyId
            || item.facilityId !== workOrder.facilityId
            || item.deletedAt !== null
            || !item.facility
            || item.facility.id !== workOrder.facilityId
            || item.facility.companyId !== workOrder.companyId
            || item.facility.deletedAt !== null
            || item.facility.isActive !== true
        ) {
            fail(409, 'BOM_SCOPE_CONFLICT', 'A BOM inventory item is not active in the work-order facility');
        }
        const quantity = ensureDecimalQuantity(decimalToString(row.quantity), `BOM item ${index + 1} quantity`);
        return {
            inventoryItemId: item.id,
            quantity,
            expectedVersion: ensureVersion(item.version, `BOM item ${index + 1} version`),
        };
    });

    return {
        items,
        idempotencyKey: input.idempotencyKey,
        reason: input.reason,
    };
}

function assertCanMutateWorkOrder(
    workOrder: { status: WorkOrderStatus; assignedToId: string | null },
    actor: MaterialActor,
    operation: 'consume' | 'return',
): void {
    if (actor.role === UserRole.VIEWER || actor.role === UserRole.REQUESTER) {
        fail(403, 'MATERIAL_MUTATION_FORBIDDEN', 'This role cannot change work-order materials');
    }
    if (!isManagerOrAbove(actor.role) && workOrder.assignedToId !== actor.id) {
        fail(403, 'MATERIAL_MUTATION_FORBIDDEN', 'Only the assigned technician or a manager may change materials');
    }
    const materialReadyStatuses: WorkOrderStatus[] = [WorkOrderStatus.OPEN, WorkOrderStatus.IN_PROGRESS];
    if (operation === 'consume' && !materialReadyStatuses.includes(workOrder.status)) {
        fail(409, 'WORK_ORDER_NOT_MATERIAL_READY', 'Materials can only be consumed from an open work order');
    }
    // Returns stay allowed after a cancel so unused parts can go back on the shelf.
    if (workOrder.status === WorkOrderStatus.COMPLETED && !isManagerOrAbove(actor.role)) {
        fail(403, 'MATERIAL_MUTATION_FORBIDDEN', 'Only a manager may correct completed work-order materials');
    }
}

/**
 * Revalidate and lock the work-order authorization boundary after the
 * material command transaction starts. The preflight read is intentionally
 * repeated here so an assignment, role, facility, or work-order status change
 * cannot slip between authorization and the stock movement.
 */
async function assertLiveWorkOrderMutationScope(
    tx: any,
    workOrderId: string,
    actor: MaterialActor,
    operation: 'consume' | 'return',
) {
    if (typeof tx?.workOrder?.findFirst !== 'function') return;
    if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actor.id} AND "companyId" = ${actor.companyId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "work_orders" WHERE "id" = ${workOrderId} AND "companyId" = ${actor.companyId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = (SELECT "facilityId" FROM "work_orders" WHERE "id" = ${workOrderId} AND "companyId" = ${actor.companyId}) AND "companyId" = ${actor.companyId} FOR UPDATE`;
        if (!isTenantAdmin(actor.role)) {
            await tx.$queryRaw`SELECT "id" FROM "facility_assignments" WHERE "userId" = ${actor.id} AND "facilityId" = (SELECT "facilityId" FROM "work_orders" WHERE "id" = ${workOrderId} AND "companyId" = ${actor.companyId}) AND "companyId" = ${actor.companyId} FOR UPDATE`;
        }
    }
    if (typeof tx?.user?.findFirst === 'function') {
        const liveActor = await tx.user.findFirst({
            where: { id: actor.id, companyId: actor.companyId, isActive: true, deletedAt: null },
            select: { id: true, role: true },
        });
        if (!liveActor) fail(403, 'MATERIAL_ACTOR_INACTIVE', 'The actor is no longer active');
        if (liveActor.role !== actor.role) fail(403, 'MATERIAL_ACTOR_ROLE_CHANGED', 'The actor role changed; refresh and retry');
    }
    const current = await tx.workOrder.findFirst({
        where: { id: workOrderId, companyId: actor.companyId, deletedAt: null, facility: { deletedAt: null, isActive: true } },
        select: { id: true, companyId: true, facilityId: true, partId: true, status: true, assignedToId: true, title: true },
    });
    if (!current) fail(404, 'WORK_ORDER_NOT_FOUND', 'Work order not found');
    if (!isTenantAdmin(actor.role)) {
        const assignment = await tx.facilityAssignment.findFirst({
            where: { userId: actor.id, facilityId: current.facilityId, facility: { deletedAt: null, isActive: true } },
            select: { id: true },
        });
        if (!assignment) fail(403, 'FACILITY_FORBIDDEN', 'No access to this facility');
    }
    assertCanMutateWorkOrder(current, actor, operation);
    return current;
}

async function getExistingCommand(
    db: TenantPrismaClient,
    actor: MaterialActor,
    workOrderId: string,
    workOrderFacilityId: string,
    idempotencyKey: string,
    payloadHash: string,
    kind: InventoryCommandKind,
) {
    const command = await db.inventoryCommand.findFirst({
        where: { idempotencyKey },
        select: { id: true, actorId: true, kind: true, payloadHash: true, status: true, result: true, workOrderId: true, workOrderFacilityId: true },
    });
    if (!command) return null;
    if (
        command.actorId !== actor.id
        || command.kind !== kind
        || command.payloadHash !== payloadHash
        || command.workOrderId !== workOrderId
        || command.workOrderFacilityId !== workOrderFacilityId
    ) {
        fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency key was already used for another command');
    }
    if (command.status !== InventoryCommandStatus.COMPLETED || !command.result) {
        fail(409, 'MATERIAL_COMMAND_IN_PROGRESS', 'The same material command is still being processed');
    }
    const result = command.result as Record<string, unknown>;
    if (result.commandId !== command.id || result.kind !== kind) {
        fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Stored material command result failed integrity validation');
    }
    return { ...result, replayed: true };
}

/**
 * Check an Apply BOM key before rebuilding the BOM payload. Inventory versions
 * advance when the first command succeeds, so deriving the payload again on a
 * retry would otherwise produce a different hash and turn a safe replay into
 * an idempotency conflict. The persisted command is the source of truth for a
 * completed retry; the active work-order/facility checks still run first.
 */
async function getExistingWorkOrderCommand(
    db: TenantPrismaClient,
    actor: MaterialActor,
    workOrderId: string,
    workOrderFacilityId: string,
    idempotencyKey: string,
) {
    const command = await db.inventoryCommand.findFirst({
        where: { idempotencyKey },
        select: {
            id: true,
            actorId: true,
            kind: true,
            status: true,
            result: true,
            workOrderId: true,
            workOrderFacilityId: true,
        },
    });
    if (!command) return null;
    if (
        command.actorId !== actor.id
        || command.kind !== InventoryCommandKind.WORK_ORDER_CONSUME
        || command.workOrderId !== workOrderId
        || command.workOrderFacilityId !== workOrderFacilityId
    ) {
        fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency key was already used for another command');
    }
    if (command.status !== InventoryCommandStatus.COMPLETED || !command.result) {
        fail(409, 'MATERIAL_COMMAND_IN_PROGRESS', 'The same material command is still being processed');
    }
    const result = command.result as Record<string, unknown>;
    if (
        result.commandId !== command.id
        || result.kind !== InventoryCommandKind.WORK_ORDER_CONSUME
        || result.commandSource !== 'BOM_APPLY'
    ) {
        fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Stored material command result failed integrity validation');
    }
    return { ...result, replayed: true };
}

async function assertBomHasNotBeenApplied(
    db: TenantPrismaClient,
    workOrderId: string,
    facilityId: string,
): Promise<void> {
    const existing = await db.inventoryCommand.findFirst({
        where: {
            workOrderId,
            workOrderFacilityId: facilityId,
            kind: InventoryCommandKind.WORK_ORDER_CONSUME,
            status: InventoryCommandStatus.COMPLETED,
            result: { path: ['commandSource'], equals: 'BOM_APPLY' },
        },
        select: { id: true },
    });
    if (existing) {
        fail(409, 'BOM_ALREADY_APPLIED', 'The work-order BOM has already been applied');
    }
}

async function createCommand(
    tx: any,
    actor: MaterialActor,
    kind: InventoryCommandKind,
    idempotencyKey: string,
    payloadHash: string,
    workOrderId: string,
    workOrderFacilityId: string,
) {
    return tx.inventoryCommand.create({
        data: {
            idempotencyKey,
            kind,
            payloadHash,
            actorId: actor.id,
            actorNameSnapshot: actor.name.trim(),
            companyId: actor.companyId,
            workOrderId,
            workOrderFacilityId,
        },
    });
}

async function notifyLowStock(tx: any, actor: MaterialActor, item: { id: string; name: string; minimumStock: any; facilityId: string }, newStock: any, commandId: string): Promise<void> {
    const admins = await tx.user.findMany({
        where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] }, isActive: true, deletedAt: null },
        select: { id: true },
    });
    if (admins.length === 0) return;
    await tx.notification.createMany({
        data: admins.map(({ id }: { id: string }) => ({
            type: NotificationType.LOW_STOCK,
            title: 'Low Stock Warning',
            message: `${item.name} stock is at ${newStock} (minimum ${item.minimumStock})`,
            metadata: {
                inventoryItemId: item.id, facilityId: item.facilityId, commandId,
                i18nKey: 'notifications.events.lowStock',
                i18nParams: { item: item.name, stock: String(newStock), minimum: String(item.minimumStock) },
            },
            userId: id,
            companyId: actor.companyId,
        })),
    });
}

async function upsertMaterialLine(tx: any, actor: MaterialActor, workOrderId: string, facilityId: string, item: any, quantity: DecimalString) {
    const current = await tx.workOrderMaterialLine.findFirst({
        where: { workOrderId, inventoryItemId: item.id },
    });
    if (!current) {
        try {
            return await tx.workOrderMaterialLine.create({
                data: {
                    companyId: actor.companyId,
                    facilityId,
                    workOrderId,
                    inventoryItemId: item.id,
                    issuedQuantity: toPrismaDecimal(quantity),
                    returnedQuantity: toPrismaDecimal('0' as DecimalString),
                    unitSnapshot: item.unit,
                    itemNameSnapshot: item.name,
                    partNumberSnapshot: item.partNumber,
                },
            });
        } catch (error) {
            if (!isP2002(error)) throw error;
        }
    }
    const line = current ?? await tx.workOrderMaterialLine.findFirst({
        where: { workOrderId, inventoryItemId: item.id },
    });
    if (!line) fail(409, 'MATERIAL_LINE_CONFLICT', 'Material line was changed; retry with fresh data');
    const updated = await tx.workOrderMaterialLine.updateMany({
        where: { id: line.id, companyId: actor.companyId, version: line.version },
        data: { issuedQuantity: { increment: toPrismaDecimal(quantity) }, version: { increment: 1 } },
    });
    if (updated.count !== 1) fail(409, 'MATERIAL_LINE_CONFLICT', 'Material line was changed; retry with fresh data');
    return tx.workOrderMaterialLine.findFirst({ where: { id: line.id } });
}

function serializeMaterialLine(line: any) {
    return {
        ...line,
        issuedQuantity: decimalToString(line.issuedQuantity),
        returnedQuantity: decimalToString(line.returnedQuantity),
        inventoryItem: line.inventoryItem
            ? {
                ...line.inventoryItem,
                currentStock: decimalToString(line.inventoryItem.currentStock),
            }
            : line.inventoryItem,
    };
}

type DecimalInput = Parameters<typeof decimalToString>[0];
type StockMovementRow = Record<string, unknown> & { quantity: DecimalInput; previousStock: DecimalInput; newStock: DecimalInput };

function serializeStockMovement(movement: StockMovementRow, role: UserRole) {
    // Who performed the work is personnel data REQUESTER must not see (same rule as work-order detail).
    const visible = { ...movement };
    if (role === UserRole.REQUESTER) {
        for (const field of ['performedBy', 'performedById', 'performedByNameSnapshot']) delete visible[field];
    }
    return {
        ...visible,
        quantity: decimalToString(movement.quantity),
        previousStock: decimalToString(movement.previousStock),
        newStock: decimalToString(movement.newStock),
    };
}

export async function getWorkOrderMaterials(
    db: TenantPrismaClient,
    workOrderId: string,
    actor: MaterialActor,
) {
    const workOrder = await loadWorkOrder(db, workOrderId, actor);
    const [lines, movements, bomCommand] = await Promise.all([
        db.workOrderMaterialLine.findMany({
            where: { workOrderId },
            orderBy: { createdAt: 'asc' },
            include: { inventoryItem: { select: { id: true, name: true, unit: true, currentStock: true, version: true } } },
        }),
        db.stockMovement.findMany({
            where: { workOrderId },
            orderBy: { createdAt: 'asc' },
            include: { inventoryItem: { select: { id: true, name: true, unit: true } }, performedBy: { select: { id: true, name: true } } },
        }),
        db.inventoryCommand.findFirst({
            where: {
                workOrderId,
                workOrderFacilityId: workOrder.facilityId,
                kind: InventoryCommandKind.WORK_ORDER_CONSUME,
                status: InventoryCommandStatus.COMPLETED,
                result: { path: ['commandSource'], equals: 'BOM_APPLY' },
            },
            select: { completedAt: true },
        }),
    ]);
    return {
        workOrder: { id: workOrder.id, title: workOrder.title, status: workOrder.status, facilityId: workOrder.facilityId },
        lines: lines.map(serializeMaterialLine),
        movements: movements.map((movement) => serializeStockMovement(movement, actor.role)),
        bomApplied: Boolean(bomCommand),
        bomAppliedAt: bomCommand?.completedAt?.toISOString() ?? null,
    };
}

/**
 * Apply the active part BOM as one explicit work-order consume command.
 *
 * The generated payload deliberately carries the inventory versions read with
 * the BOM. `consumeWorkOrderMaterials` then owns the transaction, Decimal
 * arithmetic, CAS update, immutable movement, audit command, and idempotency
 * boundary. Repeating this request with the same key therefore replays the
 * completed command instead of creating another movement.
 */
export async function applyBomToWorkOrder(
    db: TenantPrismaClient,
    workOrderId: string,
    input: unknown,
    actor: MaterialActor,
) {
    const normalized = normalizeApplyBomInput(input);
    const workOrder = await loadWorkOrder(db, workOrderId, actor);
    assertCanMutateWorkOrder(workOrder, actor, 'consume');
    const existing = await getExistingWorkOrderCommand(
        db,
        actor,
        workOrderId,
        workOrder.facilityId,
        normalized.idempotencyKey,
    );
    if (existing) return existing;
    // A completed Apply BOM is a one-time operation for a work order. Manual
    // consume remains available for additional materials; a fresh BOM key must
    // never silently deduct the planned quantities a second time.
    const activePart = await loadActiveBomPart(db, workOrder);
    await assertBomHasNotBeenApplied(db, workOrderId, workOrder.facilityId);
    const consumeInput = await buildBomConsumeInput(db, workOrder, normalized, activePart);
    return consumeWorkOrderMaterials(db, workOrderId, consumeInput, actor, {
        commandSource: 'BOM_APPLY',
        expectedPartId: activePart.id,
    });
}

export async function consumeWorkOrderMaterials(
    db: TenantPrismaClient,
    workOrderId: string,
    input: unknown,
    actor: MaterialActor,
    options: WorkOrderMaterialCommandOptions = {},
) {
    const normalized = normalizeConsumeInput(input);
    const workOrder = await loadWorkOrder(db, workOrderId, actor);
    assertCanMutateWorkOrder(workOrder, actor, 'consume');
    if (options.expectedPartId !== undefined && workOrder.partId !== options.expectedPartId) {
        fail(409, 'WORK_ORDER_PART_CONFLICT', 'The work-order part changed while preparing BOM materials');
    }
    const payload = { workOrderId, companyId: actor.companyId, items: normalized.items, reason: normalized.reason };
    const payloadHash = stableHash(payload);
    const existing = await db.$transaction(async (tx: any) => {
        const live = await assertLiveWorkOrderMutationScope(tx, workOrderId, actor, 'consume');
        return getExistingCommand(tx as TenantPrismaClient, actor, workOrderId, live?.facilityId ?? workOrder.facilityId, normalized.idempotencyKey, payloadHash, InventoryCommandKind.WORK_ORDER_CONSUME);
    });
    if (existing) return existing;

    try {
        return await db.$transaction(async (tx: any) => {
            const liveWorkOrder = await assertLiveWorkOrderMutationScope(tx, workOrderId, actor, 'consume');
            const effectiveFacilityId = liveWorkOrder?.facilityId ?? workOrder.facilityId;
            if (options.expectedPartId !== undefined && liveWorkOrder?.partId !== options.expectedPartId) {
                fail(409, 'WORK_ORDER_PART_CONFLICT', 'The work-order part changed while preparing BOM materials');
            }
            if (options.commandSource === 'BOM_APPLY') {
                await assertBomHasNotBeenApplied(tx as TenantPrismaClient, workOrderId, effectiveFacilityId);
            }
            const command = await createCommand(tx, actor, InventoryCommandKind.WORK_ORDER_CONSUME, normalized.idempotencyKey, payloadHash, workOrderId, effectiveFacilityId);
            const movements: any[] = [];
            const lines: any[] = [];
            for (const requested of normalized.items) {
                const item = await tx.inventoryItem.findFirst({
                    where: { id: requested.inventoryItemId, facilityId: effectiveFacilityId, deletedAt: null, facility: { isActive: true, deletedAt: null } },
                    select: { id: true, name: true, partNumber: true, unit: true, currentStock: true, minimumStock: true, version: true, facilityId: true },
                });
                if (!item?.facilityId) fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item was not found in the work-order facility');
                const movement = await applyLinkedStockDelta(tx, {
                    companyId: actor.companyId,
                    facilityId: effectiveFacilityId,
                    itemId: item.id,
                    direction: 'OUT',
                    quantity: requested.quantity,
                    expectedVersion: requested.expectedVersion,
                    actor: { id: actor.id, name: actor.name },
                    reason: normalized.reason,
                    parent: { workOrderId },
                    inventoryCommandId: command.id,
                });
                const line = await upsertMaterialLine(tx, actor, workOrderId, effectiveFacilityId, item, requested.quantity);
                movements.push(movement);
                lines.push(serializeMaterialLine(line));
                if (item.currentStock.greaterThan(item.minimumStock)
                    && toPrismaDecimal(movement.newStock).lessThanOrEqualTo(item.minimumStock)) {
                    await notifyLowStock(tx, actor, item as any, movement.newStock, command.id);
                }
            }
            const result = {
                kind: InventoryCommandKind.WORK_ORDER_CONSUME,
                commandId: command.id,
                workOrderId,
                movements,
                lines,
                replayed: false,
                ...(options.commandSource ? { commandSource: options.commandSource } : {}),
            };
            // `update` on the tenant extension performs its ownership check through
            // the root Prisma client.  That client cannot see a command that was
            // created earlier in this interactive transaction, so the completion
            // write must stay on the transaction-bound delegate. `updateMany`
            // receives the same tenant scope from the extension and gives us an
            // atomic ownership/CAS check without leaving the transaction.
            const completed = await tx.inventoryCommand.updateMany({
                where: { id: command.id, status: InventoryCommandStatus.PENDING },
                data: { status: InventoryCommandStatus.COMPLETED, result, completedAt: new Date() },
            });
            if (completed.count !== 1) fail(409, 'MATERIAL_COMMAND_CONFLICT', 'Material command was changed before completion');
            return result;
        });
    } catch (error) {
        if (isP2002(error)) {
            const winner = await db.$transaction(async (tx: any) => {
                const live = await assertLiveWorkOrderMutationScope(tx, workOrderId, actor, 'consume');
                return getExistingCommand(
                    tx as TenantPrismaClient,
                    actor,
                    workOrderId,
                    live?.facilityId ?? workOrder.facilityId,
                    normalized.idempotencyKey,
                    payloadHash,
                    InventoryCommandKind.WORK_ORDER_CONSUME,
                );
            });
            if (winner) return winner;
        }
        if (error instanceof InventoryServiceError) throw error;
        throw error;
    }
}

export async function returnWorkOrderMaterial(
    db: TenantPrismaClient,
    workOrderId: string,
    input: unknown,
    actor: MaterialActor,
) {
    const normalized = normalizeReturnInput(input);
    const workOrder = await loadWorkOrder(db, workOrderId, actor);
    assertCanMutateWorkOrder(workOrder, actor, 'return');
    const payload = { workOrderId, companyId: actor.companyId, ...normalized };
    const payloadHash = stableHash(payload);
    const existing = await db.$transaction(async (tx: any) => {
        const live = await assertLiveWorkOrderMutationScope(tx, workOrderId, actor, 'return');
        return getExistingCommand(tx as TenantPrismaClient, actor, workOrderId, live?.facilityId ?? workOrder.facilityId, normalized.idempotencyKey, payloadHash, InventoryCommandKind.WORK_ORDER_RETURN);
    });
    if (existing) return existing;

    try {
        return await db.$transaction(async (tx: any) => {
            const liveWorkOrder = await assertLiveWorkOrderMutationScope(tx, workOrderId, actor, 'return');
            const effectiveFacilityId = liveWorkOrder?.facilityId ?? workOrder.facilityId;
            const command = await createCommand(tx, actor, InventoryCommandKind.WORK_ORDER_RETURN, normalized.idempotencyKey, payloadHash, workOrderId, effectiveFacilityId);
            const item = await tx.inventoryItem.findFirst({
                where: { id: normalized.inventoryItemId, facilityId: effectiveFacilityId, deletedAt: null, facility: { isActive: true, deletedAt: null } },
                select: { id: true, name: true, unit: true, currentStock: true, minimumStock: true, version: true, facilityId: true },
            });
            if (!item?.facilityId) fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Inventory item was not found in the work-order facility');
            const line = await tx.workOrderMaterialLine.findFirst({ where: { workOrderId, inventoryItemId: item.id } });
            if (!line) fail(404, 'MATERIAL_LINE_NOT_FOUND', 'Material has not been issued to this work order');
            if (line.version !== normalized.lineExpectedVersion) fail(409, 'MATERIAL_LINE_VERSION_CONFLICT', 'Material line was modified; refresh and retry');
            const remaining = line.issuedQuantity.minus(line.returnedQuantity);
            if (toPrismaDecimal(normalized.quantity).greaterThan(remaining)) fail(409, 'MATERIAL_RETURN_EXCEEDS_ISSUED', 'Returned quantity exceeds the unreturned issued quantity');
            const movement = await applyLinkedStockDelta(tx, {
                companyId: actor.companyId,
                facilityId: effectiveFacilityId,
                itemId: item.id,
                direction: 'IN',
                quantity: normalized.quantity,
                expectedVersion: normalized.inventoryExpectedVersion,
                actor: { id: actor.id, name: actor.name },
                reason: normalized.reason,
                parent: { workOrderId },
                inventoryCommandId: command.id,
            });
            const updated = await tx.workOrderMaterialLine.updateMany({
                where: { id: line.id, companyId: actor.companyId, version: normalized.lineExpectedVersion },
                data: { returnedQuantity: { increment: toPrismaDecimal(normalized.quantity) }, version: { increment: 1 } },
            });
            if (updated.count !== 1) fail(409, 'MATERIAL_LINE_VERSION_CONFLICT', 'Material line was modified; refresh and retry');
            const result = {
                kind: InventoryCommandKind.WORK_ORDER_RETURN,
                commandId: command.id,
                workOrderId,
                movement,
                lineId: line.id,
                returnedQuantity: decimalToString(toPrismaDecimal(normalized.quantity)),
                replayed: false,
            };
            const completed = await tx.inventoryCommand.updateMany({
                where: { id: command.id, status: InventoryCommandStatus.PENDING },
                data: { status: InventoryCommandStatus.COMPLETED, result, completedAt: new Date() },
            });
            if (completed.count !== 1) fail(409, 'MATERIAL_COMMAND_CONFLICT', 'Material command was changed before completion');
            return result;
        });
    } catch (error) {
        if (isP2002(error)) {
            const winner = await db.$transaction(async (tx: any) => {
                const live = await assertLiveWorkOrderMutationScope(tx, workOrderId, actor, 'return');
                return getExistingCommand(
                    tx as TenantPrismaClient,
                    actor,
                    workOrderId,
                    live?.facilityId ?? workOrder.facilityId,
                    normalized.idempotencyKey,
                    payloadHash,
                    InventoryCommandKind.WORK_ORDER_RETURN,
                );
            });
            if (winner) return winner;
        }
        if (error instanceof InventoryServiceError) throw error;
        throw error;
    }
}
