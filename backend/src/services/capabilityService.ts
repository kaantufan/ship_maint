import { Sector, UserRole } from '@prisma/client';
import { getRoleLevel, ROLE_HIERARCHY } from '../config/rbac';
import { getSectorFeatures, type FacilityFeature } from '../config/sectorPresets';

/** Stable keys shared by auth payloads and navigation/route guards. */
export const CAPABILITY_KEYS = {
    TENANT_ACCESS_MANAGE: 'tenant.access.manage',
    PERSONNEL_OPERATIONAL_MANAGE: 'personnel.operational.manage',
    PERSONNEL_READ: 'personnel.read',
    SETTINGS_MANAGE: 'settings.manage',
    FACILITIES_READ: 'facilities.read',
    FACILITIES_MANAGE: 'facilities.manage',
    SUPPLIERS_READ: 'suppliers.read',
    MANUALS_READ: 'manuals.read',
    REPORTS_READ: 'reports.read',
    CHECKLISTS_READ: 'checklists.read',
    MAINTENANCE_READ: 'maintenance.read',
    MAINTENANCE_WRITE: 'maintenance.write',
    WORK_ORDERS_READ: 'work-orders.read',
    WORK_ORDERS_WRITE: 'work-orders.write',
    INVENTORY_READ: 'inventory.read',
    INVENTORY_WRITE: 'inventory.write',
    MATERIAL_REQUESTS_READ: 'material-requests.read',
    MATERIAL_REQUESTS_CREATE: 'material-requests.create',
    PROCUREMENT_READ: 'procurement.read',
    PROCUREMENT_CREATE: 'procurement.create',
    PROCUREMENT_APPROVE: 'procurement.approve',
    SLA_READ: 'sla.read',
    SLA_CONFIGURE: 'sla.configure',
    FLEET_READ: 'fleet.read',
    CERTIFICATES_READ: 'certificates.read',
    SURVEYS_READ: 'surveys.read',
    COMPLIANCE_READ: 'compliance.read',
} as const;

export type CapabilityKey = typeof CAPABILITY_KEYS[keyof typeof CAPABILITY_KEYS];
export type CapabilityMap = Record<CapabilityKey, boolean>;

export interface CapabilityActor {
    role: UserRole;
    rank?: {
        canManagePersonnel?: boolean | null;
    } | null;
}

export interface FacilityCapabilityContext {
    sector: Sector;
    slaEnabled: boolean;
}

function atLeast(role: UserRole, minimum: UserRole): boolean {
    return getRoleLevel(role) >= getRoleLevel(minimum);
}

/**
 * Derive global actor capabilities only. Facility/sector/module capabilities
 * are intentionally not included here and must be resolved with a facility
 * context by the facilities endpoint.
 */
