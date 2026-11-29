import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import RequireCapability from '../components/RequireCapability';
import { getBottomNavigationDefinitions } from '../components/BottomNav';
import { buildPaletteCommands } from '../lib/paletteCommands';
import {
    CAPABILITY_KEYS,
    getNavigationItem,
    isModuleHidden,
    type CapabilityMap,
    type NavigationItemDef,
    type NavigationItemId,
} from './capabilityRegistry';
import { getSidebarItemsForSector, SIDEBAR_ITEMS } from './sidebarRegistry';
import type { UserRole } from '../store/authStore';
import type { Sector } from '../store/facilityStore';
import { backendFacilityCapabilities } from './capabilityBackendFixture';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

const mockUseCapabilities = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useCapabilities', () => ({ useCapabilities: mockUseCapabilities }));

const roles: UserRole[] = [
    'SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER',
];
const sectors: Sector[] = [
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

function emptyCapabilities(): CapabilityMap {
    return Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, false])) as CapabilityMap;
}

/** Mirrors the backend actor policy only for deterministic UI parity fixtures. */
function actorCapabilities(role: UserRole, sector: Sector = 'DEFAULT'): CapabilityMap {
    return backendFacilityCapabilities(role, sector, true);
}

function userFor(role: UserRole) {
    return {
        id: role.toLowerCase(), email: `${role.toLowerCase()}@test.invalid`, name: role,
        role, companyId: 'company-1', companyName: 'Neryth',
    } as never;
}

function desktopDecision(item: NavigationItemDef, sector: Sector, capabilities: CapabilityMap, facilityId: string) {
    const sidebarItem = SIDEBAR_ITEMS.find((candidate) => candidate.id === item.id);
    if (!sidebarItem) return false;
    return getSidebarItemsForSector(sector, sidebarItem.group, userFor('ADMIN'), {
        capabilities,
        facilityId,
        slaEnabled: true,
    }).some((candidate) => candidate.id === item.id);
}

function mobileDecision(item: NavigationItemDef, capabilities: CapabilityMap, facilityId: string, sector: Sector) {
    const definitions = getBottomNavigationDefinitions(capabilities, facilityId, sector);
    return [...definitions.bottom, ...definitions.more].some((candidate) => candidate.id === item.id);
}

function paletteDecision(item: NavigationItemDef, capabilities: CapabilityMap, facilityId: string, sector: Sector) {
    const commands = buildPaletteCommands(term, translate, sector, capabilities, facilityId);
    return commands.some((command) => command.path === item.href);
}

function directRouteDecision(item: NavigationItemDef, capabilities: CapabilityMap, facilityId: string, state: string) {
    mockUseCapabilities.mockReturnValue({
        capabilities,
        facilityId,
        isLoading: state === 'loading',
        isFetching: false,
        isError: state === 'error',
        hasAuthoritativeSnapshot: state === 'ready',
        authzEpoch: state === 'stale' ? 'epoch-old' : 'epoch-current',
    });
    render(
        <MemoryRouter
            initialEntries={[item.href]}
        >
            <RequireCapability navigationId={item.id as NavigationItemId} capability={item.capability} facilityContext={item.facilityContext}>
                <span data-testid="authorized-route">authorized</span>
            </RequireCapability>
        </MemoryRouter>,
    );
    return Boolean(screen.queryByTestId('authorized-route'));
}

describe('capability navigation surface matrix', () => {
    afterEach(() => {
        cleanup();
        mockUseCapabilities.mockReset();
    });

    it.each(roles.flatMap((role) => sectors.map((sector) => ({ role, sector }))))(
        '$role $sector makes one work-order definition agree on desktop, mobile, palette and direct URL',
        ({ role, sector }) => {
            const item = getNavigationItem('work-orders')!;
            const capabilities = actorCapabilities(role, sector);
            const facilityId = 'facility-current';
            const expected = capabilities[CAPABILITY_KEYS.WORK_ORDERS_READ] === true;

            expect(desktopDecision(item, sector, capabilities, facilityId)).toBe(expected);
            expect(mobileDecision(item, capabilities, facilityId, sector)).toBe(expected);
            expect(paletteDecision(item, capabilities, facilityId, sector)).toBe(expected);
            expect(directRouteDecision(item, capabilities, facilityId, 'ready')).toBe(expected);
        },
    );

    it.each(sectors)('allows selected-facility assets on every surface for %s', (sector) => {
        const item = getNavigationItem('fleet')!;
        const capabilities = actorCapabilities('ADMIN', sector);
        const facilityId = 'facility-current';

        expect(item.capability).toBe(CAPABILITY_KEYS.FACILITIES_READ);
        expect(item.href).toBe('/assets');
        expect(desktopDecision(item, sector, capabilities, facilityId)).toBe(true);
        expect(mobileDecision(item, capabilities, facilityId, sector)).toBe(true);
        expect(paletteDecision(item, capabilities, facilityId, sector)).toBe(true);
        expect(directRouteDecision(item, capabilities, facilityId, 'ready')).toBe(true);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('hides every listed module on desktop, mobile, palette and direct URL even with full capabilities', () => {
        const capabilities = Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, true])) as CapabilityMap;
        for (const id of ['sla', 'checklists', 'compliance'].filter(isModuleHidden)) {
            const item = getNavigationItem(id)!;
            const sector = item.sectorScope?.[0] ?? 'DEFAULT';
            expect(desktopDecision(item, sector, capabilities, 'facility-current'), id).toBe(false);
            expect(mobileDecision(item, capabilities, 'facility-current', sector), id).toBe(false);
            expect(paletteDecision(item, capabilities, 'facility-current', sector), id).toBe(false);
            expect(directRouteDecision(item, capabilities, 'facility-current', 'ready'), id).toBe(false);
            cleanup();
        }
    });

    it('rejects legacy fleet.read when authoritative facilities.read is denied', () => {
        const item = getNavigationItem('fleet')!;
        const capabilities = emptyCapabilities();
        capabilities[CAPABILITY_KEYS.FLEET_READ] = true;
        const facilityId = 'facility-current';

        expect(desktopDecision(item, 'MARITIME', capabilities, facilityId)).toBe(false);
        expect(mobileDecision(item, capabilities, facilityId, 'MARITIME')).toBe(false);
        expect(paletteDecision(item, capabilities, facilityId, 'MARITIME')).toBe(false);
        expect(directRouteDecision(item, capabilities, facilityId, 'ready')).toBe(false);
        expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    it.each(sectors.flatMap((sector) => (['loading', 'error', 'partial', 'stale'] as const).map((state) => ({ sector, state }))))(
        '$sector/$state facility switch snapshot fails closed across all surfaces',
        ({ sector, state }) => {
        const item = getNavigationItem('work-orders')!;
        const facilityId = state === 'stale' ? 'facility-next' : 'facility-current';
        const capabilities = emptyCapabilities();

        expect(desktopDecision(item, sector, capabilities, facilityId)).toBe(false);
        expect(mobileDecision(item, capabilities, facilityId, sector)).toBe(false);
        expect(paletteDecision(item, capabilities, facilityId, sector)).toBe(false);
        expect(directRouteDecision(item, capabilities, facilityId, state)).toBe(false);
        if (state !== 'loading') {
            expect(screen.getByRole('alert')).toBeInTheDocument();
        }
    });
});
