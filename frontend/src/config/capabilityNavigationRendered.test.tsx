import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuthStore, type User, type UserRole } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import type { Sector } from '../store/facilityStore';
import {
    CAPABILITY_KEYS,
    FLEET_SECTORS,
    type CapabilityMap,
} from './capabilityRegistry';
import {
    backendActorCapabilities,
    backendFacilityCapabilities,
} from './capabilityBackendFixture';

const capabilityState = vi.hoisted(() => ({
    current: {
        capabilities: {} as CapabilityMap,
        facilityId: 'facility-1',
        authzEpoch: 'epoch-1',
        hasAuthoritativeSnapshot: true,
        isLoading: false,
        isFetching: false,
        isError: false,
        error: null,
        refetch: vi.fn(),
    },
}));

const searchGlobal = vi.hoisted(() => vi.fn());

vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => capabilityState.current,
}));

vi.mock('../hooks/useScrollDirection', () => ({
    useScrollDirection: () => 'up',
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        facility: 'Facility', facilities: 'Facilities', system: 'System', systems: 'Systems',
        part: 'Part', parts: 'Parts', dashboard: 'Dashboard', fleet: 'Fleet',
        workOrders: 'Work Orders', maintenance: 'Maintenance', inventory: 'Inventory',
        suppliers: 'Suppliers', manuals: 'Manuals', certificates: 'Certificates',
        personnel: 'Personnel', settings: 'Settings', management: 'Management',
        mainMenu: 'Main Menu', systemAdmin: 'System Admin', myAccount: 'My Account',
        logOut: 'Log Out', collapseMenu: 'Collapse Menu', expandMenu: 'Expand Menu',
        maintenanceSystem: 'Maintenance System',
    }),
}));

vi.mock('../utils/pwa', () => ({ hapticFeedback: vi.fn(), requestPersistentStorage: vi.fn() }));

vi.mock('../services/api', () => ({
    searchAPI: { global: searchGlobal },
    authAPI: { me: vi.fn().mockResolvedValue({ data: { company: null } }), logout: vi.fn() },
}));

vi.mock('../services/queryKeys', () => ({
    queryKeys: {
        auth: { me: () => ['auth-me'] },
        facilities: { all: () => ['facilities'] },
    },
}));

vi.mock('../hooks/useBranding', () => ({
    useBranding: () => ({ branding: { appTitle: 'Neryth', logoUrl: null } }),
}));

vi.mock('../store/adminStore', () => ({
    useAdminStore: () => ({
        impersonation: { isImpersonating: false },
        stopImpersonation: vi.fn(),
    }),
}));

vi.mock('../store/networkStore', () => ({
    useNetworkStore: () => ({ initialize: vi.fn() }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallbackOrOptions?: unknown) => {
            const values: Record<string, string> = {
                'nav.mobileNavAria': 'Mobile navigation',
                'nav.more': 'More',
                'nav.operations': 'Operations',
                'nav.assets': 'Assets',
                'nav.reference': 'Reference',
                'nav.insights': 'Insights',
                'nav.logOut': 'Log out',
                'nav.myAccount': 'My account',
                'accessManagement.title': 'Access Management',
                'purchaseOrders.title': 'Purchase Orders',
                'purchaseOrders.materialRequests': 'Material Requests',
                'reports.title': 'Reports',
                'checklists.title': 'Checklists',
                'sla.title': 'SLA',
                'nav.surveys': 'Surveys',
                'compliance.title': 'Compliance',
                'errors.unauthorized': 'Unauthorized',
                'errors.forbidden': 'Forbidden',
                'common.goBack': 'Go back',
                'common.close': 'Close',
                'shortcuts.title': 'Keyboard Shortcuts',
                'shortcuts.navigation': 'Navigation',
                'shortcuts.creation': 'Create',
                'shortcuts.general': 'General',
            };
            if (values[key]) return values[key];
            return typeof fallbackOrOptions === 'string' ? fallbackOrOptions : key;
        },
    }),
}));

