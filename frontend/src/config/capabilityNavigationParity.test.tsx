import { describe, expect, it } from 'vitest';
import { getBottomNavigationDefinitions } from '../components/BottomNav';
import { getSidebarItemsForSector, SIDEBAR_ITEMS } from './sidebarRegistry';
import {
    ACTION_ITEMS,
    CAPABILITY_KEYS,
    canUseActionItem,
    canUseNavigationItem,
    canUseSearchRecord,
    FEATURE_NAVIGATION_IDS,
    getNavigationItemForPath,
    getNavigationItem,
    getMobileNavigationItems,
    isNavigationItemVisibleForSector,
    NAVIGATION_ITEMS,
    type CapabilityMap,
} from './capabilityRegistry';
import { buildPaletteCommands } from '../lib/paletteCommands';
import type { UserRole } from '../store/authStore';
import type { Sector } from '../store/facilityStore';
import {
    backendActorCapabilities,
    backendFacilityCapabilities,
} from './capabilityBackendFixture';

const roles: UserRole[] = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'];
const PARITY_SECTORS: Sector[] = [
    'DEFAULT', 'MARITIME', 'AVIATION', 'MANUFACTURING', 'FACILITY_MANAGEMENT',
    'TRANSPORTATION', 'ENERGY', 'TELECOMMUNICATIONS', 'AGRICULTURE',
    'CONSTRUCTION', 'WATER_WASTEWATER',
];
const term = {
    dashboard: 'Dashboard', workOrders: 'Work Orders', maintenance: 'Maintenance',
    fleet: 'Fleet', facilities: 'Facilities', inventory: 'Inventory', suppliers: 'Suppliers',
    manuals: 'Manuals', personnel: 'Personnel', settings: 'Settings', facility: 'Facility',
} as never;
const translate = (key: string, fallback?: string) => fallback ?? key;

function capabilitiesFor(role: UserRole, sector: Sector = 'DEFAULT'): CapabilityMap {
    return backendFacilityCapabilities(role, sector, true);
}

const userFor = (role: UserRole) => ({
    id: role.toLowerCase(), email: `${role.toLowerCase()}@test.invalid`, name: role,
    role, companyId: 'company-1', companyName: 'Neryth',
});

