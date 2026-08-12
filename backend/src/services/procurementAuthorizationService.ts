import { Prisma, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { ForbiddenError, ConflictError } from '../utils/errors';

export type ProcurementActor = {
  id: string;
  companyId: string;
  name: string;
  role: UserRole;
};

export type ApproverResolution = {
  managerIds: string[];
  fallbackAdminIds: string[];
  eligibleIds: string[];
  mode: 'MANAGER' | 'ADMIN_FALLBACK';
};

export type PurchaseOrderAllowedAction = 'SUBMIT' | 'APPROVE' | 'REJECT' | 'REOPEN' | 'ORDER' | 'RECEIVE' | 'CANCEL';
export type MaterialRequestAllowedAction = 'SUBMIT' | 'APPROVE' | 'REJECT' | 'REOPEN' | 'CONVERT' | 'CANCEL';

const ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN] as const;
const MATERIAL_REQUEST_WRITE_ROLES = [
  UserRole.TECHNICIAN,
  UserRole.MANAGER,
  UserRole.ADMIN,
  UserRole.SUPER_ADMIN,
] as const;

export function isMaterialRequestWriterRole(role: UserRole): boolean {
  return MATERIAL_REQUEST_WRITE_ROLES.includes(
    role as (typeof MATERIAL_REQUEST_WRITE_ROLES)[number],
  );
}

function stableIds(rows: Array<{ id: string }>): string[] {
  return [...new Set(rows.map((row) => row.id))].sort((a, b) => a.localeCompare(b));
}

