/**
 * Frontend capability contract.
 *
 * The backend is authoritative.  This file only describes which server
 * capability protects a navigation/route surface so every presentation layer
 * (desktop, mobile, palette, and direct URLs) makes the same decision.
 */

import type { Sector } from '../store/facilityStore';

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
export type CapabilityMap = Partial<Record<CapabilityKey, boolean>>;

export interface NavigationItemDef {
    id: string;
    href: string;
    capability: CapabilityKey;
    facilityContext: 'none' | 'optional' | 'required';
    mobilePlacement?: 'primary' | 'more';
    /**
     * Optional sector gate shared by every navigation presentation.  A
     * missing scope means the route is available in every sector. Scoped
     * entries use an explicit sector list so the policy is inspectable and
     * cannot drift between desktop, mobile, palette and direct URLs.
     */
    sectorScope?: readonly Sector[];
}

/** Canonical sector scopes consumed by every navigation surface. */
export const CERTIFICATE_SECTORS: readonly Sector[] = ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'];
export const SURVEY_SECTORS: readonly Sector[] = ['MARITIME'];
export const COMPLIANCE_SECTORS: readonly Sector[] = ['MARITIME', 'AVIATION', 'ENERGY', 'WATER_WASTEWATER'];

/**
 * Quick actions are navigation decisions too, but they do not represent a
 * persistent shell destination. Keeping them in this contract prevents a
 * command palette/shortcut surface from accidentally becoming a capability
 * bypass.
 */
export interface ActionItemDef {
    id: string;
    href: string;
    capability: CapabilityKey;
    facilityContext: 'none' | 'optional' | 'required';
}

export type SearchRecordKind = 'workOrder' | 'facility' | 'part' | 'personnel';

/** Canonical route decisions shared by all navigation surfaces. */
export const NAVIGATION_ITEMS: readonly NavigationItemDef[] = [
    { id: 'dashboard', href: '/', capability: CAPABILITY_KEYS.WORK_ORDERS_READ, facilityContext: 'optional', mobilePlacement: 'primary' },
    { id: 'work-orders', href: '/work-orders', capability: CAPABILITY_KEYS.WORK_ORDERS_READ, facilityContext: 'required', mobilePlacement: 'primary' },
    { id: 'maintenance', href: '/maintenance', capability: CAPABILITY_KEYS.MAINTENANCE_READ, facilityContext: 'required', mobilePlacement: 'primary' },
    { id: 'fleet', href: '/assets', capability: CAPABILITY_KEYS.FACILITIES_READ, facilityContext: 'required', mobilePlacement: 'more' },
    { id: 'facilities', href: '/facilities', capability: CAPABILITY_KEYS.FACILITIES_READ, facilityContext: 'optional', mobilePlacement: 'primary' },
    { id: 'inventory', href: '/inventory', capability: CAPABILITY_KEYS.INVENTORY_READ, facilityContext: 'required', mobilePlacement: 'more' },
    { id: 'suppliers', href: '/suppliers', capability: CAPABILITY_KEYS.SUPPLIERS_READ, facilityContext: 'optional', mobilePlacement: 'more' },
    { id: 'manuals', href: '/manuals', capability: CAPABILITY_KEYS.MANUALS_READ, facilityContext: 'optional', mobilePlacement: 'more' },
    { id: 'personnel', href: '/personnel', capability: CAPABILITY_KEYS.PERSONNEL_OPERATIONAL_MANAGE, facilityContext: 'optional' },
    { id: 'access-management', href: '/access-management', capability: CAPABILITY_KEYS.TENANT_ACCESS_MANAGE, facilityContext: 'none' },
    { id: 'settings', href: '/settings', capability: CAPABILITY_KEYS.SETTINGS_MANAGE, facilityContext: 'none' },
    { id: 'purchase-orders', href: '/purchase-orders', capability: CAPABILITY_KEYS.PROCUREMENT_READ, facilityContext: 'optional' },
    { id: 'material-requests', href: '/material-requests', capability: CAPABILITY_KEYS.MATERIAL_REQUESTS_READ, facilityContext: 'optional' },
    { id: 'reports', href: '/reports', capability: CAPABILITY_KEYS.REPORTS_READ, facilityContext: 'optional' },
    { id: 'checklists', href: '/checklists', capability: CAPABILITY_KEYS.CHECKLISTS_READ, facilityContext: 'required' },
    { id: 'sla', href: '/slas', capability: CAPABILITY_KEYS.SLA_READ, facilityContext: 'required' },
    { id: 'certificates', href: '/certificates', capability: CAPABILITY_KEYS.CERTIFICATES_READ, facilityContext: 'required', sectorScope: CERTIFICATE_SECTORS },
    { id: 'surveys', href: '/surveys', capability: CAPABILITY_KEYS.SURVEYS_READ, facilityContext: 'required', sectorScope: SURVEY_SECTORS },
    { id: 'compliance', href: '/compliance', capability: CAPABILITY_KEYS.COMPLIANCE_READ, facilityContext: 'required', sectorScope: COMPLIANCE_SECTORS },
];

