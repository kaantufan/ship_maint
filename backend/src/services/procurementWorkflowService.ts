import crypto from 'node:crypto';
import { Prisma, MaterialRequestStatus, ProcurementAuditAction, ProcurementCommandType, PurchaseOrderStatus, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { parseMoneyDecimalString, parseQuantityDecimalString, toPrismaDecimal } from '../lib/decimalString';
import type { ProcurementActor } from './procurementAuthorizationService';
import {
  assertCanApproveMaterialRequest,
  assertCanApprovePurchaseOrder,
  isMaterialRequestWriterRole,
  resolveMaterialRequestApprovers,
  resolvePurchaseOrderApprovers,
} from './procurementAuthorizationService';
import {
  executeProcurementCommand,
  writeProcurementAudit,
  writeProcurementOutbox,
  type ProcurementCommandInput,
} from './procurementCommandService';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';
import { buildNestedPurchaseOrderItems, purchaseOrderService } from './purchaseOrderService';

const ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN] as const;
const isAdmin = (role: UserRole) => ADMIN_ROLES.includes(role as (typeof ADMIN_ROLES)[number]);
function assertMaterialRequestWriter(actor: ProcurementActor, code: string): void {
  if (!isMaterialRequestWriterRole(actor.role)) {
    throw new ForbiddenError('Technician or higher permission is required', code);
  }
}

function assertManager(actor: ProcurementActor, code: string): void {
  if (!isAdmin(actor.role) && actor.role !== UserRole.MANAGER) {
    throw new ForbiddenError('Manager or administrator permission is required', code);
  }
}

function assertMaterialRequestLifecycleActor(
  actor: ProcurementActor,
  request: { requestedById: string },
  code: string,
): void {
  assertMaterialRequestWriter(actor, code);
  if (request.requestedById !== actor.id && !isAdmin(actor.role) && actor.role !== UserRole.MANAGER) {
    throw new ForbiddenError('Only the requester or a facility manager may change this request', code);
  }
}

function idempotency(input: unknown): string {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new BadRequestError('Idempotency-Key is required for procurement mutations', 'PROCUREMENT_IDEMPOTENCY_REQUIRED');
  }
  return input.trim();
}

function text(value: unknown, field: string, max: number, required = true): string | null {
  if (value === undefined || value === null) {
    if (!required) return null;
    throw new BadRequestError(`${field} is required`, 'PROCUREMENT_INVALID_INPUT');
  }
  if (typeof value !== 'string') throw new BadRequestError(`${field} is invalid`, 'PROCUREMENT_INVALID_INPUT');
  const result = value.trim();
  if (required && !result) throw new BadRequestError(`${field} is required`, 'PROCUREMENT_INVALID_INPUT');
  if (result.length > max) throw new BadRequestError(`${field} is too long`, 'PROCUREMENT_INVALID_INPUT');
  return result || null;
}

function expectedVersion(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new BadRequestError('expectedVersion must be a positive integer', 'PROCUREMENT_INVALID_VERSION');
  }
  return value as number;
}

function assertExactFields(value: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new BadRequestError('Request contains unsupported fields', 'PROCUREMENT_INVALID_INPUT');
  }
}

function optionalText(value: unknown, field: string, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  return text(value, field, max, false);
}

function optionalDate(value: unknown, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const date = value instanceof Date ? value : (typeof value === 'string' ? new Date(value) : null);
  if (!date || Number.isNaN(date.getTime())) {
    throw new BadRequestError(`${field} is invalid`, 'PROCUREMENT_INVALID_INPUT');
  }
  return date;
}

type DraftPurchaseOrderItemInput = {
  id?: string;
  partId?: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
};

type DraftPurchaseOrderInput = {
  facilityId?: string;
  vendorName?: string | null;
  vendorEmail?: string | null;
  vendorPhone?: string | null;
  notes?: string | null;
  expectedDate?: Date | null;
  items?: DraftPurchaseOrderItemInput[];
};

function draftPurchaseOrderItems(value: unknown, required: boolean): DraftPurchaseOrderItemInput[] | undefined {
  if (value === undefined) {
    if (required) throw new BadRequestError('At least one item is required', 'PROCUREMENT_INVALID_INPUT');
    return undefined;
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    throw new BadRequestError('items must contain 1-100 entries', 'PROCUREMENT_INVALID_INPUT');
  }
  return value.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestError(`items[${index}] is invalid`, 'PROCUREMENT_INVALID_INPUT');
    }
    const item = raw as Record<string, unknown>;
    assertExactFields(item, new Set(['id', 'partId', 'description', 'quantity', 'unitPrice']));
    const description = text(item.description, `items[${index}].description`, 500)!;
    let quantity: string;
    let unitPrice: string;
    try {
      quantity = parseQuantityDecimalString(item.quantity);
      unitPrice = parseMoneyDecimalString(item.unitPrice);
    } catch {
      throw new BadRequestError(`items[${index}] decimal values are invalid`, 'INVALID_DECIMAL');
    }
    const partId = item.partId === undefined || item.partId === null
      ? null
      : text(item.partId, `items[${index}].partId`, 100)!;
    const id = item.id === undefined || item.id === null
      ? undefined
      : text(item.id, `items[${index}].id`, 100)!;
    return { ...(id ? { id } : {}), partId, description, quantity, unitPrice };
  });
}

function parseDraftPurchaseOrderPayload(body: unknown, mode: 'create' | 'update'): DraftPurchaseOrderInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestError('Request body must be an object', 'PROCUREMENT_INVALID_INPUT');
  }
  const value = body as Record<string, unknown>;
  const allowed = mode === 'create'
    ? new Set(['facilityId', 'vendorName', 'vendorEmail', 'vendorPhone', 'notes', 'expectedDate', 'items'])
    : new Set(['vendorName', 'vendorEmail', 'vendorPhone', 'notes', 'expectedDate', 'items']);
  assertExactFields(value, allowed);
  const facilityId = mode === 'create' ? text(value.facilityId, 'facilityId', 100)! : undefined;
  const vendorName = mode === 'create'
    ? text(value.vendorName, 'vendorName', 200)!
    : optionalText(value.vendorName, 'vendorName', 200);
  const vendorEmail = optionalText(value.vendorEmail, 'vendorEmail', 320);
  const vendorPhone = optionalText(value.vendorPhone, 'vendorPhone', 50);
  const notes = optionalText(value.notes, 'notes', 5000);
  const expectedDate = optionalDate(value.expectedDate, 'expectedDate');
  const items = draftPurchaseOrderItems(value.items, mode === 'create');
  return { facilityId, vendorName, vendorEmail, vendorPhone, notes, expectedDate, items };
}

function draftPayload(input: DraftPurchaseOrderInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (key === 'expectedDate') {
      payload[key] = value instanceof Date ? value.toISOString() : value;
    } else if (key === 'items' && Array.isArray(value)) {
      payload[key] = value.map((item) => ({ ...item }));
    } else {
      payload[key] = value;
    }
  }
  return payload;
}

