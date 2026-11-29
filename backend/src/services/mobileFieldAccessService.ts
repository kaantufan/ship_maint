import { Sector, UserRole } from '@prisma/client';

import type { TenantPrismaClient } from '../config/tenantPrisma';
import {
    CAPABILITY_KEYS,
    getFacilityCapabilities,
    type CapabilityActor,
    type CapabilityMap,
} from './capabilityService';
import { getAccessibleFacilityIds, type FacilityScopeUser } from './facilityScopeService';
import { MobileApiError, type MobileAuthContext } from './mobileAuthService';

export type MobileAuthorizedFacility = {
    id: string;
    name: string;
    sector: Sector;
    slaEnabled: boolean;
    capabilities: CapabilityMap;
};

function featureRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

/**
 * Resolve a facility only after tenant-scoped access and its current mobile
 * feature switches are both checked. A not-found response deliberately hides
 * whether an inaccessible facility exists in this tenant.
 */
export async function resolveMobileFieldFacility(
    db: TenantPrismaClient,
    auth: { user: FacilityScopeUser & CapabilityActor },
    facilityId: string,
): Promise<MobileAuthorizedFacility> {
    const company = await db.company.findFirst({
        where: { id: auth.user.companyId },
        select: { id: true, features: true },
    });
    const features = featureRecord(company?.features);
    if (!company || features.mobileAccessDisabled === true) {
        throw new MobileApiError(403, 'MOBILE_ACCESS_DISABLED', 'Mobile access is disabled');
    }
    if (features.mobileFieldOperationsDisabled === true) {
        throw new MobileApiError(503, 'MOBILE_FIELD_OPERATIONS_DISABLED', 'Mobile field operations are temporarily disabled');
    }

    const accessible = await getAccessibleFacilityIds(db, auth.user);
    if (accessible !== null && !accessible.includes(facilityId)) {
        throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');
    }
    const facility = await db.facility.findFirst({
        where: { id: facilityId, isActive: true, deletedAt: null },
        select: { id: true, name: true, sector: true, slaEnabled: true },
    });
    if (!facility) throw new MobileApiError(404, 'MOBILE_FACILITY_NOT_FOUND', 'Facility not found');

    return {
        ...facility,
        capabilities: getFacilityCapabilities(auth.user, facility),
    };
}

export function requireMobileCapability(
    facility: MobileAuthorizedFacility,
    capability: keyof CapabilityMap,
): void {
    if (!facility.capabilities[capability]) {
        throw new MobileApiError(403, 'MOBILE_CAPABILITY_FORBIDDEN', 'This field operation is not enabled for the current role and facility');
    }
}

export function assertMobileMutationRole(auth: MobileAuthContext): void {
    if (auth.user.role === UserRole.VIEWER) {
        throw new MobileApiError(403, 'MOBILE_MUTATION_FORBIDDEN', 'Viewer access is read-only');
    }
}

const MOBILE_WORK_REVIEW_ROLES = new Set<UserRole>([
    UserRole.MANAGER,
    UserRole.ADMIN,
    UserRole.SUPER_ADMIN,
]);

export function assertMobileWorkReviewRole(auth: MobileAuthContext): void {
    if (!MOBILE_WORK_REVIEW_ROLES.has(auth.user.role)) {
        throw new MobileApiError(403, 'MOBILE_APPROVAL_FORBIDDEN', 'Current role cannot review work orders');
    }
}

export function assertMobileWorkReadRole(auth: MobileAuthContext): void {
    if (auth.user.role === UserRole.REQUESTER) {
        throw new MobileApiError(403, 'MOBILE_WORK_FORBIDDEN', 'Requester access is limited to owned requests');
    }
}

export function assertMobileAssetReadRole(auth: MobileAuthContext): void {
    if (auth.user.role === UserRole.REQUESTER) {
        throw new MobileApiError(403, 'MOBILE_ASSET_FORBIDDEN', 'Requester access is limited to owned requests');
    }
}

/**
 * Who may execute (start, pause, complete, answer the checklist of) a work order from the app: the
 * web rule (assignee, a rank holding WORK_ORDER_MANAGE, an administrator), except that technicians
 * stay assignee-only as they always were on mobile. Read scopes are unchanged.
 */
export function mobileExecutesAnyWorkOrder(user: {
    role: UserRole;
    rank?: { permissions?: readonly string[] | null } | null;
}): boolean {
    return user.role === UserRole.ADMIN
        || user.role === UserRole.SUPER_ADMIN
        || (user.role === UserRole.MANAGER && user.rank?.permissions?.includes('WORK_ORDER_MANAGE') === true);
}

export function mobileWorkExecutionScope(user: { id: string; role: UserRole; rank?: { permissions?: readonly string[] | null } | null }) {
    return mobileExecutesAnyWorkOrder(user) ? {} : { assignedToId: user.id };
}

export function mobileWorkOrderScope(auth: { user: { id: string; role: UserRole } }, facilityId: string, id?: string) {
    return {
        ...(id ? { id } : {}),
        facilityId,
        deletedAt: null,
        ...(auth.user.role === UserRole.TECHNICIAN ? { assignedToId: auth.user.id } : {}),
    };
}

export function mobileRequestScope(auth: MobileAuthContext, facilityId: string, id?: string) {
    return {
        ...(id ? { id } : {}),
        facilityId,
        createdById: auth.user.id,
        deletedAt: null,
    };
}

export const MOBILE_FIELD_CAPABILITIES = {
    ASSET_READ: CAPABILITY_KEYS.MAINTENANCE_READ,
    WORK_READ: CAPABILITY_KEYS.WORK_ORDERS_READ,
    WORK_WRITE: CAPABILITY_KEYS.WORK_ORDERS_WRITE,
    INVENTORY_READ: CAPABILITY_KEYS.INVENTORY_READ,
} as const;
