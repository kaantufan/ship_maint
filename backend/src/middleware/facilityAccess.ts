import { UserRole } from '@prisma/client';
import { prisma } from '../config/database';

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

type FacilityUser = { id: string; role: UserRole; companyId: string };

const isAdminRole = (role: UserRole): boolean =>
    role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;

/**
 * Returns true if `user` may access `facilityId`.
 *
 * - Admins: any facility that belongs to their company (verified against companyId).
 * - Non-admins: only facilities they have a FacilityAssignment for.
 * - A null/undefined facilityId returns `true` for admins and `false` for non-admins
 *   (a non-admin must always scope to an assigned facility). Callers that want to
 *   allow "org-wide / no facility" records should special-case `facilityId == null`.
 */
export async function assertFacilityAccess(
    user: FacilityUser,
    facilityId: string | null | undefined
): Promise<boolean> {
    if (isAdminRole(user.role)) {
        if (!facilityId) return true;
        const facility = await prisma.facility.findFirst({
            where: { id: facilityId, companyId: user.companyId },
            select: { id: true }
        });
        return !!facility;
    }

    if (!facilityId) return false;

    const assignment = await prisma.facilityAssignment.findUnique({
        where: { userId_facilityId: { userId: user.id, facilityId } },
        select: { id: true }
    });
    return !!assignment;
}

/**
 * Returns the list of facility IDs a user is assigned to. Used to scope list/stats
 * queries for non-admin users when no explicit facilityId is supplied:
 *   where.facilityId = { in: await getAssignedFacilityIds(user.id) }
 */
export async function getAssignedFacilityIds(userId: string): Promise<string[]> {
    const rows = await prisma.facilityAssignment.findMany({
        where: { userId },
        select: { facilityId: true }
    });
    return rows.map((r) => r.facilityId);
}