/** Stable ids used by feature guards and direct-route wrappers. Keeping this
 * map next to the canonical route definitions prevents a feature switch from
 * silently acquiring a different capability than its navigation entry. */
export const FEATURE_NAVIGATION_IDS = {
    CERTIFICATES: 'certificates',
    SURVEYS: 'surveys',
    COMPLIANCE: 'compliance',
    SLA: 'sla',
} as const;

export type NavigationItemId = typeof NAVIGATION_ITEMS[number]['id'];

/**
 * Modules hidden from every tenant because they do nothing real yet
 * (code audit, 29 Nov 2026). A hidden module has no sidebar, mobile, command
 * palette, dashboard or setup-guide entry, and App does not register its
 * routes, so a direct URL gets the normal "page not found". Backend routes are
 * unchanged. To bring a module back, delete its line.
 */
export const HIDDEN_MODULES: readonly string[] = [
    'sla',                 // no work order ever gets an SLA; nobody is warned of a breach
    'checklists',          // templates cannot be applied to or filled in on a work order
    'compliance',          // no framework is ever created; the page is empty for every tenant
    'shift-handover',      // a shift or handover note cannot be written
    'webhooks',            // outgoing webhooks: no event ever fires
    'manual-measurements', // readings are stored but nothing ever shows or uses them
];

export function isModuleHidden(id: string): boolean {
    return HIDDEN_MODULES.includes(id);
}

const BY_ID = new Map(NAVIGATION_ITEMS.map((item) => [item.id, item]));

export const ACTION_ITEMS: readonly ActionItemDef[] = [
    {
        id: 'create-workorder',
        href: '/work-orders?create=true',
        capability: CAPABILITY_KEYS.WORK_ORDERS_WRITE,
        facilityContext: 'required',
    },
    {
        id: 'create-facility',
        href: '/facilities?create=true',
        capability: CAPABILITY_KEYS.FACILITIES_MANAGE,
        facilityContext: 'none',
    },
    {
        id: 'create-maintenance',
        href: '/maintenance?create=true',
        capability: CAPABILITY_KEYS.MAINTENANCE_WRITE,
        facilityContext: 'required',
    },
];

const ACTION_BY_ID = new Map(ACTION_ITEMS.map((item) => [item.id, item]));

export function getNavigationItem(id: string): NavigationItemDef | undefined {
    return BY_ID.get(id);
}

/**
 * Resolve a canonical definition for a direct URL.  Child/detail routes are
 * intentionally mapped to their collection entry (for example
 * `/work-orders/:id` → `work-orders`) so every deep link receives the same
 * capability, facility-context, and sector policy as the shell navigation.
 */