function serializePurchaseOrderResult(order: any): any {
  if (!order || typeof order !== 'object') return order;
  const decimalFields = ['quantityDecimal', 'unitPriceDecimal', 'totalPriceDecimal', 'receivedQuantityDecimal'];
  return {
    ...order,
    items: Array.isArray(order.items)
      ? order.items.map((item: any) => Object.fromEntries(Object.entries(item).map(([key, value]) => [
        key,
        decimalFields.includes(key) && value !== null && value !== undefined ? String(value) : value,
      ])))
      : order.items,
  };
}

function assertDraftEditAllowed(order: any, actor: ProcurementActor): void {
  if (order.status !== PurchaseOrderStatus.DRAFT) {
    throw new ConflictError('Only draft purchase orders can be edited', 'PROCUREMENT_DRAFT_REQUIRED');
  }
  if (actor.role === UserRole.TECHNICIAN && order.createdById && order.createdById !== actor.id) {
    throw new ForbiddenError('Only the purchase-order creator or a manager may edit it', 'PROCUREMENT_EDIT_FORBIDDEN');
  }
}

/**
 * The old PurchaseOrderItem.quantity column is an integer compatibility
 * mirror.  Keep it populated for representable legacy rows, but never round a
 * fractional Decimal into it.  The nullable mirror migration makes `null` an
 * explicit and safe compatibility value while quantityDecimal remains the
 * authoritative field.
 */
function legacyIntegerOrNull(value: Prisma.Decimal): number | null {
  if (!value.isInteger() || value.greaterThan(2_147_483_647)) return null;
  return value.toNumber();
}

async function assertFacilityAccess(db: TenantPrismaClient, actor: ProcurementActor, facilityId: string): Promise<void> {
  const facility = await db.facility.findFirst({ where: { id: facilityId, companyId: actor.companyId, isActive: true, deletedAt: null }, select: { id: true } });
  if (!facility) throw new NotFoundError('Facility not found', 'FACILITY_NOT_FOUND');
  if (isAdmin(actor.role)) return;
  const assignment = await db.facilityAssignment.findFirst({ where: { companyId: actor.companyId, facilityId, userId: actor.id }, select: { id: true } });
  if (!assignment) throw new ForbiddenError('No access to this facility', 'FACILITY_ACCESS_DENIED');
}

function commandBase(
  actor: ProcurementActor,
  input: Omit<ProcurementCommandInput, 'companyId'> & { companyId?: string },
): ProcurementCommandInput {
  return { ...input, companyId: input.companyId ?? actor.companyId } as ProcurementCommandInput;
}

function requestPayload(body: unknown): { facilityId: string; reason: string; items: Array<{ inventoryItemId: string; quantity: string }> } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestError('Request body must be an object', 'PROCUREMENT_INVALID_INPUT');
  const value = body as Record<string, unknown>;
  assertExactFields(value, new Set(['facilityId', 'reason', 'items']));
  const facilityId = text(value.facilityId, 'facilityId', 100)!;
  const reason = text(value.reason, 'reason', 1000)!;
  if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 50) {
    throw new BadRequestError('items must contain 1-50 entries', 'PROCUREMENT_INVALID_INPUT');
  }
  const items = value.items.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestError(`items[${index}] is invalid`, 'PROCUREMENT_INVALID_INPUT');
    const item = raw as Record<string, unknown>;
    assertExactFields(item, new Set(['inventoryItemId', 'quantity']));
    const inventoryItemId = text(item.inventoryItemId, `items[${index}].inventoryItemId`, 100)!;
    let quantity: string;
    try { quantity = parseQuantityDecimalString(item.quantity); } catch { throw new BadRequestError(`items[${index}].quantity is invalid`, 'INVALID_DECIMAL'); }
    return { inventoryItemId, quantity };
  });
  if (new Set(items.map((item) => item.inventoryItemId)).size !== items.length) {
    throw new BadRequestError('An inventory item may appear only once per request', 'PROCUREMENT_DUPLICATE_ITEM');
  }
  return { facilityId, reason, items };
}

async function loadRequest(db: TenantPrismaClient, actor: ProcurementActor, id: string): Promise<any> {
  const request = await db.materialRequest.findFirst({
    where: { id, companyId: actor.companyId },
    include: {
      facility: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, name: true, email: true } },
      items: { include: { inventoryItem: { select: { id: true, name: true, unit: true, partNumber: true } } } },
      purchaseOrder: { select: { id: true, poNumber: true, status: true } },
    },
  });
  if (!request) throw new NotFoundError('Material request not found', 'MATERIAL_REQUEST_NOT_FOUND');
  await assertFacilityAccess(db, actor, request.facilityId);
  return request;
}

async function loadOrder(db: TenantPrismaClient, actor: ProcurementActor, id: string): Promise<any> {
  const order = await db.purchaseOrder.findFirst({
    where: { id, companyId: actor.companyId },
    include: {
      facility: { select: { id: true, name: true } },
      items: true,
      materialRequest: { select: { id: true, requestedById: true } },
    },
  });
  if (!order) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
  await assertFacilityAccess(db, actor, order.facilityId);
  return order;
}

/**
 * Re-read the aggregate and its approval scope on the transaction-bound
 * client. The route/service preflight is intentionally retained for fast
 * failures, but it cannot be the final decision when a manager assignment is
 * added or removed while the command is waiting on its idempotency lock.
 */
async function authorizeMaterialRequestApprovalInTransaction(
  tx: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
): Promise<void> {
  const request = await tx.materialRequest.findFirst({
    where: { id, companyId: actor.companyId },
    select: { companyId: true, facilityId: true, requestedById: true },
  });
  if (!request) throw new NotFoundError('Material request not found', 'MATERIAL_REQUEST_NOT_FOUND');
  await assertCanApproveMaterialRequest(tx, actor, request);
}

async function authorizePurchaseOrderApprovalInTransaction(
  tx: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
): Promise<void> {
  const order = await tx.purchaseOrder.findFirst({
    where: { id, companyId: actor.companyId },
    select: {
      companyId: true,
      facilityId: true,
      createdById: true,
      submittedById: true,
      materialRequest: { select: { requestedById: true } },
    },
  });
  if (!order) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
  await assertCanApprovePurchaseOrder(tx, actor, order);
}

