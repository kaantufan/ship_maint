import {
    CAPABILITY_KEYS,
    type CapabilityMap,
} from './capabilityRegistry';
import type { UserRole } from '../store/authStore';
import type { Sector } from '../store/facilityStore';

/**
 * Test-only mirror of backend/src/services/capabilityService.ts.
 *
 * The frontend must never invent a role policy for parity tests.  This helper
 * intentionally keeps every key from the server contract, then applies the
 * same sector/SLA narrowing as getFacilityCapabilities().  If the backend
 * policy changes, this fixture must change in the same review so the rendered
 * role matrix cannot silently become a weaker assertion.
 */
const FLEET_SECTORS: readonly Sector[] = ['MARITIME', 'AVIATION', 'TRANSPORTATION'];
const CERTIFICATE_SECTORS: readonly Sector[] = ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'];
const SURVEY_SECTORS: readonly Sector[] = ['MARITIME'];
const COMPLIANCE_SECTORS: readonly Sector[] = ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'];

const EMPTY_CAPABILITIES: CapabilityMap = Object.fromEntries(
    Object.values(CAPABILITY_KEYS).map((key) => [key, false]),
) as CapabilityMap;

function atLeast(role: UserRole, minimum: UserRole): boolean {
    const hierarchy: UserRole[] = [
        'REQUESTER', 'VIEWER', 'TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN',
    ];
    return hierarchy.indexOf(role) >= hierarchy.indexOf(minimum);
}

/** Exact actor map for a user without an operational rank override. */
export function backendActorCapabilities(role: UserRole): CapabilityMap {
    const canRead = atLeast(role, 'REQUESTER');
    const canTechnicianWrite = atLeast(role, 'TECHNICIAN');
    return {
        ...EMPTY_CAPABILITIES,
        [CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]: role === 'ADMIN',
        [CAPABILITY_KEYS.PERSONNEL_OPERATIONAL_MANAGE]: role === 'ADMIN' || role === 'SUPER_ADMIN',
        [CAPABILITY_KEYS.PERSONNEL_READ]: canRead,
        [CAPABILITY_KEYS.SETTINGS_MANAGE]: role === 'ADMIN' || role === 'SUPER_ADMIN',
        [CAPABILITY_KEYS.FACILITIES_READ]: canRead,
        [CAPABILITY_KEYS.FACILITIES_MANAGE]: role === 'ADMIN' || role === 'SUPER_ADMIN',
        [CAPABILITY_KEYS.SUPPLIERS_READ]: canRead,
        [CAPABILITY_KEYS.MANUALS_READ]: canRead,
        [CAPABILITY_KEYS.REPORTS_READ]: atLeast(role, 'VIEWER'),
        [CAPABILITY_KEYS.CHECKLISTS_READ]: role === 'ADMIN' || role === 'SUPER_ADMIN',
        [CAPABILITY_KEYS.MAINTENANCE_READ]: canRead,
        [CAPABILITY_KEYS.MAINTENANCE_WRITE]: canTechnicianWrite,
        [CAPABILITY_KEYS.WORK_ORDERS_READ]: canRead,
        [CAPABILITY_KEYS.WORK_ORDERS_WRITE]: canTechnicianWrite,
        [CAPABILITY_KEYS.INVENTORY_READ]: canRead,
        [CAPABILITY_KEYS.INVENTORY_WRITE]: canTechnicianWrite,
        [CAPABILITY_KEYS.MATERIAL_REQUESTS_READ]: canRead,
        [CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE]: canTechnicianWrite,
        [CAPABILITY_KEYS.PROCUREMENT_READ]: atLeast(role, 'VIEWER'),
        [CAPABILITY_KEYS.PROCUREMENT_CREATE]: canTechnicianWrite,
        [CAPABILITY_KEYS.PROCUREMENT_APPROVE]: atLeast(role, 'MANAGER'),
        [CAPABILITY_KEYS.SLA_READ]: atLeast(role, 'VIEWER'),
        [CAPABILITY_KEYS.SLA_CONFIGURE]: role === 'ADMIN',
        [CAPABILITY_KEYS.FLEET_READ]: canRead,
        [CAPABILITY_KEYS.CERTIFICATES_READ]: atLeast(role, 'VIEWER'),
        [CAPABILITY_KEYS.SURVEYS_READ]: atLeast(role, 'VIEWER'),
        [CAPABILITY_KEYS.COMPLIANCE_READ]: atLeast(role, 'VIEWER'),
    };
}

/** Exact facility map for the backend sector presets and an enabled SLA. */
export function backendFacilityCapabilities(
    role: UserRole,
    sector: Sector,
    slaEnabled = true,
): CapabilityMap {
    const capabilities = backendActorCapabilities(role);
    capabilities[CAPABILITY_KEYS.FLEET_READ] = capabilities[CAPABILITY_KEYS.FLEET_READ]
        && FLEET_SECTORS.includes(sector);
    capabilities[CAPABILITY_KEYS.CERTIFICATES_READ] = capabilities[CAPABILITY_KEYS.CERTIFICATES_READ]
        && CERTIFICATE_SECTORS.includes(sector);
    capabilities[CAPABILITY_KEYS.SURVEYS_READ] = capabilities[CAPABILITY_KEYS.SURVEYS_READ]
        && SURVEY_SECTORS.includes(sector);
    capabilities[CAPABILITY_KEYS.COMPLIANCE_READ] = capabilities[CAPABILITY_KEYS.COMPLIANCE_READ]
        && COMPLIANCE_SECTORS.includes(sector);
    capabilities[CAPABILITY_KEYS.SLA_READ] = capabilities[CAPABILITY_KEYS.SLA_READ] && slaEnabled;
    return capabilities;
}
