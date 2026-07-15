import crypto from 'node:crypto';
import {
    MaterialRequestStatus,
    NotificationType,
    Prisma,
    PurchaseOrderStatus,
    UserRole,
} from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { parseQuantityDecimalString, type DecimalString } from '../lib/decimalString';
import { buildNestedPurchaseOrderItems } from './purchaseOrderService';

const MAX_ITEMS = 50;
const MAX_REASON_LENGTH = 1000;
const MAX_VENDOR_NAME_LENGTH = 255;

export type MaterialRequestActor = {
    id: string;
    companyId: string;
    name: string;
    role: UserRole;
};

export class MaterialRequestError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
        this.name = 'MaterialRequestError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

const fail = (status: number, code: string, message: string): never => {
    throw new MaterialRequestError(status, code, message);
};

const isTenantAdmin = (role: UserRole): boolean => role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
const canRequest = (role: UserRole): boolean =>
    role === UserRole.REQUESTER || role === UserRole.TECHNICIAN || role === UserRole.MANAGER || isTenantAdmin(role);
const canApprove = (role: UserRole): boolean => role === UserRole.MANAGER || isTenantAdmin(role);
const isP2002 = (error: unknown): boolean => Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'P2002');

function assertExactFields(value: Record<string, unknown>, allowed: ReadonlySet<string>): void {
    if (Object.keys(value).some((key) => !allowed.has(key))) {
        fail(400, 'INVALID_MATERIAL_REQUEST', 'Request contains unsupported fields');
    }
}

/**
 * Material requests use the same canonical decimal quantity contract as the
 * durable workflow.  The small integer-number compatibility branch is kept
 * only for old in-process callers; HTTP callers are validated as strings by
 * the durable route.  No fractional number is accepted, avoiding a binary
 * floating-point value crossing the persistence boundary.
 */
function positiveQuantity(value: unknown, field: string): DecimalString | number {
    const candidate = typeof value === 'number' && Number.isSafeInteger(value)
        ? String(value)
        : value;
    try {
        const parsed = parseQuantityDecimalString(candidate);
        return typeof value === 'number' ? value : parsed;
    } catch {
        return fail(400, 'INVALID_MATERIAL_REQUEST', `${field} must be a positive decimal quantity`);
    }
}

function positiveInt(value: unknown, field: string): number {
    if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 2_147_483_647) {
        fail(400, 'INVALID_MATERIAL_REQUEST', `${field} must be a positive integer`);
    }
    return value as number;
}

function legacyIntegerOrNull(value: Prisma.Decimal): number | null {
    if (!value.isInteger() || value.greaterThan(2_147_483_647)) return null;
    return value.toNumber();
}

function version(value: unknown): number {
    return positiveInt(value, 'expectedVersion');
}

function text(value: unknown, field: string, max: number, required = true): string {
    if (typeof value !== 'string') {
        if (!required && (value === undefined || value === null)) return '';
        fail(400, 'INVALID_MATERIAL_REQUEST', `${field} is invalid`);
    }
    const stringValue = typeof value === 'string'
        ? value
        : fail(400, 'INVALID_MATERIAL_REQUEST', `${field} is invalid`);
    const trimmed = stringValue.trim();
    if (required && trimmed.length === 0) fail(400, 'INVALID_MATERIAL_REQUEST', `${field} is required`);
    if (trimmed.length > max) fail(400, 'INVALID_MATERIAL_REQUEST', `${field} is too long`);
    return trimmed;
}

function normalizeCreateInput(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'INVALID_MATERIAL_REQUEST', 'Request body must be an object');
    const body = input as Record<string, unknown>;
    assertExactFields(body, new Set(['facilityId', 'reason', 'items']));
    const facilityId = text(body.facilityId, 'facilityId', 100);
    const reason = text(body.reason, 'reason', MAX_REASON_LENGTH);
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) {
        fail(400, 'INVALID_MATERIAL_REQUEST', `items must contain 1-${MAX_ITEMS} entries`);
    }
    const items = (body.items as unknown[]).map((raw: unknown, index: number) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'INVALID_MATERIAL_REQUEST', `items[${index}] is invalid`);
        const item = raw as Record<string, unknown>;
        assertExactFields(item, new Set(['inventoryItemId', 'quantity']));
        const inventoryItemId = text(item.inventoryItemId, `items[${index}].inventoryItemId`, 100);
        return { inventoryItemId, quantity: positiveQuantity(item.quantity, `items[${index}].quantity`) };
    });
    if (new Set(items.map((item) => item.inventoryItemId)).size !== items.length) {
        fail(400, 'INVALID_MATERIAL_REQUEST', 'An inventory item may appear only once per request');
    }
    return { facilityId, reason, items };
}