async function authorizePurchaseOrderInventoryMappingInTransaction(
  tx: TenantPrismaClient,
  actor: ProcurementActor,
  purchaseOrderId: string,
): Promise<void> {
  if (!([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as string[]).includes(actor.role)) {
    throw new ForbiddenError('Manager or administrator permission is required to map inventory', 'PROCUREMENT_MAPPING_FORBIDDEN');
  }
  const order = await tx.purchaseOrder.findFirst({
    where: { id: purchaseOrderId, companyId: actor.companyId },
    select: { id: true, facilityId: true, status: true },
  });
  if (!order) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
  await assertFacilityAccess(tx, actor, order.facilityId);
}

async function authorizeMaterialRequestLifecycleInTransaction(
  tx: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
  code: string,
): Promise<void> {
  const request = await tx.materialRequest.findFirst({
    where: { id, companyId: actor.companyId },
    select: { requestedById: true },
  });
  if (!request) throw new NotFoundError('Material request not found', 'MATERIAL_REQUEST_NOT_FOUND');
  assertMaterialRequestLifecycleActor(actor, request, code);
}

async function authorizePurchaseOrderManagerInTransaction(
  tx: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
  code: string,
): Promise<void> {
  assertManager(actor, code);
  const order = await tx.purchaseOrder.findFirst({
    where: { id, companyId: actor.companyId },
    select: { id: true },
  });
  if (!order) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
}

/**
 * Prisma Decimal values must never be allowed to leak into a JSON command
 * result.  Keeping the wire value as a canonical decimal string also makes a
 * first response byte-for-byte compatible with an idempotent replay.
 */
function serializeMaterialRequestResult(request: any): any {
  if (!request || typeof request !== 'object') return request;
  return {
    ...request,
    items: Array.isArray(request.items)
      ? request.items.map((item: any) => ({
        ...item,
        quantity: item.quantity === null || item.quantity === undefined ? item.quantity : String(item.quantity),
      }))
      : request.items,
  };
}

export async function createMaterialRequestDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  body: unknown,
  idempotencyKey: string,
) {
  assertMaterialRequestWriter(actor, 'PROCUREMENT_REQUEST_FORBIDDEN');
  const input = requestPayload(body);
  await assertFacilityAccess(db, actor, input.facilityId);
  const requestId = crypto.randomUUID();
  const command = commandBase(actor, {
    idempotencyKey: idempotency(idempotencyKey),
    commandType: ProcurementCommandType.MATERIAL_REQUEST_CREATE,
    facilityId: input.facilityId,
    materialRequestId: requestId,
    payload: input,
  });
  return executeProcurementCommand(db, actor, command, async () => {
    const approvers = await resolveMaterialRequestApprovers(db, { companyId: actor.companyId, facilityId: input.facilityId, requesterId: actor.id });
    if (approvers.eligibleIds.length === 0) throw new ConflictError('No eligible procurement approver remains', 'NO_ELIGIBLE_APPROVER');
    return undefined;
  }, async (tx, commandId, preparedRequest) => {
    if (!preparedRequest) throw new ConflictError('Material request was not prepared', 'PROCUREMENT_REQUEST_PREPARATION_FAILED');
    const request = preparedRequest as any;
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: input.facilityId, materialRequestId: request.id, action: ProcurementAuditAction.CREATE, toState: MaterialRequestStatus.DRAFT, metadata: { commandId } });
    return serializeMaterialRequestResult(request);
  }, {
    // The FK contract requires materialRequestId to already exist when the
    // command row is inserted.  Preparation and command creation share one
    // transaction, and the advisory lock serializes same-key creators so a
    // losing request cannot be duplicated before it replays the winner.
    prepare: async (tx) => {
    const items = await tx.inventoryItem.findMany({
      where: { companyId: actor.companyId, facilityId: input.facilityId, deletedAt: null, id: { in: input.items.map((item) => item.inventoryItemId) } },
      select: { id: true, name: true, unit: true, partNumber: true },
    });
    const byId = new Map<string, { id: string; name: string; unit: string; partNumber: string | null }>(
      (items as Array<{ id: string; name: string; unit: string; partNumber: string | null }>).map((item) => [item.id, item]),
    );
    if (byId.size !== input.items.length) throw new NotFoundError('Every requested item must belong to the selected facility', 'INVENTORY_ITEM_NOT_FOUND');
    const request = await tx.materialRequest.create({
      data: {
        id: requestId,
        companyId: actor.companyId,
        facilityId: input.facilityId,
        requestedById: actor.id,
        reason: input.reason,
        status: MaterialRequestStatus.DRAFT,
        items: { create: input.items.map((item) => {
          const inventory = byId.get(item.inventoryItemId)!;
          // The nested relation supplies materialRequestId + companyId from
          // the parent.  Passing companyId here forces Prisma down the
          // unchecked input path and fails at runtime because the checked
          // nested create intentionally owns that composite relation.
          return { inventoryItemId: inventory.id, quantity: toPrismaDecimal(item.quantity as any), unitSnapshot: inventory.unit, itemNameSnapshot: inventory.name, partNumberSnapshot: inventory.partNumber };
        }) },
      },
      include: { items: true },
    });
    return request;
    },
    lockIdempotencyKey: true,
    // If preparation/handler fails, the request and command roll back
    // together.  A FAILED command would violate its non-null parent FK.
    persistFailedCommand: false,
  });
}

/**
 * Create a draft purchase order exactly once. The PO is prepared in the same
 * transaction as its command row, so the composite parent FK remains strict
 * and a failed preparation cannot leave an orphaned command or half-created
 * order. The route never accepts the generated aggregate id.
 */
export async function createPurchaseOrderDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  body: unknown,
  key: string,
) {
  const createRoles: UserRole[] = [UserRole.TECHNICIAN, UserRole.MANAGER, ...ADMIN_ROLES];
  if (!createRoles.includes(actor.role)) {
    throw new ForbiddenError('This role cannot create a purchase order', 'PROCUREMENT_CREATE_FORBIDDEN');
  }
  const input = parseDraftPurchaseOrderPayload(body, 'create');
  const facilityId = input.facilityId!;
  await assertFacilityAccess(db, actor, facilityId);
  const purchaseOrderId = crypto.randomUUID();
  const payload = draftPayload(input);
  const command = commandBase(actor, {
    idempotencyKey: idempotency(key),
    commandType: ProcurementCommandType.PURCHASE_ORDER_CREATE,
    facilityId,
    purchaseOrderId,
    payload,
  });
  return executeProcurementCommand(db, actor, command, async () => {
    await assertFacilityAccess(db, actor, facilityId);
  }, async (tx, commandId, preparedOrder) => {
    if (!preparedOrder) throw new ConflictError('Purchase order was not prepared', 'PROCUREMENT_PO_PREPARATION_FAILED');
    const order = preparedOrder as any;
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId,
      purchaseOrderId: order.id,
      action: ProcurementAuditAction.CREATE,
      toState: PurchaseOrderStatus.DRAFT,
      metadata: { commandId },
    });
    return serializePurchaseOrderResult(order);
  }, {
    prepare: async (tx) => purchaseOrderService.create(tx, actor.companyId, actor.id, {
      ...input,
      id: purchaseOrderId,
      createdById: actor.id,
      createdByName: actor.name,
      // The service's create contract requires a concrete facility and vendor
      // name; both are guaranteed by the parser above.
      facilityId,
      vendorName: input.vendorName!,
      items: input.items!,
    } as any),
    lockIdempotencyKey: true,
    persistFailedCommand: false,
  });
}

/**
 * Edit a DRAFT PO with the same durable command boundary as state
 * transitions. The expected version is checked in the transaction and the
 * command key makes a retried HTTP request replay the exact committed result.
 */
export async function updatePurchaseOrderDraftDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
  expected: unknown,
  body: unknown,
  key: string,
) {
  const version = expectedVersion(expected);
  const input = parseDraftPurchaseOrderPayload(body, 'update');
  const order = await loadOrder(db, actor, id);
  assertDraftEditAllowed(order, actor);
  const payload = { expectedVersion: String(version), changes: draftPayload(input) };
  const command = commandBase(actor, {
    idempotencyKey: idempotency(key),
    commandType: ProcurementCommandType.PURCHASE_ORDER_UPDATE,
    facilityId: order.facilityId,
    purchaseOrderId: id,
    expectedVersion: version,
    payload,
  });
  const authorize = async () => {
    const latest = await loadOrder(db, actor, id);
    assertDraftEditAllowed(latest, actor);
  };
  return executeProcurementCommand(db, actor, command, authorize, async (tx, commandId) => {
    const updated = await purchaseOrderService.update(
      tx,
      actor.companyId,
      id,
      input as any,
      true,
      version,
    );
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId: order.facilityId,
      purchaseOrderId: id,
      action: ProcurementAuditAction.UPDATE,
      fromState: PurchaseOrderStatus.DRAFT,
      toState: PurchaseOrderStatus.DRAFT,
      metadata: { commandId, expectedVersion: version },
    });
    return serializePurchaseOrderResult(updated);
  }, { lockIdempotencyKey: true });
}

export async function submitMaterialRequestDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, key: string) {
  assertMaterialRequestWriter(actor, 'PROCUREMENT_SUBMIT_FORBIDDEN');
  const version = expectedVersion(expected);
  const request = await loadRequest(db, actor, id);
  if (request.requestedById !== actor.id && !isAdmin(actor.role) && actor.role !== UserRole.MANAGER) throw new ForbiddenError('Only the requester or an approver may submit this request', 'PROCUREMENT_SUBMIT_FORBIDDEN');
  const approvers = await resolveMaterialRequestApprovers(db, { companyId: actor.companyId, facilityId: request.facilityId, requesterId: request.requestedById });
  if (approvers.eligibleIds.length === 0) throw new ConflictError('No eligible procurement approver remains', 'NO_ELIGIBLE_APPROVER');
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.MATERIAL_REQUEST_SUBMIT, facilityId: request.facilityId, materialRequestId: id, expectedVersion: version, payload: { expectedVersion: String(version) } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    // Re-resolve the manager-first recipient set inside the same transaction
    // as the state change. A manager assignment can change after preflight;
    // notifications must never silently fall back to admins on stale data.
    const liveApprovers = await resolveMaterialRequestApprovers(tx as TenantPrismaClient, {
      companyId: actor.companyId,
      facilityId: request.facilityId,
      requesterId: request.requestedById,
    });
    if (liveApprovers.eligibleIds.length === 0) throw new ConflictError('No eligible procurement approver remains', 'NO_ELIGIBLE_APPROVER');
    const updated = await tx.materialRequest.updateMany({ where: { id, companyId: actor.companyId, status: MaterialRequestStatus.DRAFT, version }, data: { status: MaterialRequestStatus.PENDING_APPROVAL, submittedAt: new Date(), version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: request.facilityId, materialRequestId: id, action: ProcurementAuditAction.SUBMIT, fromState: MaterialRequestStatus.DRAFT, toState: MaterialRequestStatus.PENDING_APPROVAL, metadata: { commandId } });
    await writeProcurementOutbox(tx, actor, actor.companyId, request.facilityId, commandId, liveApprovers.eligibleIds.map((userId) => ({ userId, actionUrl: `/material-requests/${id}`, title: 'Material request needs approval', message: `${request.requestedBy.name} requested material`, eventType: 'MATERIAL_REQUEST_SUBMITTED', payload: { i18nKey: 'notifications.events.materialRequestSubmitted', i18nParams: { requester: request.requestedBy.name } } })));
    return tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  });
}

export async function approveMaterialRequestDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, key: string) {
  const version = expectedVersion(expected);
  const request = await loadRequest(db, actor, id);
  await assertCanApproveMaterialRequest(db, actor, request);
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.MATERIAL_REQUEST_APPROVE, facilityId: request.facilityId, materialRequestId: id, expectedVersion: version, payload: { expectedVersion: String(version) } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const updated = await tx.materialRequest.updateMany({ where: { id, companyId: actor.companyId, status: MaterialRequestStatus.PENDING_APPROVAL, version }, data: { status: MaterialRequestStatus.APPROVED, approvedById: actor.id, approvedAt: new Date(), rejectionReason: null, version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: request.facilityId, materialRequestId: id, action: ProcurementAuditAction.APPROVE, fromState: MaterialRequestStatus.PENDING_APPROVAL, toState: MaterialRequestStatus.APPROVED, metadata: { commandId } });
    await writeProcurementOutbox(tx, actor, actor.companyId, request.facilityId, commandId, [{ userId: request.requestedById, actionUrl: `/material-requests/${id}`, title: 'Material request approved', message: 'Your material request was approved', eventType: 'MATERIAL_REQUEST_APPROVED', payload: { i18nKey: 'notifications.events.materialRequestApproved' } }]);
    return tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    authorizeInTransaction: (tx) => authorizeMaterialRequestApprovalInTransaction(tx as TenantPrismaClient, actor, id),
  });
}

export async function rejectMaterialRequestDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, reason: unknown, key: string) {
  const version = expectedVersion(expected);
  const rejectionReason = text(reason, 'reason', 1000)!;
  const request = await loadRequest(db, actor, id);
  await assertCanApproveMaterialRequest(db, actor, request);
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.MATERIAL_REQUEST_REJECT, facilityId: request.facilityId, materialRequestId: id, expectedVersion: version, payload: { expectedVersion: String(version), reason: rejectionReason } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const updated = await tx.materialRequest.updateMany({ where: { id, companyId: actor.companyId, status: MaterialRequestStatus.PENDING_APPROVAL, version }, data: { status: MaterialRequestStatus.REJECTED, approvedById: actor.id, approvedAt: new Date(), rejectionReason, version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: request.facilityId, materialRequestId: id, action: ProcurementAuditAction.REJECT, fromState: MaterialRequestStatus.PENDING_APPROVAL, toState: MaterialRequestStatus.REJECTED, reason: rejectionReason, metadata: { commandId } });
    await writeProcurementOutbox(tx, actor, actor.companyId, request.facilityId, commandId, [{ userId: request.requestedById, actionUrl: `/material-requests/${id}`, title: 'Material request rejected', message: rejectionReason, eventType: 'MATERIAL_REQUEST_REJECTED', payload: { reason: rejectionReason, i18nKey: 'notifications.events.materialRequestRejected' } }]);
    return tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    authorizeInTransaction: (tx) => authorizeMaterialRequestApprovalInTransaction(tx as TenantPrismaClient, actor, id),
  });
}