export function getActorCapabilities(actor: CapabilityActor): CapabilityMap {
    const { role } = actor;
    const canRead = atLeast(role, UserRole.REQUESTER);
    const canTechnicianWrite = atLeast(role, UserRole.TECHNICIAN);
    return {
        [CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]: role === UserRole.ADMIN,
        [CAPABILITY_KEYS.PERSONNEL_OPERATIONAL_MANAGE]:
            role === UserRole.ADMIN
            || role === UserRole.SUPER_ADMIN
            || actor.rank?.canManagePersonnel === true,
        [CAPABILITY_KEYS.PERSONNEL_READ]: canRead,
        [CAPABILITY_KEYS.SETTINGS_MANAGE]: role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN,
        [CAPABILITY_KEYS.FACILITIES_READ]: canRead,
        [CAPABILITY_KEYS.FACILITIES_MANAGE]: role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN,
        [CAPABILITY_KEYS.SUPPLIERS_READ]: canRead,
        [CAPABILITY_KEYS.MANUALS_READ]: canRead,
        [CAPABILITY_KEYS.REPORTS_READ]: atLeast(role, UserRole.VIEWER),
        [CAPABILITY_KEYS.CHECKLISTS_READ]:
            role === UserRole.ADMIN
            || role === UserRole.SUPER_ADMIN
            || actor.rank?.canManagePersonnel === true,
        [CAPABILITY_KEYS.MAINTENANCE_READ]: canRead,
        [CAPABILITY_KEYS.MAINTENANCE_WRITE]: canTechnicianWrite,
        [CAPABILITY_KEYS.WORK_ORDERS_READ]: canRead,
        [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: canTechnicianWrite,
        [CAPABILITY_KEYS.INVENTORY_READ]: canRead,
        [CAPABILITY_KEYS.INVENTORY_WRITE]: canTechnicianWrite,
        [CAPABILITY_KEYS.MATERIAL_REQUESTS_READ]: canRead,
        [CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE]: atLeast(role, UserRole.TECHNICIAN),
        [CAPABILITY_KEYS.PROCUREMENT_READ]: atLeast(role, UserRole.VIEWER),
        [CAPABILITY_KEYS.PROCUREMENT_CREATE]: canTechnicianWrite,
        [CAPABILITY_KEYS.PROCUREMENT_APPROVE]: atLeast(role, UserRole.MANAGER),
        [CAPABILITY_KEYS.SLA_READ]: atLeast(role, UserRole.VIEWER),
        [CAPABILITY_KEYS.SLA_CONFIGURE]: role === UserRole.ADMIN,
        [CAPABILITY_KEYS.FLEET_READ]: canRead,
        [CAPABILITY_KEYS.CERTIFICATES_READ]: atLeast(role, UserRole.VIEWER),
        [CAPABILITY_KEYS.SURVEYS_READ]: atLeast(role, UserRole.VIEWER),
        [CAPABILITY_KEYS.COMPLIANCE_READ]: atLeast(role, UserRole.VIEWER),
    };
}

/**
 * Resolve the actor's capabilities in a concrete facility context.
 *
 * Global role capabilities are deliberately derived first and then narrowed
 * by the facility's sector/module switches.  A facility response is therefore
 * safe to cache only for this actor + facility + authorization epoch.
 */
export function getFacilityCapabilities(
    actor: CapabilityActor,
    facility: FacilityCapabilityContext,
): CapabilityMap {
    const capabilities = getActorCapabilities(actor);
    const features = new Set(getSectorFeatures(facility.sector));
    const has = (feature: FacilityFeature | 'SLA'): boolean => feature === 'SLA'
        ? facility.slaEnabled
        : features.has(feature);

    capabilities[CAPABILITY_KEYS.FLEET_READ] = capabilities[CAPABILITY_KEYS.FLEET_READ] && has('FLEET');
    capabilities[CAPABILITY_KEYS.CERTIFICATES_READ] = capabilities[CAPABILITY_KEYS.CERTIFICATES_READ] && has('CERTIFICATES');
    capabilities[CAPABILITY_KEYS.SURVEYS_READ] = capabilities[CAPABILITY_KEYS.SURVEYS_READ] && has('SURVEYS');
    capabilities[CAPABILITY_KEYS.COMPLIANCE_READ] = capabilities[CAPABILITY_KEYS.COMPLIANCE_READ] && has('COMPLIANCE');
    capabilities[CAPABILITY_KEYS.SLA_READ] = capabilities[CAPABILITY_KEYS.SLA_READ] && has('SLA');

    // Personnel/checklists are operationally scoped; the existing personnel
    // manager policy remains the single source of truth for both surfaces.
    capabilities[CAPABILITY_KEYS.CHECKLISTS_READ] =
        capabilities[CAPABILITY_KEYS.CHECKLISTS_READ] && has('CHECKLIST');
    return capabilities;
}

export function isCapabilityKey(value: string): value is CapabilityKey {
    return (Object.values(CAPABILITY_KEYS) as string[]).includes(value);
}

export function emptyCapabilityMap(): CapabilityMap {
    return Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, false])) as CapabilityMap;
}

// Keep the hierarchy referenced here so accidental role additions fail type
// review rather than silently acquiring a capability through an unknown rank.
export const capabilityRoleHierarchy = [...ROLE_HIERARCHY];
