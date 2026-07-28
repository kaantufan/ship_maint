import { UserRole } from '@prisma/client';

export type ProcurementResponseActor = { role: UserRole };
type PurchaseOrderRecord = Record<string, any>;

const COMMERCIAL_ROLES = new Set<UserRole>([
  UserRole.MANAGER,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
]);

export function canSeePurchaseOrderCommercial(actor: ProcurementResponseActor): boolean {
  return COMMERCIAL_ROLES.has(actor.role);
}

function decimalString(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value;
  return String(value);
}

function allow(record: PurchaseOrderRecord, fields: string[]): PurchaseOrderRecord {
  return Object.fromEntries(fields
    .filter((field) => record[field] !== undefined)
    .map((field) => [field, record[field]]));
}

function safeFacility(facility: unknown): { id?: string; name?: string } | null | undefined {
  if (facility === null || facility === undefined) return facility;
  if (typeof facility !== 'object' || Array.isArray(facility)) return undefined;
  const value = facility as Record<string, unknown>;
  return {
    ...(typeof value.id === 'string' ? { id: value.id } : {}),
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
  };
}

function safePart(part: unknown): { id?: string; name?: string; partNumber?: string | null } | null | undefined {
  if (part === null || part === undefined) return part;
  if (typeof part !== 'object' || Array.isArray(part)) return undefined;
  const value = part as Record<string, unknown>;
  return {
    ...(typeof value.id === 'string' ? { id: value.id } : {}),
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(typeof value.partNumber === 'string' || value.partNumber === null ? { partNumber: value.partNumber } : {}),
  };
}

function safeInventoryItem(item: unknown): { id?: string; name?: string; unit?: string; version?: number } | null | undefined {
  if (item === null || item === undefined) return item;
  if (typeof item !== 'object' || Array.isArray(item)) return undefined;
  const value = item as Record<string, unknown>;
  return {
    ...(typeof value.id === 'string' ? { id: value.id } : {}),
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
    ...(typeof value.unit === 'string' ? { unit: value.unit } : {}),
    ...(typeof value.version === 'number' ? { version: value.version } : {}),
  };
}

function safeUser(user: unknown): { id?: string; name?: string } | null | undefined {
  if (user === null || user === undefined) return user;
  if (typeof user !== 'object' || Array.isArray(user)) return undefined;
  const value = user as Record<string, unknown>;
  return {
    ...(typeof value.id === 'string' ? { id: value.id } : {}),
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
  };
}

function safeItemCount(count: unknown): { items?: number } | undefined {
  if (!count || typeof count !== 'object' || Array.isArray(count)) return undefined;
  const items = (count as Record<string, unknown>).items;
  return typeof items === 'number' ? { items } : undefined;
}

/**
 * Produces the HTTP DTO for purchase-order resources. This is deliberately an
 * allowlist: Prisma relations and future model fields cannot become API data
 * until they are reviewed here, and low-role responses never receive a raw PO.
 */
export function serializePurchaseOrderForActor(actor: ProcurementResponseActor, purchaseOrder: PurchaseOrderRecord) {
  const commercial = canSeePurchaseOrderCommercial(actor);
  const count = safeItemCount(purchaseOrder?._count);
  const approvedBy = safeUser(purchaseOrder?.approvedByUser ?? purchaseOrder?.approvedBy);
  const items = Array.isArray(purchaseOrder?.items) ? purchaseOrder.items.map((item: PurchaseOrderRecord) => ({
    ...allow(item, ['id', 'partId', 'description', 'quantity', 'receivedQty', 'inventoryDisposition', 'inventoryItemId', 'version', 'createdAt', 'updatedAt']),
    ...(item.part !== undefined ? { part: safePart(item.part) } : {}),
    ...(item.inventoryItem !== undefined ? { inventoryItem: safeInventoryItem(item.inventoryItem) } : {}),
    ...(item.quantityDecimal !== undefined ? { quantityDecimal: decimalString(item.quantityDecimal) } : {}),
    ...(item.receivedQuantityDecimal !== undefined ? { receivedQuantityDecimal: decimalString(item.receivedQuantityDecimal) } : {}),
    ...(commercial ? {
      ...allow(item, ['unitPrice', 'totalPrice']),
      ...(item.unitPriceDecimal !== undefined ? { unitPriceDecimal: decimalString(item.unitPriceDecimal) } : {}),
      ...(item.totalPriceDecimal !== undefined ? { totalPriceDecimal: decimalString(item.totalPriceDecimal) } : {}),
    } : {}),
  })) : [];

  return {
    ...allow(purchaseOrder ?? {}, ['id', 'poNumber', 'facilityId', 'status', 'version', 'currency', 'notes', 'rejectionReason', 'expectedDate', 'materialRequestId', 'createdById', 'createdByNameSnapshot', 'submittedById', 'submittedByNameSnapshot', 'approvedById', 'approvedByNameSnapshot', 'approvedAt', 'createdAt', 'updatedAt']),
    ...(purchaseOrder?.facility !== undefined ? { facility: safeFacility(purchaseOrder.facility) } : {}),
    ...(count ? { _count: count } : {}),
    ...(approvedBy !== undefined ? { approvedBy } : {}),
    items,
    ...(commercial ? {
      ...allow(purchaseOrder ?? {}, ['vendorName', 'vendorEmail', 'vendorPhone', 'totalAmount']),
    } : {}),
  };
}

/**
 * Receipt commands are not purchase-order DTOs, but still leave through the
 * purchase-order route. Keep this separately allowlisted so future command
 * result fields cannot accidentally become a low-role response surface.
 */
export function serializePurchaseOrderReceiptForActor(
  _actor: ProcurementResponseActor,
  receipt: PurchaseOrderRecord,
) {
  const lines = Array.isArray(receipt?.lines) ? receipt.lines.map((line: PurchaseOrderRecord) => ({
    ...allow(line, ['purchaseOrderItemId', 'inventoryItemId', 'stockMovementId']),
    ...(line.quantity !== undefined ? { quantity: decimalString(line.quantity) } : {}),
  })) : [];

  return {
    ...allow(receipt ?? {}, ['receiptId', 'purchaseOrderId', 'status']),
    lines,
  };
}

/** Stats are a commercial response surface as much as an individual PO is. */
export function serializePurchaseOrderStatsForActor(
  actor: ProcurementResponseActor,
  stats: { totalOrders?: unknown; totalAmount?: unknown; byStatus?: Record<string, { count?: unknown; totalAmount?: unknown }> },
) {
  const commercial = canSeePurchaseOrderCommercial(actor);
  const byStatus = Object.fromEntries(Object.entries(stats?.byStatus ?? {}).map(([status, row]) => [
    status,
    {
      count: row.count,
      ...(commercial ? { totalAmount: row.totalAmount } : {}),
    },
  ]));
  return {
    totalOrders: stats?.totalOrders,
    byStatus,
    ...(commercial ? { totalAmount: stats?.totalAmount } : {}),
  };
}