export async function reopenMaterialRequestDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
  expected: unknown,
  key: string,
) {
  const version = expectedVersion(expected);
  const request = await loadRequest(db, actor, id);
  assertMaterialRequestLifecycleActor(actor, request, 'PROCUREMENT_REOPEN_FORBIDDEN');
  const command = commandBase(actor, {
    idempotencyKey: idempotency(key),
    commandType: ProcurementCommandType.MATERIAL_REQUEST_REOPEN,
    facilityId: request.facilityId,
    materialRequestId: id,
    expectedVersion: version,
    payload: { expectedVersion: String(version) },
  });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const current = await tx.materialRequest.findFirst({
      where: { id, companyId: actor.companyId },
      select: { status: true, version: true, requestedById: true, facilityId: true },
    });
    if (!current || current.status !== MaterialRequestStatus.REJECTED || current.version !== version) {
      throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    }
    const updated = await tx.materialRequest.updateMany({
      where: { id, companyId: actor.companyId, status: MaterialRequestStatus.REJECTED, version },
      data: {
        status: MaterialRequestStatus.DRAFT,
        rejectionReason: null,
        approvedById: null,
        approvedAt: null,
        submittedAt: null,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId: current.facilityId,
      materialRequestId: id,
      action: ProcurementAuditAction.REOPEN,
      fromState: MaterialRequestStatus.REJECTED,
      toState: MaterialRequestStatus.DRAFT,
      metadata: { commandId },
    });
    const recipients = current.requestedById !== actor.id
      ? [{
        userId: current.requestedById,
        actionUrl: `/material-requests/${id}`,
        title: 'Material request reopened',
        message: 'Your rejected material request was reopened as a draft',
        eventType: 'MATERIAL_REQUEST_REOPENED',
        payload: { i18nKey: 'notifications.events.materialRequestReopened' },
      }]
      : [];
    await writeProcurementOutbox(tx, actor, actor.companyId, current.facilityId, commandId, recipients);
    return tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    lockIdempotencyKey: true,
    authorizeInTransaction: (tx) => authorizeMaterialRequestLifecycleInTransaction(
      tx as TenantPrismaClient,
      actor,
      id,
      'PROCUREMENT_REOPEN_FORBIDDEN',
    ),
  });
}

export async function cancelMaterialRequestDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
  expected: unknown,
  key: string,
) {
  const version = expectedVersion(expected);
  const request = await loadRequest(db, actor, id);
  assertMaterialRequestLifecycleActor(actor, request, 'PROCUREMENT_CANCEL_FORBIDDEN');
  const command = commandBase(actor, {
    idempotencyKey: idempotency(key),
    commandType: ProcurementCommandType.MATERIAL_REQUEST_CANCEL,
    facilityId: request.facilityId,
    materialRequestId: id,
    expectedVersion: version,
    payload: { expectedVersion: String(version) },
  });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const current = await tx.materialRequest.findFirst({
      where: { id, companyId: actor.companyId },
      select: { status: true, version: true, requestedById: true, facilityId: true },
    });
    if (
      !current
      || ![MaterialRequestStatus.DRAFT, MaterialRequestStatus.PENDING_APPROVAL].includes(current.status)
      || current.version !== version
    ) {
      throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    }
    const updated = await tx.materialRequest.updateMany({
      where: {
        id,
        companyId: actor.companyId,
        status: { in: [MaterialRequestStatus.DRAFT, MaterialRequestStatus.PENDING_APPROVAL] },
        version,
      },
      data: { status: MaterialRequestStatus.CANCELLED, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId: current.facilityId,
      materialRequestId: id,
      action: ProcurementAuditAction.CANCEL,
      fromState: current.status,
      toState: MaterialRequestStatus.CANCELLED,
      metadata: { commandId },
    });
    const recipients = current.requestedById !== actor.id
      ? [{
        userId: current.requestedById,
        actionUrl: `/material-requests/${id}`,
        title: 'Material request cancelled',
        message: 'Your material request was cancelled',
        eventType: 'MATERIAL_REQUEST_CANCELLED',
        payload: { i18nKey: 'notifications.events.materialRequestCancelled' },
      }]
      : [];
    await writeProcurementOutbox(tx, actor, actor.companyId, current.facilityId, commandId, recipients);
    return tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    lockIdempotencyKey: true,
    authorizeInTransaction: (tx) => authorizeMaterialRequestLifecycleInTransaction(
      tx as TenantPrismaClient,
      actor,
      id,
      'PROCUREMENT_CANCEL_FORBIDDEN',
    ),
  });
}

