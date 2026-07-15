import { UserRole } from '@prisma/client';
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

const ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN] as const;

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
