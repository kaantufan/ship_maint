import crypto from 'node:crypto';
import { Prisma, ProcurementAuditAction, ProcurementCommandType, PurchaseOrderStatus, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { parseQuantityDecimalString, parseStockDecimalString, toPrismaDecimal, decimalToString, type DecimalString } from '../lib/decimalString';
import type { ProcurementActor } from './procurementAuthorizationService';
import { executeProcurementCommand, writeProcurementAudit, writeProcurementOutbox } from './procurementCommandService';
import { applyLinkedStockDelta } from './inventoryService';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';

export type PurchaseReceiptInput = {
  expectedPurchaseOrderVersion: number;
  items: Array<{
    purchaseOrderItemId: string;
    quantity: DecimalString;
    expectedReceivedQuantity: DecimalString;
    inventoryItemId?: string;
    expectedInventoryVersion?: number;
  }>;
};

function assertReceiver(actor: ProcurementActor): void {
  if (!([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as string[]).includes(actor.role)) {
    throw new ForbiddenError('This role cannot receive purchased material', 'PROCUREMENT_RECEIPT_FORBIDDEN');
  }
}

function assertExactFields(value: Record<string, unknown>, allowed: readonly string[], field: string): void {
  const allowedSet = new Set(allowed);
  if (Object.keys(value).some((key) => !allowedSet.has(key))) {
    throw new BadRequestError(`${field} contains unsupported fields`, 'PROCUREMENT_INVALID_RECEIPT');
  }
}

function positiveVersion(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) {
    throw new BadRequestError(`${field} must be a positive integer`, 'PROCUREMENT_INVALID_VERSION');
  }
  return Number(value);
}

function idempotencyKey(key: string): string {
  if (typeof key !== 'string' || key.trim().length === 0) throw new BadRequestError('Idempotency-Key is required', 'PROCUREMENT_IDEMPOTENCY_REQUIRED');
  return key.trim();
}

function normalizeInput(input: unknown): PurchaseReceiptInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestError('Receipt body must be an object', 'PROCUREMENT_INVALID_RECEIPT');
  const body = input as Record<string, unknown>;
  assertExactFields(body, ['expectedPurchaseOrderVersion', 'items'], 'Receipt body');
  const expectedPurchaseOrderVersion = positiveVersion(body.expectedPurchaseOrderVersion, 'expectedPurchaseOrderVersion');
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) throw new BadRequestError('items must contain 1-50 entries', 'PROCUREMENT_INVALID_RECEIPT');
  const items = body.items.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestError(`items[${index}] is invalid`, 'PROCUREMENT_INVALID_RECEIPT');
    const item = raw as Record<string, unknown>;
    assertExactFields(item, ['purchaseOrderItemId', 'quantity', 'expectedReceivedQuantity', 'inventoryItemId', 'expectedInventoryVersion'], `items[${index}]`);
    if (typeof item.purchaseOrderItemId !== 'string' || !item.purchaseOrderItemId.trim()) throw new BadRequestError(`items[${index}].purchaseOrderItemId is invalid`, 'PROCUREMENT_INVALID_RECEIPT');
    let quantity: DecimalString;
    try { quantity = parseQuantityDecimalString(item.quantity); } catch { throw new BadRequestError(`items[${index}].quantity is invalid`, 'INVALID_DECIMAL'); }
    let expectedReceivedQuantity: DecimalString;
    try { expectedReceivedQuantity = parseStockDecimalString(item.expectedReceivedQuantity); } catch { throw new BadRequestError(`items[${index}].expectedReceivedQuantity is invalid`, 'INVALID_DECIMAL'); }
    if (item.inventoryItemId !== undefined && (typeof item.inventoryItemId !== 'string' || !item.inventoryItemId.trim())) throw new BadRequestError(`items[${index}].inventoryItemId is invalid`, 'PROCUREMENT_INVALID_RECEIPT');
    const expectedInventoryVersion = item.expectedInventoryVersion === undefined
      ? undefined
      : positiveVersion(item.expectedInventoryVersion, `items[${index}].expectedInventoryVersion`);
    return {
      purchaseOrderItemId: item.purchaseOrderItemId.trim(),
      quantity,
      expectedReceivedQuantity,
      ...(item.inventoryItemId ? { inventoryItemId: item.inventoryItemId.trim() } : {}),
      ...(expectedInventoryVersion !== undefined ? { expectedInventoryVersion } : {}),
    };
  });
  if (new Set(items.map((item) => item.purchaseOrderItemId)).size !== items.length) throw new BadRequestError('Each purchase-order item may only appear once', 'PROCUREMENT_DUPLICATE_ITEM');
  return { expectedPurchaseOrderVersion, items };
}