function normalizeTransitionInput(input: unknown, reject = false) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'INVALID_MATERIAL_REQUEST', 'Request body must be an object');
    const body = input as Record<string, unknown>;
    assertExactFields(body, reject ? new Set(['expectedVersion', 'reason']) : new Set(['expectedVersion']));
    return {
        expectedVersion: version(body.expectedVersion),
        reason: reject ? text(body.reason, 'reason', MAX_REASON_LENGTH) : undefined,
    };
}

function normalizeConvertInput(input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'INVALID_MATERIAL_REQUEST', 'Request body must be an object');
    const body = input as Record<string, unknown>;
    assertExactFields(body, new Set(['expectedVersion', 'vendorName', 'vendorEmail', 'vendorPhone', 'notes']));
    return {
        expectedVersion: version(body.expectedVersion),
        vendorName: text(body.vendorName, 'vendorName', MAX_VENDOR_NAME_LENGTH),
        vendorEmail: text(body.vendorEmail, 'vendorEmail', 320, false) || null,
        vendorPhone: text(body.vendorPhone, 'vendorPhone', 80, false) || null,
        notes: text(body.notes, 'notes', MAX_REASON_LENGTH, false) || null,
    };
}

async function assertFacilityAccess(db: TenantPrismaClient, actor: MaterialRequestActor, facilityId: string): Promise<void> {
    const facility = await db.facility.findFirst({ where: { id: facilityId, isActive: true, deletedAt: null }, select: { id: true } });
    if (!facility) fail(404, 'FACILITY_NOT_FOUND', 'Facility not found');
    if (isTenantAdmin(actor.role)) return;
    const assignment = await db.facilityAssignment.findFirst({ where: { userId: actor.id, facilityId }, select: { id: true } });
    if (!assignment) fail(403, 'FACILITY_FORBIDDEN', 'No access to this facility');
}

async function loadRequest(db: TenantPrismaClient, id: string, actor: MaterialRequestActor) {
    const request = await db.materialRequest.findFirst({
        where: { id },
        include: {
            facility: { select: { id: true, name: true } },
            requestedBy: { select: { id: true, name: true, email: true } },
            approvedBy: { select: { id: true, name: true } },
            items: { include: { inventoryItem: { select: { id: true, name: true, unit: true, partNumber: true, currentStock: true, version: true } } } },
            purchaseOrder: { select: { id: true, poNumber: true, status: true } },
        },
    });
    if (!request) throw new MaterialRequestError(404, 'MATERIAL_REQUEST_NOT_FOUND', 'Material request not found');
    await assertFacilityAccess(db, actor, request.facilityId);
    return request;
}

async function resolveApprovers(tx: any, companyId: string, facilityId: string, requesterId: string): Promise<string[]> {
    const candidates = await tx.user.findMany({
        where: {
            companyId,
            id: { not: requesterId },
            role: { in: [UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] },
            isActive: true,
            deletedAt: null,
        },
        select: {
            id: true,
            role: true,
            facilityAssignments: { where: { facilityId }, select: { id: true } },
        },
    });
    const managers = candidates.filter((candidate: any) => candidate.role === UserRole.MANAGER && candidate.facilityAssignments.length > 0);
    if (managers.length > 0) return managers.map((candidate: any) => candidate.id);
    return candidates
        .filter((candidate: any) => candidate.role === UserRole.ADMIN || candidate.role === UserRole.SUPER_ADMIN)
        .map((candidate: any) => candidate.id);
}