export function getNavigationItemForPath(pathname: string): NavigationItemDef | undefined {
    const path = pathname.split(/[?#]/, 1)[0] || '/';
    return NAVIGATION_ITEMS
        .filter((item) => item.href === '/' ? path === '/' : path === item.href || path.startsWith(`${item.href}/`))
        .sort((left, right) => right.href.length - left.href.length)[0];
}

/** Resolve the canonical entry for legacy guards that still receive a key. */
export function getNavigationItemForCapability(
    capability: CapabilityKey,
    facilityContext: NavigationItemDef['facilityContext'],
): NavigationItemDef | undefined {
    return NAVIGATION_ITEMS.find((item) => (
        item.capability === capability && item.facilityContext === facilityContext
    ));
}

/**
 * Returns the mobile shell membership from the canonical route registry.
 * Presentation layers may attach icons/labels, but must not maintain a
 * second list of primary or "more" route IDs.
 */
export function getMobileNavigationItems(
    placement: 'primary' | 'more',
): NavigationItemDef[] {
    return NAVIGATION_ITEMS.filter((item) => item.mobilePlacement === placement);
}

export function getActionItem(id: string): ActionItemDef | undefined {
    return ACTION_BY_ID.get(id);
}

export function hasCapability(
    capabilities: CapabilityMap | null | undefined,
    capability: CapabilityKey,
): boolean {
    // Missing and false are intentionally identical: the UI fails closed while
    // the authoritative request is loading or unavailable.
    return capabilities?.[capability] === true;
}

export function canUseNavigationItem(
    item: NavigationItemDef,
    capabilities: CapabilityMap | null | undefined,
    facilityId?: string | null,
): boolean {
    if (isModuleHidden(item.id)) return false;
    if (item.facilityContext === 'required' && !facilityId) return false;
    return hasCapability(capabilities, item.capability);
}

/**
 * Apply the canonical sector policy.  Unknown/loading facility context is a
 * fail-closed state for explicitly scoped entries; unscoped routes (for
 * example Facilities) remain available because they are tenant-level entry
 * points and do not require a selected facility.
 */
export function isNavigationItemVisibleForSector(
    item: NavigationItemDef,
    sector: Sector | undefined,
): boolean {
    if (!item.sectorScope) return true;
    if (!sector) return false;
    return item.sectorScope.includes(sector);
}

export function canUseActionItem(
    item: ActionItemDef,
    capabilities: CapabilityMap | null | undefined,
    facilityId?: string | null,
): boolean {
    if (item.facilityContext === 'required' && !facilityId) return false;
    return hasCapability(capabilities, item.capability);
}

/**
 * Search results are another entry point into protected records. Keep their
 * capability mapping beside the route contract so a palette filter cannot
 * accidentally become a weaker authorization check than the destination.
 */
export function canUseSearchRecord(
    kind: SearchRecordKind,
    capabilities: CapabilityMap | null | undefined,
    currentFacilityId?: string | null,
    recordFacilityId?: string | null,
): boolean {
    if (kind === 'personnel') return hasCapability(capabilities, CAPABILITY_KEYS.PERSONNEL_READ);

    const navigationId = kind === 'workOrder'
        ? 'work-orders'
        : kind === 'part'
            ? 'inventory'
            : 'facilities';
    const item = getNavigationItem(navigationId);
    if (!item) return false;
    return canUseNavigationItem(item, capabilities, recordFacilityId ?? currentFacilityId);
}

/**
 * Project shell metadata onto the canonical route/capability contract. The
 * sidebar owns presentation concerns (icon, label and group); it must never
 * own a second copy of href, facility scope, or authorization semantics.
 */
export function projectNavigationItem<T extends { id: string }>(item: T): T & Pick<NavigationItemDef, 'href' | 'capability' | 'facilityContext' | 'sectorScope'> {
    const navigationItem = getNavigationItem(item.id);
    if (!navigationItem) {
        throw new Error(`Unknown canonical navigation item: ${item.id}`);
    }
    return {
        ...item,
        href: navigationItem.href,
        capability: navigationItem.capability,
        facilityContext: navigationItem.facilityContext,
        sectorScope: navigationItem.sectorScope,
    };
}