async function activeActor(db: TenantPrismaClient, actor: ProcurementActor): Promise<void> {
  const row = await db.user.findFirst({
    where: { id: actor.id, companyId: actor.companyId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new ForbiddenError('The actor is not active', 'PROCUREMENT_ACTOR_INACTIVE');
}

async function candidates(
  db: TenantPrismaClient,
  companyId: string,
  facilityId: string,
  excludedIds: Set<string>,
) {
  const rows = await db.user.findMany({
    where: {
      companyId,
      isActive: true,
      deletedAt: null,
      OR: [
        { role: UserRole.MANAGER, facilityAssignments: { some: { companyId, facilityId } } },
        { role: { in: [...ADMIN_ROLES] } },
      ],
    },
    select: {
      id: true,
      role: true,
      facilityAssignments: { where: { companyId, facilityId }, select: { id: true } },
    },
  });
  const filtered = rows.filter((row) => !excludedIds.has(row.id));
  const managers = filtered.filter((row) => row.role === UserRole.MANAGER && row.facilityAssignments.length > 0);
  const admins = filtered.filter((row) => ADMIN_ROLES.includes(row.role as (typeof ADMIN_ROLES)[number]));
  return { managers, admins };
}

/**
 * Resolve operational approvers without trusting route-level role checks.
 * Assigned active managers are always preferred. Tenant admins are a fallback
 * only when no eligible assigned manager remains after exclusions.
 */
export async function resolveMaterialRequestApprovers(
  db: TenantPrismaClient,
  input: { companyId: string; facilityId: string; requesterId: string },
): Promise<ApproverResolution> {
  const { managers, admins } = await candidates(
    db,
    input.companyId,
    input.facilityId,
    new Set([input.requesterId]),
  );
  const managerIds = stableIds(managers);
  const fallbackAdminIds = stableIds(admins);
  if (managerIds.length > 0) {
    return { managerIds, fallbackAdminIds, eligibleIds: managerIds, mode: 'MANAGER' };
  }
  return { managerIds, fallbackAdminIds, eligibleIds: fallbackAdminIds, mode: 'ADMIN_FALLBACK' };
}

export async function resolvePurchaseOrderApprovers(
  db: TenantPrismaClient,
  input: {
    companyId: string;
    facilityId: string;
    creatorId?: string | null;
    submitterId?: string | null;
    requesterId?: string | null;
  },
): Promise<ApproverResolution> {
  const excluded = new Set([input.creatorId, input.submitterId, input.requesterId].filter(Boolean) as string[]);
  const { managers, admins } = await candidates(db, input.companyId, input.facilityId, excluded);
  const managerIds = stableIds(managers);
  const fallbackAdminIds = stableIds(admins);
  if (managerIds.length > 0) {
    return { managerIds, fallbackAdminIds, eligibleIds: managerIds, mode: 'MANAGER' };
  }
  return { managerIds, fallbackAdminIds, eligibleIds: fallbackAdminIds, mode: 'ADMIN_FALLBACK' };
}

export async function assertCanApproveMaterialRequest(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  request: { companyId: string; facilityId: string; requestedById: string },
): Promise<void> {
  await activeActor(db, actor);
  if (actor.companyId !== request.companyId) throw new ForbiddenError('Cross-tenant procurement access denied');
  if (actor.id === request.requestedById) {
    throw new ForbiddenError('The requester cannot approve their own request', 'PROCUREMENT_SELF_APPROVAL');
  }
  if (!( [UserRole.MANAGER, ...ADMIN_ROLES] as string[]).includes(actor.role)) {
    throw new ForbiddenError('Manager or administrator approval is required', 'PROCUREMENT_APPROVAL_FORBIDDEN');
  }
  const resolution = await resolveMaterialRequestApprovers(db, {
    companyId: request.companyId,
    facilityId: request.facilityId,
    requesterId: request.requestedById,
  });
  if (resolution.eligibleIds.length === 0) {
    throw new ConflictError('No eligible procurement approver remains', 'NO_ELIGIBLE_APPROVER');
  }
  if (!resolution.eligibleIds.includes(actor.id)) {
    throw new ForbiddenError('This actor is not an approver for the request facility', 'PROCUREMENT_APPROVER_NOT_ELIGIBLE');
  }
}

export async function assertCanApprovePurchaseOrder(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  order: { companyId: string; facilityId: string; createdById?: string | null; submittedById?: string | null; requesterId?: string | null },
): Promise<void> {
  await activeActor(db, actor);
  if (actor.companyId !== order.companyId) throw new ForbiddenError('Cross-tenant procurement access denied');
  const resolution = await resolvePurchaseOrderApprovers(db, {
    companyId: order.companyId,
    facilityId: order.facilityId,
    creatorId: order.createdById,
    submitterId: order.submittedById,
    requesterId: order.requesterId,
  });
  if (resolution.eligibleIds.length === 0) {
    throw new ConflictError('No eligible commercial approver remains', 'NO_ELIGIBLE_COMMERCIAL_APPROVER');
  }
  if (!( [UserRole.MANAGER, ...ADMIN_ROLES] as string[]).includes(actor.role)) {
    throw new ForbiddenError('Manager or administrator approval is required', 'PROCUREMENT_APPROVAL_FORBIDDEN');
  }
  if (!resolution.eligibleIds.includes(actor.id)) {
    throw new ForbiddenError('This actor is not an approver for the purchase-order facility', 'PROCUREMENT_APPROVER_NOT_ELIGIBLE');
  }
}

/**
 * Return server-authoritative actions for the purchase-order detail view.
 * Capability flags are useful for navigation, but the aggregate-specific
 * approval policy also excludes the creator, submitter and linked requester.
 * Keeping this list on the detail DTO prevents a misleading Approve/Reject
 * CTA that is guaranteed to receive a 403 from the mutation endpoint.
 */
export async function resolvePurchaseOrderAllowedActions(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  order: {
    id?: string;
    companyId: string;
    facilityId: string;
    status: string;
    items?: Array<{ receivedQuantityDecimal?: unknown; receivedQty?: number | null }>;
    _count?: { receipts?: number };
    createdById?: string | null;
    submittedById?: string | null;
    materialRequest?: { requestedById?: string | null } | null;
  },
): Promise<PurchaseOrderAllowedAction[]> {
  if (actor.companyId !== order.companyId) return [];
  const actions: PurchaseOrderAllowedAction[] = [];
  const canWrite = ([UserRole.TECHNICIAN, UserRole.MANAGER, ...ADMIN_ROLES] as string[]).includes(actor.role);
  const canManage = ([UserRole.MANAGER, ...ADMIN_ROLES] as string[]).includes(actor.role);
  const requesterId = order.materialRequest?.requestedById ?? null;

  if (order.status === 'DRAFT') {
    if (canWrite && (actor.role !== UserRole.TECHNICIAN || order.createdById === actor.id)) {
      const approvers = await resolvePurchaseOrderApprovers(db, {
        companyId: order.companyId,
        facilityId: order.facilityId,
        creatorId: order.createdById,
        submitterId: actor.id,
        requesterId,
      });
      if (approvers.eligibleIds.length > 0) actions.push('SUBMIT');
    }
    if (canManage) actions.push('CANCEL');
    return actions;
  }

  if (order.status === 'PENDING_APPROVAL') {
    if (canManage) {
      try {
        await assertCanApprovePurchaseOrder(db, actor, {
          companyId: order.companyId,
          facilityId: order.facilityId,
          createdById: order.createdById,
          submittedById: order.submittedById,
          requesterId,
        });
        actions.push('APPROVE', 'REJECT');
      } catch {
        // An unavailable or ineligible approver receives no approval CTA.
        // The mutation endpoint remains the final authorization boundary.
      }
    }
    if (canManage) actions.push('CANCEL');
    return actions;
  }

  if (order.status === 'REJECTED') {
    if (canManage) actions.push('REOPEN', 'CANCEL');
    return actions;
  }

  if (order.status === 'APPROVED') {
    if (canManage) actions.push('ORDER', 'CANCEL');
    return actions;
  }

  if (order.status === 'SENT' || order.status === 'PARTIALLY_RECEIVED') {
    if (canManage) actions.push('RECEIVE');
    if (order.status === 'SENT' && canManage) {
      const receiptCount = typeof order._count?.receipts === 'number'
        ? order._count.receipts
        : order.id && typeof db.purchaseReceipt?.count === 'function'
          ? await db.purchaseReceipt.count({
            where: { companyId: order.companyId, purchaseOrderId: order.id },
          })
          : 1;
      const items = Array.isArray(order.items) ? order.items : [];
      const hasReceivedQuantity = items.some((item) => (
        !new Prisma.Decimal(item.receivedQuantityDecimal === null || item.receivedQuantityDecimal === undefined
          ? 0
          : String(item.receivedQuantityDecimal)).isZero()
        || item.receivedQty === null
        || item.receivedQty === undefined
        || item.receivedQty !== 0
      ));
      if (receiptCount === 0 && !hasReceivedQuantity) actions.push('CANCEL');
    }
  }
  return actions;
}

export async function resolveMaterialRequestAllowedActions(
  db: TenantPrismaClient,
  actor: ProcurementActor,
  request: {
    companyId: string;
    facilityId: string;
    status: string;
    requestedById: string;
    purchaseOrder?: unknown | null;
  },
): Promise<MaterialRequestAllowedAction[]> {
  if (actor.companyId !== request.companyId) return [];
  if (!isMaterialRequestWriterRole(actor.role)) return [];
  const actions: MaterialRequestAllowedAction[] = [];
  const canManage = ([UserRole.MANAGER, ...ADMIN_ROLES] as string[]).includes(actor.role);

  if (request.status === 'DRAFT') {
    const canSubmit = actor.id === request.requestedById || canManage;
    if (canSubmit) {
      const approvers = await resolveMaterialRequestApprovers(db, {
        companyId: request.companyId,
        facilityId: request.facilityId,
        requesterId: request.requestedById,
      });
      if (approvers.eligibleIds.length > 0) actions.push('SUBMIT');
    }
    if (actor.id === request.requestedById || canManage) actions.push('CANCEL');
    return actions;
  }

  if (request.status === 'REJECTED') {
    if (actor.id === request.requestedById || canManage) actions.push('REOPEN');
    return actions;
  }

  if (request.status === 'PENDING_APPROVAL' || request.status === 'APPROVED') {
    if (canManage) {
      try {
        await assertCanApproveMaterialRequest(db, actor, request);
        if (request.status === 'PENDING_APPROVAL') actions.push('APPROVE', 'REJECT');
        if (request.status === 'APPROVED' && !request.purchaseOrder) actions.push('CONVERT');
      } catch {
        // The UI must fail closed when the actor is not an eligible facility
        // approver; the mutation endpoint remains authoritative.
      }
    }
    if (request.status === 'PENDING_APPROVAL' && (actor.id === request.requestedById || canManage)) {
      actions.push('CANCEL');
    }
  }
  return actions;
}