vi.mock('framer-motion', () => ({
    motion: new Proxy({}, {
        get: (_target, property) => {
            const element = property as string;
            return ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => {
                const {
                    initial, animate, exit, transition, whileTap, whileHover, layoutId,
                    style, ...domProps
                } = props;
                void initial; void animate; void exit; void transition; void whileTap;
                void whileHover; void layoutId; void style;
                return React.createElement(element, domProps, children);
            };
        },
    }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Keep the rendered Layout focused on the shell contract; these children have
// their own real-render tests below or make network calls unrelated to this
// matrix.
vi.mock('../components/FacilitySwitcher', () => ({
    default: () => <div data-testid="facility-switcher" />,
}));
vi.mock('../components/NotificationBell', () => ({ default: () => null }));
vi.mock('../components/OfflineBanner', () => ({ default: () => null }));
vi.mock('../components/UpdatePrompt', () => ({ default: () => null }));
vi.mock('../components/InstallPrompt', () => ({ default: () => null }));
vi.mock('../components/ThemeToggle', () => ({ default: () => null }));
vi.mock('../components/Breadcrumbs', () => ({ default: () => null }));
vi.mock('../components/TrialBanner', () => ({ default: () => null }));
vi.mock('../components/FeedbackWidget', () => ({ default: () => null }));
vi.mock('../components/chat/ChatLauncher', () => ({ default: () => null }));
vi.mock('../components/AssistantDock', () => ({ default: () => null }));
vi.mock('../components/onboarding/OnboardingTour', () => ({ default: () => null }));
vi.mock('../components/onboarding/HelpButton', () => ({ default: () => null }));
vi.mock('../components/QRScanButton', () => ({ default: () => null }));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));

import BottomNav from '../components/BottomNav';
import CommandPalette from '../components/CommandPalette';
import Layout from '../components/Layout';
import RequireCapability from '../components/RequireCapability';
import ShortcutHelpModal from '../components/ShortcutHelpModal';

const roles: UserRole[] = [
    'SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER',
];
/** Every persisted Sector enum value must exercise the real shell surfaces. */
const paritySectors: Sector[] = [
    'DEFAULT',
    'MARITIME',
    'AVIATION',
    'MANUFACTURING',
    'FACILITY_MANAGEMENT',
    'TRANSPORTATION',
    'ENERGY',
    'TELECOMMUNICATIONS',
    'AGRICULTURE',
    'CONSTRUCTION',
    'WATER_WASTEWATER',
];

function emptyCapabilities(): CapabilityMap {
    return Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, false])) as CapabilityMap;
}

/** Server fixture: this test intentionally feeds the same snapshot to every shell. */
function capabilitiesFor(role: UserRole, sector: Sector = 'DEFAULT'): CapabilityMap {
    return backendFacilityCapabilities(role, sector, true);
}

function makeUser(role: UserRole): User {
    return {
        id: `user-${role.toLowerCase()}`,
        email: `${role.toLowerCase()}@test.invalid`,
        name: role,
        role,
        companyId: 'company-1',
        companyName: 'Neryth',
        capabilities: backendActorCapabilities(role),
        authzEpoch: 'epoch-1',
    };
}

function setSurfaceState(
    role: UserRole,
    state: Partial<typeof capabilityState.current> = {},
    sector: Sector = 'DEFAULT',
) {
    capabilityState.current = {
        ...capabilityState.current,
        capabilities: capabilitiesFor(role, sector),
        facilityId: 'facility-1',
        authzEpoch: 'epoch-1',
        hasAuthoritativeSnapshot: true,
        isLoading: false,
        isFetching: false,
        isError: false,
        error: null,
        ...state,
    };
    useAuthStore.setState({ user: makeUser(role), token: 'token', refreshToken: null, isAuthenticated: true });
    useFacilityStore.setState({
        currentFacilityId: 'facility-1',
        currentFacility: { id: 'facility-1', name: 'Plant', sector, slaEnabled: true },
    });
}

function renderWithProviders(children: React.ReactNode) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                {children}
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    setSurfaceState('REQUESTER', { capabilities: emptyCapabilities() });
    searchGlobal.mockResolvedValue({ data: { workOrders: [], facilities: [], parts: [], personnel: [] } });
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn().mockImplementation(() => ({
            matches: true, media: '(min-width: 768px)', onchange: null,
            addEventListener: vi.fn(), removeEventListener: vi.fn(),
            addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
        })),
    });
});