async function notify(tx: any, userIds: string[], type: NotificationType, title: string, message: string, metadata: Record<string, unknown>, companyId: string) {
    const uniqueIds = [...new Set(userIds)];
    if (uniqueIds.length === 0) return;
    await tx.notification.createMany({
        data: uniqueIds.map((userId) => ({ userId, type, title, message, metadata, companyId })),
    });
}

function poNumber(): string {
    return `PO-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export async function createMaterialRequest(db: TenantPrismaClient, input: unknown, actor: MaterialRequestActor) {
    if (!canRequest(actor.role)) fail(403, 'MATERIAL_REQUEST_FORBIDDEN', 'This role cannot request materials');
    const normalized = normalizeCreateInput(input);
    await assertFacilityAccess(db, actor, normalized.facilityId);
    return db.$transaction(async (tx: any) => {
        const requester = await tx.user.findFirst({ where: { id: actor.id, isActive: true, deletedAt: null }, select: { id: true } });
        if (!requester) fail(403, 'MATERIAL_REQUEST_FORBIDDEN', 'Requester is not active');
        const inventoryItems = await tx.inventoryItem.findMany({
            where: { id: { in: normalized.items.map((item) => item.inventoryItemId) }, facilityId: normalized.facilityId, deletedAt: null, facility: { isActive: true, deletedAt: null } },
            select: { id: true, name: true, unit: true, partNumber: true },
        });
        const byId = new Map<string, { id: string; name: string; unit: string; partNumber: string | null }>(
            inventoryItems.map((item: any) => [item.id, item] as [string, { id: string; name: string; unit: string; partNumber: string | null }]),
        );
        if (byId.size !== normalized.items.length) fail(404, 'INVENTORY_ITEM_NOT_FOUND', 'Every requested item must belong to the selected facility');
        return tx.materialRequest.create({
            data: {
                companyId: actor.companyId,
                facilityId: normalized.facilityId,
                requestedById: actor.id,
                reason: normalized.reason,
                status: MaterialRequestStatus.DRAFT,
                items: {
                    create: normalized.items.map((requested) => {
                        const item = byId.get(requested.inventoryItemId)!;
                        return {
                            companyId: actor.companyId,
                            inventoryItemId: item.id,
                            quantity: requested.quantity,
                            unitSnapshot: item.unit,
                            itemNameSnapshot: item.name,
                            partNumberSnapshot: item.partNumber,
                        };
                    }),
                },
            },
            include: { items: true },
        });
    });
}

export async function listMaterialRequests(db: TenantPrismaClient, actor: MaterialRequestActor, filters: { facilityId?: string; status?: MaterialRequestStatus } = {}) {
    if (filters.facilityId) await assertFacilityAccess(db, actor, filters.facilityId);
    let facilityIds: string[] | undefined;
    if (!filters.facilityId && !isTenantAdmin(actor.role)) {
        const assignments = await db.facilityAssignment.findMany({ where: { userId: actor.id }, select: { facilityId: true } });
        facilityIds = assignments.map((assignment) => assignment.facilityId);
    }
    return db.materialRequest.findMany({
        where: {
            ...(filters.facilityId ? { facilityId: filters.facilityId } : facilityIds ? { facilityId: { in: facilityIds } } : {}),
            ...(filters.status ? { status: filters.status } : {}),
            ...(actor.role === UserRole.TECHNICIAN || actor.role === UserRole.REQUESTER ? { requestedById: actor.id } : {}),
        },
        include: {
            facility: { select: { id: true, name: true } },
            requestedBy: { select: { id: true, name: true } },
            approvedBy: { select: { id: true, name: true } },
            items: { select: { id: true, inventoryItemId: true, quantity: true, itemNameSnapshot: true, unitSnapshot: true } },
            purchaseOrder: { select: { id: true, poNumber: true, status: true } },
        },
        orderBy: { createdAt: 'desc' },
    });
}

export async function getMaterialRequest(db: TenantPrismaClient, id: string, actor: MaterialRequestActor) {
    return loadRequest(db, id, actor);
}

export async function submitMaterialRequest(db: TenantPrismaClient, id: string, input: unknown, actor: MaterialRequestActor) {
    const normalized = normalizeTransitionInput(input);
    const current = await loadRequest(db, id, actor);
    if (current.requestedById !== actor.id && !canApprove(actor.role)) fail(403, 'MATERIAL_REQUEST_FORBIDDEN', 'Only the requester or an approver may submit this request');
    if (current.status !== MaterialRequestStatus.DRAFT) fail(409, 'MATERIAL_REQUEST_STATE_CONFLICT', 'Only a draft request can be submitted');
    return db.$transaction(async (tx: any) => {
        const approverIds = await resolveApprovers(tx, actor.companyId, current.facilityId, current.requestedById);
        if (approverIds.length === 0) fail(409, 'MATERIAL_REQUEST_NO_APPROVER', 'No active manager or administrator can approve this request');
        const updated = await tx.materialRequest.updateMany({
            where: { id, companyId: actor.companyId, status: MaterialRequestStatus.DRAFT, version: normalized.expectedVersion },
            data: { status: MaterialRequestStatus.PENDING_APPROVAL, version: { increment: 1 } },
        });
        if (updated.count !== 1) fail(409, 'MATERIAL_REQUEST_VERSION_CONFLICT', 'Request was modified; refresh and retry');
        await notify(tx, approverIds, NotificationType.MATERIAL_REQUEST_SUBMITTED, 'Material request needs approval', `${current.requestedBy.name} requested material for ${current.facility.name}`, { materialRequestId: id, facilityId: current.facilityId }, actor.companyId);
        return tx.materialRequest.findFirst({ where: { id }, include: { items: true } });
    });
}

async function assertApprover(db: TenantPrismaClient, request: any, actor: MaterialRequestActor): Promise<void> {
    if (!canApprove(actor.role)) fail(403, 'MATERIAL_REQUEST_APPROVAL_FORBIDDEN', 'Manager or administrator approval is required');
    if (request.requestedById === actor.id) fail(403, 'MATERIAL_REQUEST_SELF_APPROVAL', 'The requester cannot approve their own request');
    await assertFacilityAccess(db, actor, request.facilityId);
}

export async function approveMaterialRequest(db: TenantPrismaClient, id: string, input: unknown, actor: MaterialRequestActor) {
    const normalized = normalizeTransitionInput(input);
    const current = await loadRequest(db, id, actor);
    await assertApprover(db, current, actor);
    if (current.status !== MaterialRequestStatus.PENDING_APPROVAL) fail(409, 'MATERIAL_REQUEST_STATE_CONFLICT', 'Only a pending request can be approved');
    return db.$transaction(async (tx: any) => {
        const updated = await tx.materialRequest.updateMany({
            where: { id, companyId: actor.companyId, status: MaterialRequestStatus.PENDING_APPROVAL, version: normalized.expectedVersion },
            data: { status: MaterialRequestStatus.APPROVED, approvedById: actor.id, approvedAt: new Date(), rejectionReason: null, version: { increment: 1 } },
        });
        if (updated.count !== 1) fail(409, 'MATERIAL_REQUEST_VERSION_CONFLICT', 'Request was modified; refresh and retry');
        await notify(tx, [current.requestedById], NotificationType.MATERIAL_REQUEST_APPROVED, 'Material request approved', `Your material request for ${current.facility.name} was approved`, { materialRequestId: id, facilityId: current.facilityId }, actor.companyId);
        return tx.materialRequest.findFirst({ where: { id }, include: { items: true } });
    });
}

export async function rejectMaterialRequest(db: TenantPrismaClient, id: string, input: unknown, actor: MaterialRequestActor) {
    const normalized = normalizeTransitionInput(input, true);
    const current = await loadRequest(db, id, actor);
    await assertApprover(db, current, actor);
    if (current.status !== MaterialRequestStatus.PENDING_APPROVAL) fail(409, 'MATERIAL_REQUEST_STATE_CONFLICT', 'Only a pending request can be rejected');
    return db.$transaction(async (tx: any) => {
        const updated = await tx.materialRequest.updateMany({
            where: { id, companyId: actor.companyId, status: MaterialRequestStatus.PENDING_APPROVAL, version: normalized.expectedVersion },
            data: { status: MaterialRequestStatus.REJECTED, rejectionReason: normalized.reason, approvedById: actor.id, approvedAt: new Date(), version: { increment: 1 } },
        });
        if (updated.count !== 1) fail(409, 'MATERIAL_REQUEST_VERSION_CONFLICT', 'Request was modified; refresh and retry');
        await notify(tx, [current.requestedById], NotificationType.MATERIAL_REQUEST_REJECTED, 'Material request rejected', `Your material request for ${current.facility.name} was rejected`, { materialRequestId: id, facilityId: current.facilityId, reason: normalized.reason }, actor.companyId);
        return tx.materialRequest.findFirst({ where: { id }, include: { items: true } });
    });
}

export async function convertMaterialRequestToPurchaseOrder(db: TenantPrismaClient, id: string, input: unknown, actor: MaterialRequestActor) {
    const normalized = normalizeConvertInput(input);
    const current = await loadRequest(db, id, actor);
    await assertApprover(db, current, actor);
    if (current.status !== MaterialRequestStatus.APPROVED) fail(409, 'MATERIAL_REQUEST_STATE_CONFLICT', 'Only an approved request can become a purchase order');
    if (current.purchaseOrder) fail(409, 'MATERIAL_REQUEST_ALREADY_CONVERTED', 'This request already has a purchase order');
    try {
        return await db.$transaction(async (tx: any) => {
            const request = await tx.materialRequest.findFirst({ where: { id, companyId: actor.companyId }, include: { items: true } });
            if (!request || request.status !== MaterialRequestStatus.APPROVED || request.version !== normalized.expectedVersion) {
                fail(409, 'MATERIAL_REQUEST_VERSION_CONFLICT', 'Request was modified; refresh and retry');
            }
            const po = await tx.purchaseOrder.create({
                data: {
                    companyId: actor.companyId,
                    facilityId: request.facilityId,
                    poNumber: poNumber(),
                    vendorName: normalized.vendorName,
                    vendorEmail: normalized.vendorEmail,
                    vendorPhone: normalized.vendorPhone,
                    status: PurchaseOrderStatus.PENDING_APPROVAL,
                    totalAmount: 0,
                    currency: 'USD',
                    notes: normalized.notes ?? request.reason,
                    materialRequestId: id,
                    items: {
                        create: buildNestedPurchaseOrderItems(request.items.map((item: any) => ({
                            companyId: actor.companyId,
                            facilityId: request.facilityId,
                            description: `${item.itemNameSnapshot}${item.partNumberSnapshot ? ` (${item.partNumberSnapshot})` : ''}`,
                            quantity: legacyIntegerOrNull(new Prisma.Decimal(item.quantity.toString())),
                            unitPrice: 0,
                            totalPrice: 0,
                            receivedQty: 0,
                            quantityDecimal: new Prisma.Decimal(item.quantity.toString()),
                            unitPriceDecimal: new Prisma.Decimal(0),
                            totalPriceDecimal: new Prisma.Decimal(0),
                            receivedQuantityDecimal: new Prisma.Decimal(0),
                            inventoryDisposition: 'UNRESOLVED',
                        })), actor.companyId, request.facilityId),
                    },
                },
                include: { items: true },
            });
            const updated = await tx.materialRequest.updateMany({
                where: { id, companyId: actor.companyId, status: MaterialRequestStatus.APPROVED, version: normalized.expectedVersion },
                data: { status: MaterialRequestStatus.CONVERTED, version: { increment: 1 } },
            });
            if (updated.count !== 1) fail(409, 'MATERIAL_REQUEST_VERSION_CONFLICT', 'Request was modified; refresh and retry');
            const approvers = await resolveApprovers(tx, actor.companyId, request.facilityId, request.requestedById);
            await notify(tx, approvers, NotificationType.PURCHASE_ORDER_APPROVAL_REQUIRED, 'Purchase order needs approval', `Purchase order ${po.poNumber} was created from an approved material request`, { purchaseOrderId: po.id, materialRequestId: id, facilityId: request.facilityId }, actor.companyId);
            return po;
        });
    } catch (error) {
        if (isP2002(error)) fail(409, 'MATERIAL_REQUEST_ALREADY_CONVERTED', 'This request already has a purchase order');
        throw error;
    }
}