function legacyIntegerOrNull(value: Prisma.Decimal): number | null {
  const text = value.toString();
  if (!/^\d+$/.test(text) || Number(text) > 2_147_483_647) return null;
  return Number(text);
}

/**
 * Durable receipt seam. The command row is created as PENDING before this
 * handler runs, so every PURCHASE_RECEIPT stock movement can carry the real
 * procurementCommandId. Receipt lines, PO aggregate, audit, outbox and stock
 * movement therefore commit or roll back together.
 */
export async function receivePurchaseOrder(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  purchaseOrderId: string,
  body: unknown,
  rawIdempotencyKey: string,
) {
  assertReceiver(actor);
  const input = normalizeInput(body);
  const order = await db.purchaseOrder.findFirst({
    where: { id: purchaseOrderId, companyId: actor.companyId },
    include: { items: true, materialRequest: { select: { id: true, requestedById: true } } },
  });
  if (!order) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
  // Do not reject a completed idempotency replay against the current PO
  // status here. The first receipt may have advanced SENT -> RECEIVED; the
  // command service must get a chance to return its immutable prior result.
  // New commands re-check the mutable receipt state inside the transaction.
  const commandPayload = {
    purchaseOrderId,
    items: input.items
      .slice()
      .sort((a, b) => a.purchaseOrderItemId.localeCompare(b.purchaseOrderItemId))
      .map((item) => ({
        ...item,
        ...(item.expectedInventoryVersion !== undefined
          ? { expectedInventoryVersion: String(item.expectedInventoryVersion) }
          : {}),
      })),
  };
  return executeProcurementCommand(db, actor, {
    idempotencyKey: idempotencyKey(rawIdempotencyKey),
    commandType: ProcurementCommandType.PURCHASE_RECEIPT_CREATE,
    companyId: actor.companyId,
    facilityId: order.facilityId,
    purchaseOrderId,
    expectedVersion: input.expectedPurchaseOrderVersion,
    payload: commandPayload,
  }, async () => undefined, async (tx, commandId) => {
    const sorted = [...input.items].sort((a, b) => a.purchaseOrderItemId.localeCompare(b.purchaseOrderItemId));
    if (typeof tx.$queryRaw === 'function') {
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "purchase_orders"
         WHERE "id" = ${purchaseOrderId} AND "companyId" = ${actor.companyId}
         FOR UPDATE
      `);
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "purchase_order_items"
         WHERE "companyId" = ${actor.companyId}
           AND "id" IN (${Prisma.join(sorted.map((item) => item.purchaseOrderItemId))})
         ORDER BY "id"
         FOR UPDATE
      `);
      const inventoryIds = [...new Set(sorted.flatMap((item) => item.inventoryItemId ? [item.inventoryItemId] : []))].sort();
      if (inventoryIds.length > 0) {
        await tx.$queryRaw(Prisma.sql`
          SELECT "id" FROM "inventory_items"
           WHERE "companyId" = ${actor.companyId}
             AND "id" IN (${Prisma.join(inventoryIds)})
           ORDER BY "id"
           FOR UPDATE
        `);
      }
    }
    const currentOrder: any = await tx.purchaseOrder.findFirst({
      where: { id: purchaseOrderId, companyId: actor.companyId },
      include: { items: true, materialRequest: { select: { id: true, requestedById: true } } },
    });
    if (!currentOrder) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    if (currentOrder.status !== PurchaseOrderStatus.SENT && currentOrder.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED) throw new ConflictError('Purchase order is no longer receivable', 'PROCUREMENT_RECEIPT_STATE_CONFLICT');
    if (currentOrder.version !== input.expectedPurchaseOrderVersion) throw new ConflictError('Purchase order changed during receipt; refresh and retry', 'PROCUREMENT_RECEIPT_VERSION_CONFLICT');
    const byId = new Map<string, any>(currentOrder.items.map((item: any) => [item.id, item] as [string, any]));
    const inventoryByLineId = new Map<string, { id: string; version: number; name: string; unit: string }>();
    for (const requested of sorted) {
      const item = byId.get(requested.purchaseOrderItemId);
      if (!item || item.companyId !== actor.companyId || item.facilityId !== currentOrder.facilityId) throw new ConflictError('Purchase-order item is outside the order scope', 'PROCUREMENT_RECEIPT_ITEM_SCOPE');
      if (decimalToString(item.receivedQuantityDecimal) !== requested.expectedReceivedQuantity) throw new ConflictError('Purchase-order item changed during receipt; refresh and retry', 'PROCUREMENT_RECEIPT_VERSION_CONFLICT');
      const disposition = String(item.inventoryDisposition);
      if (disposition === 'UNRESOLVED') throw new ConflictError(`Inventory mapping is required before receiving ${item.description}`, 'INVENTORY_MAPPING_REQUIRED');
      if (disposition === 'STOCK') {
        if (!item.inventoryItemId || requested.inventoryItemId !== item.inventoryItemId) throw new ConflictError('Receipt inventory mapping does not match the audited PO disposition', 'INVENTORY_MAPPING_MISMATCH');
        if (requested.expectedInventoryVersion === undefined) throw new BadRequestError('expectedInventoryVersion is required for stock receipts', 'PROCUREMENT_INVALID_VERSION');
        const inventory = await tx.inventoryItem.findFirst({ where: { id: item.inventoryItemId, companyId: actor.companyId, facilityId: currentOrder.facilityId, deletedAt: null }, select: { id: true, version: true, name: true, unit: true } });
        if (!inventory) throw new ConflictError('Inventory item is unavailable for this facility', 'INVENTORY_MAPPING_NOT_FOUND');
        if (inventory.version !== requested.expectedInventoryVersion) throw new ConflictError('Inventory item changed during receipt; refresh and retry', 'PROCUREMENT_RECEIPT_VERSION_CONFLICT');
        inventoryByLineId.set(item.id, inventory);
      } else if (requested.inventoryItemId || requested.expectedInventoryVersion !== undefined) {
        throw new ConflictError('Non-stock receipt cannot target an inventory item', 'INVENTORY_MAPPING_NOT_ALLOWED');
      }
    }
    const receiptId = crypto.randomUUID();
    await tx.purchaseReceipt.create({
      data: {
        id: receiptId,
        companyId: actor.companyId,
        facilityId: currentOrder.facilityId,
        purchaseOrderId,
        procurementCommandId: commandId,
        receivedById: actor.id,
        receivedByNameSnapshot: actor.name,
      },
    });
    const resultLines: Array<{ purchaseOrderItemId: string; quantity: DecimalString; inventoryItemId: string | null; stockMovementId: string | null }> = [];
    for (const requested of sorted) {
      const item = byId.get(requested.purchaseOrderItemId);
      const quantity = toPrismaDecimal(requested.quantity as DecimalString);
      const ordered = new Prisma.Decimal(item.quantityDecimal);
      const received = new Prisma.Decimal(item.receivedQuantityDecimal);
      const remaining = ordered.minus(received);
      if (remaining.lessThanOrEqualTo(0) || quantity.greaterThan(remaining)) throw new ConflictError(`Receipt exceeds remaining quantity for ${item.description}`, 'PROCUREMENT_OVER_RECEIPT');
      const disposition = String(item.inventoryDisposition);
      let movementId: string | null = null;
      let inventoryNameSnapshot: string | null = null;
      let inventoryUnitSnapshot: string | null = null;
      if (disposition === 'STOCK') {
        const inventory = inventoryByLineId.get(item.id)!;
        inventoryNameSnapshot = inventory.name;
        inventoryUnitSnapshot = inventory.unit;
        const movement = await applyLinkedStockDelta(tx as TenantPrismaClient, {
          companyId: actor.companyId,
          facilityId: currentOrder.facilityId,
          itemId: inventory.id,
          direction: 'IN',
          quantity: requested.quantity as DecimalString,
          expectedVersion: requested.expectedInventoryVersion!,
          actor: { id: actor.id, name: actor.name },
          reason: `procurementCommandId=${commandId}`,
          parent: { purchaseOrderId, purchaseOrderItemId: item.id },
          procurementCommandId: commandId,
        });
        movementId = movement.movementId;
      }
      const nextReceived = received.plus(quantity);
      const updated = await tx.purchaseOrderItem.updateMany({
        where: { id: item.id, companyId: actor.companyId, version: item.version, receivedQuantityDecimal: item.receivedQuantityDecimal },
        // Keep the historical INT mirror only when the exact Decimal total is
        // representable.  A fractional receipt intentionally stores NULL so
        // no quantity is silently truncated; receivedQuantityDecimal is the
        // authoritative aggregate.
        data: { receivedQuantityDecimal: nextReceived, receivedQty: legacyIntegerOrNull(nextReceived), version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new ConflictError('Purchase-order item changed during receipt; retry', 'PROCUREMENT_RECEIPT_VERSION_CONFLICT');
      await tx.purchaseReceiptLine.create({
        data: {
          id: crypto.randomUUID(),
          companyId: actor.companyId,
          facilityId: currentOrder.facilityId,
          purchaseReceiptId: receiptId,
          purchaseOrderItemId: item.id,
          quantity,
          // Preserve the exact commercial name/unit at receipt time.  A later
          // inventory edit must not rewrite historical receipt evidence.
          itemNameSnapshot: inventoryNameSnapshot ?? item.description,
          unitSnapshot: inventoryUnitSnapshot ?? 'non-stock',
          inventoryDisposition: disposition,
          inventoryItemId: disposition === 'STOCK' ? item.inventoryItemId : null,
          stockMovementId: movementId,
        },
      });
      resultLines.push({ purchaseOrderItemId: item.id, quantity: decimalToString(quantity), inventoryItemId: disposition === 'STOCK' ? item.inventoryItemId : null, stockMovementId: movementId });
    }
    const after = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId, companyId: actor.companyId }, select: { quantityDecimal: true, receivedQuantityDecimal: true } });
    const allReceived = after.length > 0 && after.every((item: any) => new Prisma.Decimal(item.receivedQuantityDecimal).greaterThanOrEqualTo(new Prisma.Decimal(item.quantityDecimal)));
    const someReceived = after.some((item: any) => new Prisma.Decimal(item.receivedQuantityDecimal).greaterThan(0));
    const status = allReceived ? PurchaseOrderStatus.RECEIVED : someReceived ? PurchaseOrderStatus.PARTIALLY_RECEIVED : currentOrder.status;
    const statusUpdated = await tx.purchaseOrder.updateMany({ where: { id: purchaseOrderId, companyId: actor.companyId, status: currentOrder.status, version: currentOrder.version }, data: { status, version: { increment: 1 } } });
    if (statusUpdated.count !== 1) throw new ConflictError('Purchase order changed during receipt; retry', 'PROCUREMENT_RECEIPT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: currentOrder.facilityId, purchaseOrderId, action: ProcurementAuditAction.RECEIVE, fromState: currentOrder.status, toState: status, metadata: { commandId, receiptId, lineCount: resultLines.length } });
    const requester = currentOrder.materialRequest?.requestedById;
    if (requester) await writeProcurementOutbox(tx, actor, actor.companyId, currentOrder.facilityId, commandId, [{ userId: requester, actionUrl: `/purchase-orders/${purchaseOrderId}`, title: allReceived ? 'Purchase order received' : 'Purchase order partially received', message: allReceived ? 'All ordered material was received' : 'A partial purchase receipt was recorded', eventType: allReceived ? 'PURCHASE_ORDER_RECEIVED' : 'PURCHASE_ORDER_PARTIALLY_RECEIVED', payload: { i18nKey: allReceived ? 'notifications.events.purchaseOrderReceived' : 'notifications.events.purchaseOrderPartiallyReceived' } }]);
    return { receiptId, purchaseOrderId, status, lines: resultLines };
  }, { lockIdempotencyKey: true });
}
