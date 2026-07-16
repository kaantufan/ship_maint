import { MaterialRequestStatus, PurchaseOrderStatus, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
  assertEntityFacilityAccess,
  getAccessibleFacilityIds,
  type FacilityScopeUser,
} from './facilityScopeService';
import {
  resolveMaterialRequestApprovers,
  resolvePurchaseOrderApprovers,
} from './procurementAuthorizationService';

export type ProcurementInboxActor = FacilityScopeUser & { name?: string };
export type ProcurementInboxView = 'pending-approvals' | 'my-requests' | 'purchase-orders';

type Scope = { facilityId?: string; facilityIds: string[] | null };

const COMMERCIAL_ROLES = new Set<UserRole>([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN]);

function safeActionUrl(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) return '/';
  if (Array.from(path).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  })) return '/';
  return path;
}

function facilityWhere(scope: Scope): Record<string, unknown> {
  if (scope.facilityId) return { facilityId: scope.facilityId };
  return scope.facilityIds === null ? {} : { facilityId: { in: scope.facilityIds } };
}

async function resolveScope(db: TenantPrismaClient, actor: ProcurementInboxActor, facilityId?: string): Promise<Scope> {
  const accessible = await getAccessibleFacilityIds(db, actor);
  if (facilityId) {
    await assertEntityFacilityAccess(db, actor, facilityId, accessible);
    return { facilityId, facilityIds: accessible };
  }
  return { facilityIds: accessible };
}

function requestSummary(row: any) {
  return {
    kind: 'material-request' as const,
    id: row.id,
    status: row.status,
    facility: row.facility ? { id: row.facility.id, name: row.facility.name } : undefined,
    requestedBy: row.requestedBy ? { id: row.requestedBy.id, name: row.requestedBy.name } : undefined,
    reason: row.reason,
    itemCount: Array.isArray(row.items) ? row.items.length : undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actionUrl: safeActionUrl(`/material-requests/${row.id}`),
  };
}

function purchaseOrderSummary(row: any, actor: ProcurementInboxActor) {
  const commercial = COMMERCIAL_ROLES.has(actor.role);
  const summary: Record<string, unknown> = {
    kind: 'purchase-order',
    id: row.id,
    poNumber: row.poNumber,
    status: row.status,
    facility: row.facility ? { id: row.facility.id, name: row.facility.name } : undefined,
    itemCount: Array.isArray(row.items) ? row.items.length : undefined,
    materialRequestId: row.materialRequestId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actionUrl: safeActionUrl(`/purchase-orders/${row.id}`),
  };
  if (commercial) {
    summary.vendorName = row.vendorName;
    summary.totalAmount = row.totalAmount;
    summary.currency = row.currency;
  }
  return summary;
}

async function pendingApprovals(db: TenantPrismaClient, actor: ProcurementInboxActor, scope: Scope) {
  if (!([UserRole.MANAGER, UserRole.ADMIN, UserRole.SUPER_ADMIN] as string[]).includes(actor.role)) return [];
  const where = { companyId: actor.companyId, ...facilityWhere(scope) };
  const [requests, orders] = await Promise.all([
    db.materialRequest.findMany({
      where: { ...where, status: MaterialRequestStatus.PENDING_APPROVAL },
      include: { facility: { select: { id: true, name: true } }, requestedBy: { select: { id: true, name: true } }, items: { select: { id: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    db.purchaseOrder.findMany({
      where: { ...where, status: PurchaseOrderStatus.PENDING_APPROVAL },
      include: { facility: { select: { id: true, name: true } }, items: { select: { id: true } }, materialRequest: { select: { requestedById: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const result: unknown[] = [];
  for (const request of requests as any[]) {
    const resolution = await resolveMaterialRequestApprovers(db, { companyId: actor.companyId, facilityId: request.facilityId, requesterId: request.requestedById });
    if (resolution.eligibleIds.includes(actor.id)) result.push(requestSummary(request));
  }
  for (const order of orders as any[]) {
    const resolution = await resolvePurchaseOrderApprovers(db, { companyId: actor.companyId, facilityId: order.facilityId, creatorId: order.createdById, submitterId: order.submittedById, requesterId: order.materialRequest?.requestedById });
    if (resolution.eligibleIds.includes(actor.id)) result.push(purchaseOrderSummary(order, actor));
  }
  return result;
}

async function myRequests(db: TenantPrismaClient, actor: ProcurementInboxActor, scope: Scope) {
  const requests = await db.materialRequest.findMany({
    where: { companyId: actor.companyId, requestedById: actor.id, ...facilityWhere(scope) },
    include: { facility: { select: { id: true, name: true } }, requestedBy: { select: { id: true, name: true } }, items: { select: { id: true } }, purchaseOrder: { include: { facility: { select: { id: true, name: true } }, items: { select: { id: true } } } } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });
  return (requests as any[]).map((request) => ({
    ...requestSummary(request),
    purchaseOrder: request.purchaseOrder ? purchaseOrderSummary(request.purchaseOrder, actor) : null,
  }));
}

async function purchaseOrders(db: TenantPrismaClient, actor: ProcurementInboxActor, scope: Scope) {
  const rows = await db.purchaseOrder.findMany({
    where: { companyId: actor.companyId, ...facilityWhere(scope) },
    include: { facility: { select: { id: true, name: true } }, items: { select: { id: true } } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
  });
  return (rows as any[]).map((row) => purchaseOrderSummary(row, actor));
}

export async function listProcurementInbox(
  db: TenantPrismaClient,
  actor: ProcurementInboxActor,
  input: { view?: ProcurementInboxView; facilityId?: string },
) {
  const view = input.view ?? 'pending-approvals';
  const scope = await resolveScope(db, actor, input.facilityId);
  if (view === 'pending-approvals') return pendingApprovals(db, actor, scope);
  if (view === 'my-requests') return myRequests(db, actor, scope);
  return purchaseOrders(db, actor, scope);
}

export async function countProcurementApprovals(
  db: TenantPrismaClient,
  actor: ProcurementInboxActor,
  facilityId?: string,
): Promise<number> {
  const rows = await listProcurementInbox(db, actor, { view: 'pending-approvals', facilityId });
  return rows.length;
}