describe('rendered capability parity across the desktop shell and direct URLs', () => {
    it.each(roles.flatMap((role) => paritySectors.map((sector) => ({ role, sector }))))(
        'renders desktop sidebar decisions from the same snapshot for $role/$sector',
        ({ role, sector }) => {
        setSurfaceState(role, {}, sector);
        renderWithProviders(<Layout />);

        expect(screen.getByTestId('facility-switcher')).toBeInTheDocument();
        const settingsLink = screen.queryByRole('link', { name: 'Settings' });
        const accessManagementLink = screen.queryByRole('link', { name: 'Access Management' });
        const reportsLink = screen.queryByRole('link', { name: 'Reports' });
        const purchaseOrdersLink = screen.queryByRole('link', { name: 'Purchase Orders' });
        const slaLink = screen.queryByRole('link', { name: 'SLA' });
        const checklistsLink = screen.queryByRole('link', { name: 'Checklists' });
        if (['ADMIN', 'SUPER_ADMIN'].includes(role)) expect(settingsLink).not.toBeNull();
        else expect(settingsLink).toBeNull();
        if (role === 'ADMIN') expect(accessManagementLink).not.toBeNull();
        else expect(accessManagementLink).toBeNull();
        if (['ADMIN', 'SUPER_ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER'].includes(role)) {
            expect(reportsLink).not.toBeNull();
            expect(purchaseOrdersLink).not.toBeNull();
            expect(slaLink).not.toBeNull();
        } else {
            expect(reportsLink).toBeNull();
            expect(purchaseOrdersLink).toBeNull();
            expect(slaLink).toBeNull();
        }
        if (['ADMIN', 'SUPER_ADMIN'].includes(role)) expect(checklistsLink).not.toBeNull();
        else expect(checklistsLink).toBeNull();
        const fleetLink = screen.queryByRole('link', { name: 'Fleet' });
        if (FLEET_SECTORS.includes(sector)) expect(fleetLink).not.toBeNull();
        else expect(fleetLink).toBeNull();
    });

    it.each(roles.flatMap((role) => paritySectors.flatMap((sector) => (
        (['loading', 'error', 'stale'] as const).map((state) => ({ role, sector, state }))
    ))))(
        '$role/$sector does not render stale facility-bound desktop links during $state switch',
        ({ role, sector, state }) => {
        setSurfaceState(role, {
            capabilities: emptyCapabilities(),
            facilityId: 'facility-next',
            isLoading: state === 'loading',
            isError: state === 'error',
            authzEpoch: state === 'stale' ? 'epoch-old' : 'epoch-next',
            hasAuthoritativeSnapshot: false,
        }, sector);
        renderWithProviders(<Layout />);

        expect(screen.queryByRole('link', { name: 'Work Orders' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Maintenance' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Inventory' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Facilities' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
        },
    );

    it.each(roles.flatMap((role) => paritySectors.map((sector) => ({ role, sector }))))(
        '$role $sector renders the tenant-level Facilities link in the desktop sidebar',
        ({ role, sector }) => {
            setSurfaceState(role, {}, sector);
            renderWithProviders(<Layout />);
            expect(within(screen.getByRole('complementary')).queryByRole('link', { name: 'Facilities' })).toBeInTheDocument();
        },
    );
});

describe('rendered mobile, palette and shortcut surfaces', () => {
    it('renders facility-scoped global records and closes after keyboard selection', async () => {
        setSurfaceState('ADMIN');
        searchGlobal.mockResolvedValue({ data: {
            workOrders: [{ id: 'wo-1', title: 'Engine inspection', status: 'OPEN', facility: 'Dock', facilityId: 'facility-1' }],
            facilities: [{ id: 'facility-1', name: 'Engine Dock', sector: 'MARITIME' }],
            parts: [{ id: 'part-1', name: 'Engine filter', system: 'Main', facility: 'Dock', facilityId: 'facility-1' }],
            personnel: [{ id: 'person-1', name: 'Engineer', email: 'engineer@test.invalid' }],
        } });

        renderWithProviders(<CommandPalette capabilities={capabilityState.current.capabilities} />);
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        const input = screen.getByRole('textbox');
        fireEvent.change(input, { target: { value: 'engine' } });

        expect(await screen.findByRole('button', { name: /Engine inspection/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Engine filter/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Engineer/ })).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        fireEvent.keyDown(window, { key: 'Enter' });
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it.each(roles.flatMap((role) => paritySectors.map((sector) => ({ role, sector }))))(
        'renders mobile navigation from the role/sector snapshot for $role/$sector',
        ({ role, sector }) => {
        setSurfaceState(role, {}, sector);
        renderWithProviders(<BottomNav capabilities={capabilityState.current.capabilities} />);
        const navigation = screen.getByRole('navigation', { name: 'Mobile navigation' });
        expect(within(navigation).queryByRole('link', { name: 'Work Orders' })).toBeInTheDocument();
        expect(within(navigation).queryByRole('link', { name: 'Maintenance' })).toBeInTheDocument();
        expect(within(navigation).queryByRole('link', { name: 'Facilities' })).toBeInTheDocument();
    });

    it.each(roles.flatMap((role) => paritySectors.flatMap((sector) => (
        (['loading', 'error', 'stale'] as const).map((state) => ({ role, sector, state }))
    ))))(
        '$role/$sector fails closed in rendered mobile navigation during $state facility switch',
        ({ role, sector, state }) => {
        setSurfaceState(role, {
            capabilities: emptyCapabilities(),
            facilityId: 'facility-next',
            isLoading: state === 'loading',
            isError: state === 'error',
            authzEpoch: state === 'stale' ? 'epoch-old' : 'epoch-next',
            hasAuthoritativeSnapshot: false,
        }, sector);
        renderWithProviders(<BottomNav capabilities={capabilityState.current.capabilities} />);
        const navigation = screen.getByRole('navigation', { name: 'Mobile navigation' });
        expect(within(navigation).queryByRole('link', { name: 'Work Orders' })).not.toBeInTheDocument();
        expect(within(navigation).queryByRole('link', { name: 'Maintenance' })).not.toBeInTheDocument();
        expect(within(navigation).queryByRole('link', { name: 'Facilities' })).not.toBeInTheDocument();
        expect(within(navigation).getByRole('button', { name: 'More' })).toBeInTheDocument();
        },
    );

    it.each(roles.flatMap((role) => paritySectors.map((sector) => ({ role, sector }))))(
        '$role $sector renders the tenant-level Facilities link in mobile navigation',
        ({ role, sector }) => {
            setSurfaceState(role, {}, sector);
            renderWithProviders(<BottomNav capabilities={capabilityState.current.capabilities} />);
            const navigation = screen.getByRole('navigation', { name: 'Mobile navigation' });
            expect(within(navigation).queryByRole('link', { name: 'Facilities' })).toBeInTheDocument();
        },
    );

    it.each(roles.flatMap((role) => paritySectors.map((sector) => ({ role, sector }))))(
        'renders capability-filtered command palette and shortcut help for $role/$sector',
        ({ role, sector }) => {
        setSurfaceState(role, {}, sector);
        renderWithProviders(
            <>
                <CommandPalette capabilities={capabilityState.current.capabilities} />
                <ShortcutHelpModal />
            </>,
        );

        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        expect(screen.getByRole('textbox')).toBeInTheDocument();
        const settingsCommand = screen.queryByRole('button', { name: /^Settings/ });
        const accessManagementCommand = screen.queryByRole('button', { name: /^Access Management/ });
        if (['ADMIN', 'SUPER_ADMIN'].includes(role)) expect(settingsCommand).not.toBeNull();
        else expect(settingsCommand).toBeNull();
        if (role === 'ADMIN') expect(accessManagementCommand).not.toBeNull();
        else expect(accessManagementCommand).toBeNull();
        const reportsCommand = screen.queryByRole('button', { name: /^Reports/ });
        const procurementCommand = screen.queryByRole('button', { name: /^Purchase Orders/ });
        const slaCommand = screen.queryByRole('button', { name: /^SLA/ });
        const checklistsCommand = screen.queryByRole('button', { name: /^Checklists/ });
        if (['ADMIN', 'SUPER_ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER'].includes(role)) {
            expect(reportsCommand).not.toBeNull();
            expect(procurementCommand).not.toBeNull();
            expect(slaCommand).not.toBeNull();
        } else {
            expect(reportsCommand).toBeNull();
            expect(procurementCommand).toBeNull();
            expect(slaCommand).toBeNull();
        }
        if (['ADMIN', 'SUPER_ADMIN'].includes(role)) expect(checklistsCommand).not.toBeNull();
        else expect(checklistsCommand).toBeNull();

        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.keyDown(window, { key: '?' });
        const dialog = screen.getByRole('dialog', { name: 'Keyboard Shortcuts' });
        expect(dialog).toBeInTheDocument();
        if (['ADMIN', 'SUPER_ADMIN'].includes(role)) {
            expect(within(dialog).queryByText('Settings')).not.toBeNull();
        } else {
            expect(within(dialog).queryByText('Settings')).toBeNull();
        }
    });

    it.each(roles.flatMap((role) => paritySectors.flatMap((sector) => (
        (['loading', 'error', 'stale'] as const).map((state) => ({ role, sector, state }))
    ))))(
        '$role/$sector hides palette and shortcut entries during $state facility switch',
        ({ role, sector, state }) => {
        setSurfaceState(role, {
            capabilities: emptyCapabilities(),
            facilityId: 'facility-next',
            isLoading: state === 'loading',
            isError: state === 'error',
            authzEpoch: state === 'stale' ? 'epoch-old' : 'epoch-next',
            hasAuthoritativeSnapshot: false,
        }, sector);
        renderWithProviders(
            <>
                <CommandPalette capabilities={capabilityState.current.capabilities} />
                <ShortcutHelpModal />
            </>,
        );
        fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
        expect(screen.queryByRole('button', { name: /^Work Orders/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Facilities/ })).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.keyDown(window, { key: '?' });
        expect(screen.getByRole('dialog', { name: 'Keyboard Shortcuts' })).not.toHaveTextContent('Work Orders');
        },
    );

    it.each(roles.flatMap((role) => paritySectors.map((sector) => ({ role, sector }))))(
        '$role $sector renders the tenant-level Facilities command in the palette',
        ({ role, sector }) => {
            setSurfaceState(role, {}, sector);
            renderWithProviders(<CommandPalette capabilities={capabilityState.current.capabilities} />);
            fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
            expect(screen.queryByRole('button', { name: /^Facilities/ })).toBeInTheDocument();
        },
    );
});

describe('rendered direct route guard parity', () => {
    it.each(['MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'] as const)('%s direct work-order route agrees with the rendered shell', (role) => {
        setSurfaceState(role);
        renderWithProviders(
            <RequireCapability capability={CAPABILITY_KEYS.WORK_ORDERS_READ} facilityContext="required">
                <span data-testid="authorized-route">authorized</span>
            </RequireCapability>,
        );
        expect(screen.queryByTestId('authorized-route')).not.toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each(roles)('%s denies a direct route while the facility authorization snapshot is incomplete', (role) => {
        setSurfaceState(role, {
            capabilities: emptyCapabilities(),
            facilityId: 'facility-next',
            isLoading: false,
            isError: true,
            hasAuthoritativeSnapshot: false,
        });
        renderWithProviders(
            <RequireCapability capability={CAPABILITY_KEYS.WORK_ORDERS_READ} facilityContext="required">
                <span data-testid="authorized-route">authorized</span>
            </RequireCapability>,
        );
        expect(screen.queryByTestId('authorized-route')).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    it.each([
        [CAPABILITY_KEYS.MATERIAL_REQUESTS_CREATE, ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN']],
        [CAPABILITY_KEYS.PROCUREMENT_CREATE, ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN']],
        [CAPABILITY_KEYS.PROCUREMENT_APPROVE, ['SUPER_ADMIN', 'ADMIN', 'MANAGER']],
        [CAPABILITY_KEYS.SLA_CONFIGURE, ['ADMIN']],
        [CAPABILITY_KEYS.CHECKLISTS_READ, ['SUPER_ADMIN', 'ADMIN']],
    ] as const)('renders the backend role decision for %s through the direct guard', (capability, allowedRoles) => {
        const allowed = allowedRoles as readonly UserRole[];
        for (const role of roles) {
            setSurfaceState(role);
            const { unmount } = renderWithProviders(
                <RequireCapability capability={capability} facilityContext="required">
                    <span data-testid="authorized-capability">authorized</span>
                </RequireCapability>,
            );
            if (allowed.includes(role)) expect(screen.queryByTestId('authorized-capability')).not.toBeNull();
            else expect(screen.queryByTestId('authorized-capability')).toBeNull();
            unmount();
        }
    });
});
