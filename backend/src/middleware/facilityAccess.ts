import { UserRole } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';

/**
 * Shared facility-level isolation helpers.
 *
 * Background (V7.5 security audit — SB1/SB2/H1-H3/M2-M4): facility isolation was
 * enforced on list endpoints but missing on many single-record GETs, downloads,
 * stats endpoints, RAG chat, and report generation. Any authenticated user could
 * read another facility's data by supplying its UUID. These helpers centralize the
 * check so every handler that accepts a client-supplied id/facilityId enforces it
 * the same way.
 *
 * Rule (per CLAUDE.md): ADMIN/SUPER_ADMIN may access any facility in their own
 * company; everyone else needs an explicit FacilityAssignment.
 */

export type FacilityUser = { id: string; role: UserRole; companyId: string };

// A deleted or deactivated facility is indistinguishable from a nonexistent one (same predicate as
// facilityScopeService.getAccessibleFacilityIds); stale FacilityAssignment rows must not keep access alive.
const ACTIVE_FACILITY = { deletedAt: null, isActive: true } as const;

const isAdminRole = (role: UserRole): boolean =>
    role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;

/**
 * Returns true if `user` may access `facilityId`.
 *
 * - Admins: any active, non-deleted facility that belongs to their company (verified against companyId).
 * - Non-admins: only active, non-deleted facilities they have a FacilityAssignment for.
 * - A null/undefined facilityId returns `true` for admins and `false` for non-admins
 *   (a non-admin must always scope to an assigned facility). Callers that want to
 *   allow "org-wide / no facility" records should special-case `facilityId == null`.
 */
export async function assertFacilityAccess(
    user: FacilityUser,
    facilityId: string | null | undefined
): Promise<boolean> {
    // Request bodies and extended query strings can carry objects such as
    // { not: 'x' }; as a Prisma filter that would match any facility.
    if (facilityId != null && typeof facilityId !== 'string') return false;
    const db = getTenantPrisma(user.companyId);

    if (isAdminRole(user.role)) {
        if (!facilityId) return true;
        const facility = await db.facility.findFirst({
            where: { id: facilityId, isActive: true },
            select: { id: true }
        });
        return !!facility;
    }

    if (!facilityId) return false;

    const assignment = await db.facilityAssignment.findFirst({
        where: { userId: user.id, facilityId, facility: ACTIVE_FACILITY },
        select: { id: true }
    });
    return !!assignment;
}

/**
 * Read access for audit history (certificates, surveys, compliance): same as
 * assertFacilityAccess, except ADMIN and SUPER_ADMIN may also read an inactive or
 * deactivated facility of their own company so past records stay auditable.
 * Writes must keep using assertFacilityAccess, which refuses inactive facilities for everyone.
 */
export async function assertFacilityReadAccess(
    user: FacilityUser,
    facilityId: string | null | undefined
): Promise<boolean> {
    if (isAdminRole(user.role) && facilityId) {
        const db = getTenantPrisma(user.companyId);
        const facility = await db.facility.findFirst({
            where: { id: facilityId },
            select: { id: true }
        });
        return !!facility;
    }
    return assertFacilityAccess(user, facilityId);
}

/**
 * Returns the list of active, non-deleted facility IDs a user is assigned to. Used to scope list/stats
 * queries for non-admin users when no explicit facilityId is supplied:
 *   where.facilityId = { in: await getAssignedFacilityIds(user.id) }
 */
export async function getAssignedFacilityIds(user: FacilityUser): Promise<string[]> {
    const db = getTenantPrisma(user.companyId);
    const rows = await db.facilityAssignment.findMany({
        where: { userId: user.id, facility: ACTIVE_FACILITY },
        select: { facilityId: true }
    });
    return rows.map((r) => r.facilityId);
}

/**
 * Verify that a work order belongs to a facility visible to the user. When a
 * selected facility is supplied, the work order must belong to that exact
 * facility as well as being visible to the caller.
 */
export async function assertWorkOrderAccess(
    user: FacilityUser,
    workOrderId: string,
    selectedFacilityId?: string
): Promise<boolean> {
    const db = getTenantPrisma(user.companyId);
    const workOrder = await db.workOrder.findFirst({
        where: {
            id: workOrderId,
            ...(selectedFacilityId ? { facilityId: selectedFacilityId } : {}),
        },
        select: { facilityId: true },
    });

    if (!workOrder) return false;
    return assertFacilityAccess(user, workOrder.facilityId);
}

/** Resolve a part's facility only when the user may access that facility. */
export async function getAccessiblePartFacilityId(
    user: FacilityUser,
    partId: string
): Promise<string | null> {
    if (typeof partId !== 'string') return null; // body/query objects are Prisma filters, not ids
    const db = getTenantPrisma(user.companyId);
    const part = await db.part.findFirst({
        where: { id: partId },
        select: { system: { select: { facilityId: true } } },
    });

    const facilityId = part?.system.facilityId;
    if (!facilityId || !(await assertFacilityAccess(user, facilityId))) return null;
    return facilityId;
}