describe('capability navigation parity', () => {
    it('resolves every direct collection/detail route through the canonical registry', () => {
        const ids = new Set<string>();
        const hrefs = new Set<string>();
        for (const item of NAVIGATION_ITEMS) {
            expect(ids.has(item.id)).toBe(false);
            expect(hrefs.has(item.href)).toBe(false);
            ids.add(item.id);
            hrefs.add(item.href);
            expect(getNavigationItemForPath(item.href)).toBe(item);
            if (item.href !== '/') {
                expect(getNavigationItemForPath(`${item.href}/detail`)).toBe(item);
            }
        }

        for (const navigationId of Object.values(FEATURE_NAVIGATION_IDS)) {
            expect(NAVIGATION_ITEMS.some((item) => item.id === navigationId)).toBe(true);
        }
    });

    it.each(roles)('%s makes the same decision across sidebar, mobile, palette and direct route', (role) => {
        const facilityId = 'facility-1';
        const sector = 'DEFAULT' as const;
        const capabilities = capabilitiesFor(role, sector);
        const sidebarIds = ['OPERATIONS', 'ASSETS', 'REFERENCE', 'INSIGHTS', 'MANAGEMENT']
            .flatMap((group) => getSidebarItemsForSector(sector, group as never, userFor(role), {
                capabilities, facilityId, slaEnabled: true,
            }).map((item) => item.id));
        const mobileIds = [
            ...getBottomNavigationDefinitions(capabilities, facilityId, sector).bottom,
            ...getBottomNavigationDefinitions(capabilities, facilityId, sector).more,
        ].map((item) => item.id);
        const palette = buildPaletteCommands(term, translate, false, capabilities, facilityId);
        const palettePaths = new Set(palette.map((command) => command.path));

        for (const id of ['dashboard', 'work-orders', 'maintenance', 'facilities', 'inventory', 'manuals', 'personnel', 'settings', 'access-management']) {
            const item = getNavigationItem(id)!;
            const expected = canUseNavigationItem(item, capabilities, facilityId);
            const inSidebar = sidebarIds.includes(id);
            // A tenant admin reaches Personnel from Access Management, not the menu.
            const adminPersonnel = id === 'personnel' && capabilities[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE] === true;
            expect(inSidebar).toBe(expected && !adminPersonnel);
            expect(palettePaths.has(item.href)).toBe(expected);
            if (mobileIds.includes(id)) expect(expected).toBe(true);
        }
    });

    it.each(roles.flatMap((role) => PARITY_SECTORS.map((sector) => ({ role, sector }))))(
        '$role $sector keeps the tenant-level Facilities entry identical on desktop, mobile and palette',
        ({ role, sector }) => {
            const capabilities = capabilitiesFor(role, sector);
            const facilityId = 'facility-1';
            const item = getNavigationItem('facilities')!;
            const sidebarIds = getSidebarItemsForSector(sector, 'MANAGEMENT', userFor(role), {
                capabilities, facilityId, slaEnabled: true,
            }).map((candidate) => candidate.id);
            const mobileIds = [
                ...getBottomNavigationDefinitions(capabilities, facilityId, sector).bottom,
                ...getBottomNavigationDefinitions(capabilities, facilityId, sector).more,
            ].map((candidate) => candidate.id);
            const palette = buildPaletteCommands(term, translate, sector, capabilities, facilityId);

            expect(item.sectorScope).toBeUndefined();
            expect(isNavigationItemVisibleForSector(item, sector)).toBe(true);
            expect(sidebarIds).toContain('facilities');
            expect(mobileIds).toContain('facilities');
            expect(palette.some((command) => command.path === item.href)).toBe(true);
        },
    );

    it('projects sector scope from the canonical registry instead of sidebar metadata', () => {
        for (const item of SIDEBAR_ITEMS) {
            const canonical = getNavigationItem(item.id)!;
            expect(item.sectorScope).toEqual(canonical.sectorScope);
            expect(item.href).toBe(canonical.href);
            expect(item.capability).toBe(canonical.capability);
            expect(item.facilityContext).toBe(canonical.facilityContext);
        }
    });

    it('uses the complete backend actor policy for role-sensitive keys', () => {
        const technician = backendActorCapabilities('TECHNICIAN');
        for (const key of [
            CAPABILITY_KEYS.REPORTS_READ,
            CAPABILITY_KEYS.PROCUREMENT_READ,
            CAPABILITY_KEYS.SLA_READ,
            CAPABILITY_KEYS.CERTIFICATES_READ,
            CAPABILITY_KEYS.SURVEYS_READ,
            CAPABILITY_KEYS.COMPLIANCE_READ,
            CAPABILITY_KEYS.PROCUREMENT_CREATE,
        ]) expect(technician[key]).toBe(true);
        expect(technician[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(false);
        expect(technician[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(false);

        const manager = backendActorCapabilities('MANAGER');
        expect(manager[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(true);
        expect(manager[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);

        const admin = backendActorCapabilities('ADMIN');
        expect(admin[CAPABILITY_KEYS.CHECKLISTS_READ]).toBe(true);
        expect(admin[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(true);
        expect(admin[CAPABILITY_KEYS.PROCUREMENT_APPROVE]).toBe(true);

        const superAdmin = backendActorCapabilities('SUPER_ADMIN');
        expect(superAdmin[CAPABILITY_KEYS.CHECKLISTS_READ]).toBe(true);
        expect(superAdmin[CAPABILITY_KEYS.SLA_CONFIGURE]).toBe(false);
        expect(superAdmin[CAPABILITY_KEYS.TENANT_ACCESS_MANAGE]).toBe(false);
    });

    it('does not expose omitted capability snapshots', () => {
        expect(buildPaletteCommands(term, translate, false)).toEqual([]);
        expect(getBottomNavigationDefinitions(undefined, 'facility-1', 'DEFAULT')).toEqual({ bottom: [], more: [] });
        expect(getSidebarItemsForSector('DEFAULT', 'MANAGEMENT', userFor('ADMIN'), undefined as never)).toEqual([]);
    });

    it('keeps canonical facilities href identical to the mobile projection', () => {
        const capabilities = capabilitiesFor('ADMIN');
        const canonical = getNavigationItem('facilities')!;
        expect(canonical.href).toBe('/facilities');
        expect(getBottomNavigationDefinitions(capabilities, null, 'DEFAULT').bottom)
            .toContainEqual({ id: 'facilities', href: '/facilities' });
    });

    it.each(PARITY_SECTORS)('projects selected-facility assets universally with facilities.read (%s)', (sector) => {
        const capabilities = capabilitiesFor('ADMIN', sector);
        const item = getNavigationItem('fleet')!;
        const defs = getBottomNavigationDefinitions(capabilities, 'facility-1', sector);
        const sidebarIds = getSidebarItemsForSector(sector, 'ASSETS', userFor('ADMIN'), {
            capabilities, facilityId: 'facility-1', slaEnabled: true,
        }).map((candidate) => candidate.id);
        const commands = buildPaletteCommands(term, translate, sector, capabilities, 'facility-1');

        expect(item.capability).toBe(CAPABILITY_KEYS.FACILITIES_READ);
        expect(item.href).toBe('/assets');
        expect(item.sectorScope).toBeUndefined();
        expect(sidebarIds).toContain('fleet');
        expect(defs.more).toContainEqual({ id: 'fleet', href: '/assets' });
        expect(commands.some((candidate) => candidate.path === '/assets')).toBe(true);
        expect(commands.some((candidate) => candidate.path === '/fleet')).toBe(false);
    });

    it('keeps quick actions and global search record filters on the canonical capability contract', () => {
        const capabilities = capabilitiesFor('ADMIN');
        const commands = buildPaletteCommands(term, translate, true, capabilities, 'facility-1');
        const commandPaths = new Set(commands.map((command) => command.path));

        for (const action of ACTION_ITEMS) {
            expect(commandPaths.has(action.href)).toBe(canUseActionItem(action, capabilities, 'facility-1'));
        }

        expect(canUseSearchRecord('workOrder', capabilities, null, null)).toBe(false);
        expect(canUseSearchRecord('workOrder', capabilities, 'facility-1', 'facility-2')).toBe(true);
        expect(canUseSearchRecord('part', capabilities, 'facility-1', 'facility-1')).toBe(true);
        expect(canUseSearchRecord('facility', capabilities, null)).toBe(true);
        expect(canUseSearchRecord('personnel', capabilities, null)).toBe(true);

        const unavailable = {};
        expect(canUseSearchRecord('workOrder', unavailable, 'facility-1')).toBe(false);
        expect(canUseSearchRecord('personnel', unavailable, 'facility-1')).toBe(false);
    });

    it('derives mobile and palette membership from the canonical registries', () => {
        const capabilities = capabilitiesFor('SUPER_ADMIN');
        const maritimeCapabilities = capabilitiesFor('SUPER_ADMIN', 'MARITIME');
        const allMobileIds = [
            ...getMobileNavigationItems('primary'),
            ...getMobileNavigationItems('more'),
        ].map((item) => item.id);
        expect(new Set(allMobileIds).size).toBe(allMobileIds.length);

        const defaultCommands = buildPaletteCommands(term, translate, false, capabilities, 'facility-1');
        const maritimeCommands = buildPaletteCommands(term, translate, true, maritimeCapabilities, 'facility-1');
        const defaultPaths = new Set(defaultCommands.filter((command) => command.section === 'navigation').map((command) => command.path));
        const maritimePaths = new Set(maritimeCommands.filter((command) => command.section === 'navigation').map((command) => command.path));

        for (const item of getMobileNavigationItems('primary')) {
            expect(defaultPaths.has(item.href)).toBe(true);
        }
        for (const item of getMobileNavigationItems('more')) {
            expect(maritimePaths.has(item.href)).toBe(true);
        }
        for (const action of ACTION_ITEMS) {
            expect(defaultCommands.some((command) => command.path === action.href)).toBe(canUseActionItem(action, capabilities, 'facility-1'));
        }
    });
});