export async function convertMaterialRequestDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, input: unknown, key: string) {
  const version = expectedVersion(expected);
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const vendorName = text(body.vendorName, 'vendorName', 255)!;
  const vendorEmail = text(body.vendorEmail, 'vendorEmail', 320, false);
  const vendorPhone = text(body.vendorPhone, 'vendorPhone', 80, false);
  const notes = text(body.notes, 'notes', 1000, false);
  const request = await loadRequest(db, actor, id);
  await assertCanApproveMaterialRequest(db, actor, request);
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.MATERIAL_REQUEST_CONVERT, facilityId: request.facilityId, materialRequestId: id, expectedVersion: version, payload: { expectedVersion: String(version), vendorName, vendorEmail, vendorPhone, notes } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const current = await tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true, purchaseOrder: true } });
    if (!current || current.status !== MaterialRequestStatus.APPROVED || current.version !== version) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    if (current.purchaseOrder) throw new ConflictError('This request already has a purchase order', 'MATERIAL_REQUEST_ALREADY_CONVERTED');
    const sourceInventoryIds = [...new Set(current.items.map((item: any) => item.inventoryItemId).filter((value: unknown): value is string => typeof value === 'string' && value.length > 0))];
    if (sourceInventoryIds.length !== current.items.length) {
      throw new ConflictError('Material request contains an invalid inventory mapping', 'MATERIAL_REQUEST_INVENTORY_SCOPE');
    }
    const activeInventory = await tx.inventoryItem.findMany({
      where: {
        id: { in: sourceInventoryIds },
        companyId: actor.companyId,
        facilityId: current.facilityId,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (activeInventory.length !== sourceInventoryIds.length || new Set(activeInventory.map((item: { id: string }) => item.id)).size !== sourceInventoryIds.length) {
      throw new ConflictError('Material request inventory is no longer active in this facility', 'MATERIAL_REQUEST_INVENTORY_SCOPE');
    }
    const commercialApprovers = await resolvePurchaseOrderApprovers(tx as TenantPrismaClient, { companyId: actor.companyId, facilityId: current.facilityId, creatorId: actor.id, submitterId: actor.id, requesterId: current.requestedById });
    if (commercialApprovers.eligibleIds.length === 0) throw new ConflictError('No eligible commercial approver remains', 'NO_ELIGIBLE_COMMERCIAL_APPROVER');
    const poId = crypto.randomUUID();
    const po = await tx.purchaseOrder.create({
      data: {
        id: poId,
        companyId: actor.companyId,
        facilityId: current.facilityId,
        poNumber: `PO-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        vendorName,
        vendorEmail,
        vendorPhone,
        status: PurchaseOrderStatus.PENDING_APPROVAL,
        totalAmount: 0,
        currency: 'USD',
        notes: notes ?? current.reason,
        materialRequestId: id,
        createdById: actor.id,
        createdByNameSnapshot: actor.name,
        submittedById: actor.id,
        submittedByNameSnapshot: actor.name,
        version: 1,
        items: { create: buildNestedPurchaseOrderItems(current.items.map((item: any) => {
          const quantity = item.quantity.toString();
          const quantityDecimal = toPrismaDecimal(quantity as any);
          return { companyId: actor.companyId, facilityId: current.facilityId, description: `${item.itemNameSnapshot}${item.partNumberSnapshot ? ` (${item.partNumberSnapshot})` : ''}`, quantity: legacyIntegerOrNull(quantityDecimal), unitPrice: 0, totalPrice: 0, receivedQty: 0, quantityDecimal, unitPriceDecimal: new Prisma.Decimal('0'), totalPriceDecimal: new Prisma.Decimal('0'), receivedQuantityDecimal: new Prisma.Decimal('0'), inventoryItemId: item.inventoryItemId, inventoryDisposition: 'STOCK' };
        }), actor.companyId, current.facilityId) },
      },
      include: { items: true },
    });
    const updated = await tx.materialRequest.updateMany({ where: { id, companyId: actor.companyId, status: MaterialRequestStatus.APPROVED, version }, data: { status: MaterialRequestStatus.CONVERTED, convertedAt: new Date(), convertedById: actor.id, version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Request was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: current.facilityId, materialRequestId: id, action: ProcurementAuditAction.CONVERT, fromState: MaterialRequestStatus.APPROVED, toState: MaterialRequestStatus.CONVERTED, metadata: { commandId, purchaseOrderId: po.id } });
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: current.facilityId, purchaseOrderId: po.id, action: ProcurementAuditAction.CREATE, toState: PurchaseOrderStatus.PENDING_APPROVAL, metadata: { commandId, materialRequestId: id } });
    await writeProcurementOutbox(tx, actor, actor.companyId, current.facilityId, commandId, commercialApprovers.eligibleIds.map((userId) => ({ userId, actionUrl: `/purchase-orders/${po.id}`, title: 'Purchase order needs approval', message: `Purchase order ${po.poNumber} is ready for approval`, eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED', payload: { i18nKey: 'notifications.events.purchaseOrderApprovalRequired', i18nParams: { number: po.poNumber } } })));
    await writeProcurementOutbox(tx, actor, actor.companyId, current.facilityId, commandId, [{
      userId: current.requestedById,
      actionUrl: `/purchase-orders/${po.id}`,
      title: 'Material request converted',
      message: `Your material request was converted to purchase order ${po.poNumber}`,
      eventType: 'MATERIAL_REQUEST_CONVERTED',
      payload: {
        purchaseOrderId: po.id, materialRequestId: id,
        i18nKey: 'notifications.events.materialRequestConverted', i18nParams: { number: po.poNumber },
      },
    }]);
    return po;
  }, {
    authorizeInTransaction: (tx) => authorizeMaterialRequestApprovalInTransaction(tx as TenantPrismaClient, actor, id),
  });
}

/**
 * Resolves a legacy material-request PO line exactly once.  The mapping is a
 * durable procurement command rather than an ad-hoc update so retries retain
 * their audit evidence and cannot race a receipt into a different catalogue
 * item.  Only a manager or administrator may make this historical decision.
 */
export async function mapPurchaseOrderItemInventoryDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  purchaseOrderId: string,
  itemId: string,
  input: unknown,
) {
  if (!([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as string[]).includes(actor.role)) {
    throw new ForbiddenError('Manager or administrator permission is required to map inventory', 'PROCUREMENT_MAPPING_FORBIDDEN');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestError('Mapping body must be an object', 'PROCUREMENT_INVALID_INPUT');
  }
  const body = input as Record<string, unknown>;
  assertExactFields(body, new Set(['inventoryItemId', 'expectedItemVersion', 'idempotencyKey']));
  const inventoryItemId = text(body.inventoryItemId, 'inventoryItemId', 100)!;
  const version = expectedVersion(body.expectedItemVersion);
  const key = idempotency(body.idempotencyKey);
  const order = await loadOrder(db, actor, purchaseOrderId);
  const command = commandBase(actor, {
    idempotencyKey: key,
    commandType: ProcurementCommandType.PURCHASE_ORDER_UPDATE,
    facilityId: order.facilityId,
    purchaseOrderId,
    expectedVersion: version,
    payload: { purchaseOrderItemId: itemId, inventoryItemId, expectedItemVersion: String(version), operation: 'MAP_INVENTORY' },
  });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const currentOrder = await tx.purchaseOrder.findFirst({
      where: { id: purchaseOrderId, companyId: actor.companyId },
      select: { id: true, facilityId: true, status: true },
    });
    if (!currentOrder || currentOrder.facilityId !== order.facilityId) throw new NotFoundError('Purchase order not found', 'PURCHASE_ORDER_NOT_FOUND');
    if ([PurchaseOrderStatus.RECEIVED, PurchaseOrderStatus.CANCELLED].includes(currentOrder.status)) {
      throw new ConflictError('Terminal purchase orders cannot be remapped', 'PROCUREMENT_MAPPING_STATE_CONFLICT');
    }
    const line = await tx.purchaseOrderItem.findFirst({
      where: { id: itemId, purchaseOrderId, companyId: actor.companyId, facilityId: currentOrder.facilityId },
      select: { id: true, inventoryDisposition: true, version: true, receivedQuantityDecimal: true },
    });
    if (!line) throw new NotFoundError('Purchase-order item not found', 'PURCHASE_ORDER_ITEM_NOT_FOUND');
    if (line.inventoryDisposition !== 'UNRESOLVED') {
      throw new ConflictError('Purchase-order item inventory mapping is already resolved', 'INVENTORY_MAPPING_ALREADY_RESOLVED');
    }
    if (line.version !== version) throw new ConflictError('Purchase-order item was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    if (!new Prisma.Decimal(line.receivedQuantityDecimal ?? 0).isZero()) {
      throw new ConflictError('Received purchase-order items cannot be remapped', 'PROCUREMENT_MAPPING_STATE_CONFLICT');
    }
    const currentInventory = await tx.inventoryItem.findFirst({
      where: { id: inventoryItemId, companyId: actor.companyId, facilityId: currentOrder.facilityId, deletedAt: null },
      select: { id: true },
    });
    if (!currentInventory) throw new ConflictError('Inventory item is unavailable for this facility', 'INVENTORY_MAPPING_NOT_FOUND');
    const updated = await tx.purchaseOrderItem.updateMany({
      where: {
        id: itemId,
        purchaseOrderId,
        companyId: actor.companyId,
        facilityId: currentOrder.facilityId,
        inventoryDisposition: 'UNRESOLVED',
        version,
        receivedQuantityDecimal: new Prisma.Decimal(0),
      },
      data: { inventoryDisposition: 'STOCK', inventoryItemId, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new ConflictError('Purchase-order item was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId: currentOrder.facilityId,
      purchaseOrderId,
      action: ProcurementAuditAction.MAP_INVENTORY,
      fromState: 'UNRESOLVED',
      toState: 'STOCK',
      metadata: { purchaseOrderItemId: itemId, inventoryItemId, commandId },
    });
    return { id: itemId, purchaseOrderId, inventoryDisposition: 'STOCK', inventoryItemId, version: version + 1 };
  }, {
    authorizeInTransaction: (tx) => authorizePurchaseOrderInventoryMappingInTransaction(tx as TenantPrismaClient, actor, purchaseOrderId),
  });
}

export async function submitPurchaseOrderDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, key: string) {
  const version = expectedVersion(expected);
  const order = await loadOrder(db, actor, id);
  if (!([UserRole.TECHNICIAN, UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as string[]).includes(actor.role)) {
    throw new ForbiddenError('This role cannot submit a purchase order', 'PROCUREMENT_SUBMIT_FORBIDDEN');
  }
  if (actor.role === UserRole.TECHNICIAN && order.createdById !== actor.id) {
    throw new ForbiddenError('Only the purchase-order creator or a manager may submit it', 'PROCUREMENT_SUBMIT_FORBIDDEN');
  }
  const requesterId = order.materialRequest?.requestedById ?? null;
  const approvers = await resolvePurchaseOrderApprovers(db, { companyId: actor.companyId, facilityId: order.facilityId, creatorId: order.createdById, submitterId: actor.id, requesterId });
  if (approvers.eligibleIds.length === 0) throw new ConflictError('No eligible commercial approver remains', 'NO_ELIGIBLE_COMMERCIAL_APPROVER');
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.PURCHASE_ORDER_SUBMIT, facilityId: order.facilityId, purchaseOrderId: id, expectedVersion: version, payload: { expectedVersion: String(version) } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    // Resolve recipients again on the transaction client so a manager
    // assignment added after preflight suppresses the admin fallback path.
    const liveApprovers = await resolvePurchaseOrderApprovers(tx as TenantPrismaClient, {
      companyId: actor.companyId,
      facilityId: order.facilityId,
      creatorId: order.createdById,
      submitterId: actor.id,
      requesterId,
    });
    if (liveApprovers.eligibleIds.length === 0) throw new ConflictError('No eligible commercial approver remains', 'NO_ELIGIBLE_COMMERCIAL_APPROVER');
    const updated = await tx.purchaseOrder.updateMany({ where: { id, companyId: actor.companyId, status: PurchaseOrderStatus.DRAFT, version }, data: { status: PurchaseOrderStatus.PENDING_APPROVAL, submittedById: actor.id, submittedByNameSnapshot: actor.name, version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: order.facilityId, purchaseOrderId: id, action: ProcurementAuditAction.SUBMIT, fromState: PurchaseOrderStatus.DRAFT, toState: PurchaseOrderStatus.PENDING_APPROVAL, metadata: { commandId } });
    await writeProcurementOutbox(tx, actor, actor.companyId, order.facilityId, commandId, liveApprovers.eligibleIds.map((userId) => ({ userId, actionUrl: `/purchase-orders/${id}`, title: 'Purchase order needs approval', message: `${order.poNumber} needs approval`, eventType: 'PURCHASE_ORDER_APPROVAL_REQUIRED', payload: { i18nKey: 'notifications.events.purchaseOrderApprovalRequired', i18nParams: { number: order.poNumber } } })));
    return tx.purchaseOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  });
}

export async function approvePurchaseOrderDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, key: string) {
  const version = expectedVersion(expected);
  const order = await loadOrder(db, actor, id);
  await assertCanApprovePurchaseOrder(db, actor, { companyId: order.companyId, facilityId: order.facilityId, createdById: order.createdById, submittedById: order.submittedById, requesterId: order.materialRequest?.requestedById });
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.PURCHASE_ORDER_APPROVE, facilityId: order.facilityId, purchaseOrderId: id, expectedVersion: version, payload: { expectedVersion: String(version) } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const updated = await tx.purchaseOrder.updateMany({ where: { id, companyId: actor.companyId, status: PurchaseOrderStatus.PENDING_APPROVAL, version }, data: { status: PurchaseOrderStatus.APPROVED, approvedById: actor.id, approvedByNameSnapshot: actor.name, approvedBy: actor.id, approvedAt: new Date(), version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: order.facilityId, purchaseOrderId: id, action: ProcurementAuditAction.APPROVE, fromState: PurchaseOrderStatus.PENDING_APPROVAL, toState: PurchaseOrderStatus.APPROVED, metadata: { commandId } });
    const recipients = order.materialRequest?.requestedById ? [{ userId: order.materialRequest.requestedById, actionUrl: `/purchase-orders/${id}`, title: 'Purchase order approved', message: `${order.poNumber} was approved`, eventType: 'PURCHASE_ORDER_APPROVED', payload: { i18nKey: 'notifications.events.purchaseOrderApproved', i18nParams: { number: order.poNumber } } }] : [];
    await writeProcurementOutbox(tx, actor, actor.companyId, order.facilityId, commandId, recipients);
    return tx.purchaseOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    authorizeInTransaction: (tx) => authorizePurchaseOrderApprovalInTransaction(tx as TenantPrismaClient, actor, id),
  });
}

export async function rejectPurchaseOrderDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, reason: unknown, key: string) {
  const version = expectedVersion(expected);
  const rejectionReason = text(reason, 'reason', 1000)!;
  const order = await loadOrder(db, actor, id);
  await assertCanApprovePurchaseOrder(db, actor, { companyId: order.companyId, facilityId: order.facilityId, createdById: order.createdById, submittedById: order.submittedById, requesterId: order.materialRequest?.requestedById });
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.PURCHASE_ORDER_REJECT, facilityId: order.facilityId, purchaseOrderId: id, expectedVersion: version, payload: { expectedVersion: String(version), reason: rejectionReason } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const updated = await tx.purchaseOrder.updateMany({ where: { id, companyId: actor.companyId, status: PurchaseOrderStatus.PENDING_APPROVAL, version }, data: { status: PurchaseOrderStatus.REJECTED, rejectionReason, version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: order.facilityId, purchaseOrderId: id, action: ProcurementAuditAction.REJECT, fromState: PurchaseOrderStatus.PENDING_APPROVAL, toState: PurchaseOrderStatus.REJECTED, reason: rejectionReason, metadata: { commandId } });
    const recipients = order.createdById ? [{ userId: order.createdById, actionUrl: `/purchase-orders/${id}`, title: 'Purchase order rejected', message: rejectionReason, eventType: 'PURCHASE_ORDER_REJECTED', payload: { i18nKey: 'notifications.events.purchaseOrderRejected' } }] : [];
    await writeProcurementOutbox(tx, actor, actor.companyId, order.facilityId, commandId, recipients);
    return tx.purchaseOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    authorizeInTransaction: (tx) => authorizePurchaseOrderApprovalInTransaction(tx as TenantPrismaClient, actor, id),
  });
}

export async function reopenPurchaseOrderDurable(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  id: string,
  expected: unknown,
  key: string,
) {
  assertManager(actor, 'PROCUREMENT_REOPEN_FORBIDDEN');
  const version = expectedVersion(expected);
  const order = await loadOrder(db, actor, id);
  const command = commandBase(actor, {
    idempotencyKey: idempotency(key),
    commandType: ProcurementCommandType.PURCHASE_ORDER_REOPEN,
    facilityId: order.facilityId,
    purchaseOrderId: id,
    expectedVersion: version,
    payload: { expectedVersion: String(version) },
  });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const current = await tx.purchaseOrder.findFirst({
      where: { id, companyId: actor.companyId },
      select: { status: true, version: true, facilityId: true, createdById: true, poNumber: true },
    });
    if (!current || current.status !== PurchaseOrderStatus.REJECTED || current.version !== version) {
      throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    }
    const updated = await tx.purchaseOrder.updateMany({
      where: { id, companyId: actor.companyId, status: PurchaseOrderStatus.REJECTED, version },
      data: {
        status: PurchaseOrderStatus.DRAFT,
        rejectionReason: null,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1) throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId: current.facilityId,
      purchaseOrderId: id,
      action: ProcurementAuditAction.REOPEN,
      fromState: PurchaseOrderStatus.REJECTED,
      toState: PurchaseOrderStatus.DRAFT,
      metadata: { commandId },
    });
    const recipients = current.createdById && current.createdById !== actor.id
      ? [{
        userId: current.createdById,
        actionUrl: `/purchase-orders/${id}`,
        title: 'Purchase order reopened',
        message: `${current.poNumber} was reopened as a draft`,
        eventType: 'PURCHASE_ORDER_REOPENED',
        payload: { i18nKey: 'notifications.events.purchaseOrderReopened', i18nParams: { number: current.poNumber } },
      }]
      : [];
    await writeProcurementOutbox(tx, actor, actor.companyId, current.facilityId, commandId, recipients);
    return tx.purchaseOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    lockIdempotencyKey: true,
    authorizeInTransaction: (tx) => authorizePurchaseOrderManagerInTransaction(
      tx as TenantPrismaClient,
      actor,
      id,
      'PROCUREMENT_REOPEN_FORBIDDEN',
    ),
  });
}

export async function sendPurchaseOrderDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, key: string) {
  const version = expectedVersion(expected);
  const order = await loadOrder(db, actor, id);
  if (!isAdmin(actor.role) && actor.role !== UserRole.MANAGER) throw new ForbiddenError('Manager or administrator permission is required', 'PROCUREMENT_SEND_FORBIDDEN');
  const command = commandBase(actor, { idempotencyKey: idempotency(key), commandType: ProcurementCommandType.PURCHASE_ORDER_SEND, facilityId: order.facilityId, purchaseOrderId: id, expectedVersion: version, payload: { expectedVersion: String(version) } });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const updated = await tx.purchaseOrder.updateMany({ where: { id, companyId: actor.companyId, status: PurchaseOrderStatus.APPROVED, version }, data: { status: PurchaseOrderStatus.SENT, version: { increment: 1 } } });
    if (updated.count !== 1) throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, { companyId: actor.companyId, facilityId: order.facilityId, purchaseOrderId: id, action: ProcurementAuditAction.SEND, fromState: PurchaseOrderStatus.APPROVED, toState: PurchaseOrderStatus.SENT, metadata: { commandId, externalSendConfirmed: true } });
    return tx.purchaseOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  });
}

export async function cancelPurchaseOrderDurable(db: TenantPrismaClient, actor: ProcurementActor, id: string, expected: unknown, key: string) {
  const version = expectedVersion(expected);
  const order = await loadOrder(db, actor, id);
  assertManager(actor, 'PROCUREMENT_CANCEL_FORBIDDEN');
  const command = commandBase(actor, {
    idempotencyKey: idempotency(key),
    commandType: ProcurementCommandType.PURCHASE_ORDER_CANCEL,
    facilityId: order.facilityId,
    purchaseOrderId: id,
    expectedVersion: version,
    payload: { expectedVersion: String(version) },
  });
  return executeProcurementCommand(db, actor, command, async () => undefined, async (tx, commandId) => {
    const current = await tx.purchaseOrder.findFirst({
      where: { id, companyId: actor.companyId },
      include: {
        items: {
          select: {
            receivedQty: true,
            receivedQuantityDecimal: true,
          },
        },
        _count: { select: { receipts: true } },
      },
    });
    if (
      !current
      || ![
        PurchaseOrderStatus.DRAFT,
        PurchaseOrderStatus.PENDING_APPROVAL,
        PurchaseOrderStatus.REJECTED,
        PurchaseOrderStatus.APPROVED,
        PurchaseOrderStatus.SENT,
      ].includes(current.status)
      || current.version !== version
    ) {
      throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    }
    if (current.status === PurchaseOrderStatus.SENT) {
      const hasReceivedQuantity = current.items.some((item: any) => (
        !new Prisma.Decimal(item.receivedQuantityDecimal ?? 0).isZero()
        || item.receivedQty === null
        || item.receivedQty === undefined
        || item.receivedQty !== 0
      ));
      if (current._count.receipts !== 0 || hasReceivedQuantity) {
        throw new ConflictError('A purchase order with receipt activity cannot be cancelled', 'PROCUREMENT_CANCEL_RECEIPT_EXISTS');
      }
    }
    const updated = await tx.purchaseOrder.updateMany({
      where: {
        id,
        companyId: actor.companyId,
        status: current.status,
        version,
      },
      data: { status: PurchaseOrderStatus.CANCELLED, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new ConflictError('Purchase order was modified; refresh and retry', 'PROCUREMENT_VERSION_CONFLICT');
    await writeProcurementAudit(tx, actor, {
      companyId: actor.companyId,
      facilityId: current.facilityId,
      purchaseOrderId: id,
      action: ProcurementAuditAction.CANCEL,
      fromState: current.status,
      toState: PurchaseOrderStatus.CANCELLED,
      metadata: { commandId },
    });
    const recipients = current.createdById && current.createdById !== actor.id
      ? [{ userId: current.createdById, actionUrl: `/purchase-orders/${id}`, title: 'Purchase order cancelled', message: `${current.poNumber} was cancelled`, eventType: 'PURCHASE_ORDER_CANCELLED', payload: { i18nKey: 'notifications.events.purchaseOrderCancelled', i18nParams: { number: current.poNumber } } }]
      : [];
    await writeProcurementOutbox(tx, actor, actor.companyId, current.facilityId, commandId, recipients);
    return tx.purchaseOrder.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
  }, {
    lockIdempotencyKey: true,
    authorizeInTransaction: (tx) => authorizePurchaseOrderManagerInTransaction(
      tx as TenantPrismaClient,
      actor,
      id,
      'PROCUREMENT_CANCEL_FORBIDDEN',
    ),
  });
}
