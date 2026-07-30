/**
 * Layout.test.tsx — Tier 3 layout component suite
 *
 * The Layout component imports many subsystems. We stub them all
 * and focus on the role-based visibility contract:
 *  (1) FacilitySwitcher renders in the sidebar
 *  (2) Admin role shows the admin navigation link
 *  (3) Non-admin roles do NOT see the admin link
 *  (4) User display name appears in the sidebar
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuthStore, type User } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { authAPI } from '../services/api';
import {
    clearInventoryCommandRegistry,
    findInventoryCommand,
    getInventoryCommand,
} from '../services/inventoryCommandRegistry';
import Layout from './Layout';
import SessionBoundLayout from './SessionBoundLayout';
import { parseQuantityDecimalString } from '../lib/decimalString';
import { CAPABILITY_KEYS, type CapabilityMap } from '../config/capabilityRegistry';

// ─── Stub every complex dependency ───────────────────────────────────────────

const network = vi.hoisted(() => ({
    initialize: vi.fn(),
    cleanup: vi.fn(),
    isOnline: true,
    onlineGeneration: 0,
}));
const facilitySwitcher = vi.hoisted(() => ({ mounts: 0 }));
const router = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock('react-router', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-router')>();
    return {
        ...actual,
        Outlet: () => <div data-testid="outlet" />,
        NavLink: ({ to, children, className }: any) => {
            const cls = typeof className === 'function' ? className({ isActive: false }) : className;
            return <a href={to} className={cls} data-testid={`navlink-${to.replace('/', '')}`}>{
                typeof children === 'function' ? children({ isActive: false }) : children
            }</a>;
        },
        useNavigate: () => router.navigate,
    };
});

vi.mock('framer-motion', () => ({
    motion: new Proxy({}, {
        get: (_t, prop) => {
            const el = prop as string;
            return ({ children, ...rest }: any) => {
                const { initial, animate, exit, transition, whileTap, layoutId, style, ...domProps } = rest;
                void initial; void animate; void exit; void transition; void whileTap; void layoutId; void style;
                return React.createElement(el, domProps, children);
            };
        },
    }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../store/adminStore', () => ({
    useAdminStore: () => ({
        impersonation: { isImpersonating: false, originalUser: null, targetUser: null },
        stopImpersonation: vi.fn(),
    }),
}));

vi.mock('../store/networkStore', () => ({
    useNetworkStore: Object.assign(
        <T,>(selector: (state: typeof network) => T): T => selector(network),
        { getState: () => network },
    ),
}));

vi.mock('../hooks/useBranding', () => ({
    useBranding: () => ({ branding: { appTitle: 'Neryth', logoUrl: null } }),
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        facility: 'Facility', facilities: 'Facilities', system: 'System', systems: 'Systems',
        dashboard: 'Dashboard', workOrders: 'Work Orders', maintenance: 'Maintenance',
        inventory: 'Inventory', fleet: 'Fleet', personnel: 'Personnel',
        systemAdmin: 'System Admin', settings: 'Settings', manuals: 'Manuals',
        certificates: 'Certificates', suppliers: 'Suppliers',
        management: 'Management', mainMenu: 'Main Menu',
        myAccount: 'My Account', logOut: 'Log Out',
        collapseMenu: 'Collapse Menu', expandMenu: 'Expand Menu',
        maintenanceSystem: 'Maintenance System',
    }),
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (k: string) => k }),
}));

vi.mock('../services/api', () => ({
    authAPI: { me: vi.fn().mockResolvedValue({ data: { company: null } }), logout: vi.fn() },
}));

vi.mock('../services/queryKeys', () => ({
    queryKeys: { auth: { me: () => ['auth-me'] as const } },
}));

vi.mock('./NotificationBell', () => ({
    default: () => <div data-testid="notification-bell" />,
}));

vi.mock('./ThemeToggle', () => ({
    default: () => <div data-testid="theme-toggle" />,
}));

vi.mock('./Breadcrumbs', () => ({
    default: () => <div data-testid="breadcrumbs" />,
}));

vi.mock('./TrialBanner', () => ({
    default: () => null,
}));

vi.mock('./BottomNav', () => ({
    default: () => <div data-testid="bottom-nav" />,
}));

vi.mock('./OfflineBanner', () => ({
    default: () => null,
}));

vi.mock('./UpdatePrompt', () => ({
    default: () => null,
}));

vi.mock('./InstallPrompt', () => ({
    default: () => null,
}));

vi.mock('./CommandPalette', () => ({
    default: () => null,
}));

vi.mock('./FacilitySwitcher', async () => {
    const ReactModule = await import('react');
    return {
        default: () => {
            const [open, setOpen] = ReactModule.useState(false);
            ReactModule.useEffect(() => {
                facilitySwitcher.mounts += 1;
            }, []);
            return (
                <button
                    type="button"
                    data-testid="facility-switcher"
                    aria-haspopup="listbox"
                    aria-expanded={open}
                    onClick={() => setOpen((current) => !current)}
                >
                    FacilitySwitcher
                </button>
            );
        },
    };
});

vi.mock('./chat/ChatLauncher', () => ({
    default: () => null,
}));

vi.mock('./onboarding/OnboardingTour', () => ({
    default: () => null,
}));

vi.mock('./onboarding/HelpButton', () => ({
    default: () => null,
}));

vi.mock('./QRScanButton', () => ({
    default: () => null,
}));

vi.mock('./FeedbackWidget', () => ({
    default: () => null,
}));

vi.mock('./NerythLogo', () => ({
    default: ({ collapsed }: { collapsed?: boolean }) => (
        <div data-testid="neryth-logo" data-collapsed={collapsed} />
    ),
}));

vi.mock('../utils/pwa', () => ({
    requestPersistentStorage: vi.fn(),
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function completeCapabilities(overrides: CapabilityMap = {}): CapabilityMap {
    return {
        ...Object.fromEntries(Object.values(CAPABILITY_KEYS).map((key) => [key, false])),
        ...overrides,
    } as CapabilityMap;
}

const makeUser = (role: string): User => ({
    id: 'u-1',
    email: 'test@neryth.com',
    name: 'Test User',
    role: role as any,
    companyId: 'c-1',
    companyName: 'Neryth Co',
    authzEpoch: 'epoch-1',
    facilityAssignments: [],
    partAssignments: [],
    // The shell now consumes server-authoritative capabilities. Keep this
    // isolated fixture explicit instead of relying on role mirrors.
    capabilities: completeCapabilities(role === 'VIEWER'
        ? { 'reports.read': true, 'procurement.read': true }
        : role === 'ADMIN' || role === 'SUPER_ADMIN'
            ? {
                'settings.manage': true,
                'reports.read': true,
                'procurement.read': true,
                'facilities.read': true,
                'suppliers.read': true,
                'manuals.read': true,
                'personnel.operational.manage': true,
            }
            : {}),
});

function renderLayout(role: string, user = makeUser(role)) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useAuthStore.setState({
        token: 'tok',
        user,
        isAuthenticated: true,
        refreshToken: null,
        isAuthorizationReady: true,
    });
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });

    return render(
        <MemoryRouter>
            <QueryClientProvider client={qc}>
                <Layout />
            </QueryClientProvider>
        </MemoryRouter>
    );
}

function renderSessionBoundLayout(role: string, user = makeUser(role)) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useAuthStore.getState().login('tok', 'refresh', user);
    useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });

    const view = render(
        <MemoryRouter>
            <QueryClientProvider client={qc}>
                <SessionBoundLayout />
            </QueryClientProvider>
        </MemoryRouter>
    );
    return { ...view, queryClient: qc };
}

function mockViewport(isDesktop: boolean) {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: vi.fn().mockImplementation((query: string) => ({
            matches: isDesktop,
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })),
    });
}

// ─── Reset ────────────────────────────────────────────────────────────────────

beforeEach(() => {
    facilitySwitcher.mounts = 0;
    network.initialize.mockReset();
    network.cleanup.mockReset();
    network.initialize.mockReturnValue(network.cleanup);
    network.isOnline = true;
    network.onlineGeneration = 0;
    mockViewport(true);
    vi.mocked(authAPI.me).mockImplementation(async () => {
        const user = useAuthStore.getState().user;
        return {
            data: user
                ? {
                    ...user,
                    company: { name: user.companyName, terminology: null },
                }
                : { company: null },
        } as never;
    });
    vi.mocked(authAPI.me).mockClear();
    vi.mocked(authAPI.logout).mockReset();
    vi.mocked(authAPI.logout).mockResolvedValue(undefined);
    router.navigate.mockReset();
    clearInventoryCommandRegistry();
    useAuthStore.setState({
        token: null,
        user: null,
        isAuthenticated: false,
        refreshToken: null,
        sessionEpoch: 0,
        isAuthorizationReady: false,
    });
});

describe('Layout — network subscription lifecycle', () => {
    it('does not create a second network owner below the root App', () => {
        renderLayout('ADMIN');
        expect(network.initialize).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Mobile off-canvas navigation accessibility
// ─────────────────────────────────────────────────────────────────────────────

describe('Layout — mobile sidebar focus management', () => {
    it('keeps the closed drawer out of the accessibility tree and tab order', () => {
        mockViewport(false);
        renderLayout('ADMIN');

        const drawer = document.querySelector('#primary-navigation-drawer') as HTMLElement;
        expect(drawer.getAttribute('aria-hidden')).toBe('true');
        expect(drawer.hasAttribute('inert')).toBe(true);

        const trigger = screen.getByRole('button', { name: 'nav.operations' });
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect(trigger.getAttribute('aria-controls')).toBe(drawer.id);
    });

    it('exposes the drawer and moves focus to its close control when opened', async () => {
        mockViewport(false);
        renderLayout('ADMIN');

        fireEvent.click(screen.getByRole('button', { name: 'nav.operations' }));

        const drawer = document.querySelector('#primary-navigation-drawer') as HTMLElement;
        const closeButton = screen.getByRole('button', { name: 'common.close' });
        await waitFor(() => expect(document.activeElement).toBe(closeButton));
        expect(closeButton).toHaveClass('min-h-11', 'min-w-11');
        expect(drawer.hasAttribute('inert')).toBe(false);
        expect(drawer.getAttribute('aria-hidden')).toBe('false');
        expect(screen.getByRole('button', { name: 'nav.operations' }).getAttribute('aria-expanded')).toBe('true');
    });

    it('closes on Escape and restores focus to the menu trigger', async () => {
        mockViewport(false);
        renderLayout('ADMIN');

        const trigger = screen.getByRole('button', { name: 'nav.operations' });
        fireEvent.click(trigger);
        fireEvent.keyDown(document, { key: 'Escape' });

        await waitFor(() => expect(document.activeElement).toBe(trigger));
        const drawer = document.querySelector('#primary-navigation-drawer') as HTMLElement;
        expect(drawer.hasAttribute('inert')).toBe(true);
        expect(drawer.getAttribute('aria-hidden')).toBe('true');
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('restores focus when the explicit close control is used', async () => {
        mockViewport(false);
        renderLayout('ADMIN');

        const trigger = screen.getByRole('button', { name: 'nav.operations' });
        fireEvent.click(trigger);
        fireEvent.click(screen.getByRole('button', { name: 'common.close' }));

        await waitFor(() => expect(document.activeElement).toBe(trigger));
    });

    it('does not hide or inert the persistent desktop sidebar', () => {
        renderLayout('ADMIN');

        const drawer = document.querySelector('#primary-navigation-drawer') as HTMLElement;
        expect(drawer.hasAttribute('aria-hidden')).toBe(false);
        expect(drawer.hasAttribute('inert')).toBe(false);
    });
});

// ───���─────────────────────────────────────────────────────────────────────���───
// Facility switcher renders
// ─────────────────────────────────────────────────────────────────────────────

describe('Layout — FacilitySwitcher', () => {
    it('renders FacilitySwitcher in the sidebar', () => {
        renderLayout('ADMIN');
        expect(screen.getByTestId('facility-switcher')).toBeDefined();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// User display name — sidebar renders user's name at least once
// ─────────────────────────────────────────────────────────────────────────────

describe('Layout — user name display', () => {
    it('shows user name somewhere in the rendered layout', () => {
        renderLayout('TECHNICIAN');
        // user?.name appears in multiple places: sidebar avatar row (line 422)
        // and the top-bar profile (line 511). queryAllByText finds any occurrence.
        const els = screen.queryAllByText('Test User');
        expect(els.length).toBeGreaterThan(0);
    });
});

describe('Layout — same-principal auth hydration', () => {
    it('shares one authoritative /auth/me request across persisted bootstrap and global capabilities', async () => {
        const user = makeUser('ADMIN');
        vi.mocked(authAPI.me).mockResolvedValue({
            data: {
                ...user,
                company: { name: user.companyName, terminology: null },
            },
        } as never);
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: {
                id: user.id,
                email: '',
                name: user.name,
                role: user.role,
                companyId: user.companyId,
                companyName: '',
            },
            isAuthenticated: true,
            sessionEpoch: 0,
            isAuthorizationReady: false,
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={queryClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        await screen.findByTestId('facility-switcher');
        await act(async () => {
            await Promise.resolve();
        });

        expect(authAPI.me).toHaveBeenCalledTimes(1);
    });

    it('keeps unresolved inventory recovery when bootstrap /auth/me adds authorization scope', async () => {
        const user = makeUser('ADMIN');
        const principal = `${user.companyId}:${user.id}`;
        const command = getInventoryCommand(
            principal,
            'adjustment',
            'part-1',
            { type: 'REMOVE', quantity: parseQuantityDecimalString('2'), reason: 'Issued to WO-7', expectedVersion: 3 },
        );
        vi.mocked(authAPI.me).mockResolvedValue({
            data: {
                ...user,
                company: { name: user.companyName, terminology: null },
                facilityAssignments: [{ facilityId: 'facility-a' }],
                partAssignments: [{ partId: 'part-a' }],
            },
        } as never);

        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: {
                id: user.id,
                email: '',
                name: user.name,
                role: user.role,
                companyId: user.companyId,
                companyName: '',
            },
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={queryClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        await waitFor(() => expect(useAuthStore.getState().user?.facilityAssignments)
            .toEqual([{ facilityId: 'facility-a' }]));
        expect(findInventoryCommand(principal, 'adjustment', 'part-1')).toEqual(command);
        expect(useAuthStore.getState().sessionEpoch).toBe(1);
        expect(facilitySwitcher.mounts).toBe(1);
    });

    it('keeps the facility selector open after delayed equivalent /auth/me and remounts on a real authz change', async () => {
        let resolveMe!: (value: unknown) => void;
        const delayedMe = new Promise((resolve) => {
            resolveMe = resolve;
        });
        const user = makeUser('ADMIN');
        vi.mocked(authAPI.me).mockReturnValue(delayedMe as never);

        const { queryClient } = renderSessionBoundLayout('ADMIN', user);
        const trigger = screen.getByTestId('facility-switcher');
        fireEvent.click(trigger);
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(facilitySwitcher.mounts).toBe(1);
        const startingEpoch = useAuthStore.getState().sessionEpoch;

        await act(async () => {
            resolveMe({
                data: {
                    ...user,
                    company: { name: user.companyName, terminology: null },
                },
            });
        });

        await waitFor(() => expect(useAuthStore.getState().user?.authzEpoch).toBe(user.authzEpoch));
        expect(useAuthStore.getState().sessionEpoch).toBe(startingEpoch);
        expect(screen.getByTestId('facility-switcher')).toHaveAttribute('aria-expanded', 'true');
        expect(facilitySwitcher.mounts).toBe(1);

        act(() => {
            queryClient.setQueryData([
                'auth-principal',
                user.id,
                user.companyId,
                network.onlineGeneration,
            ], {
                principal: {
                    ...user,
                    authzEpoch: 'epoch-2',
                    company: { name: user.companyName, terminology: null },
                },
                expectedEpoch: useAuthStore.getState().sessionEpoch,
            });
        });

        await waitFor(() => expect(useAuthStore.getState().sessionEpoch).toBe(startingEpoch + 1));
        expect(screen.getByTestId('facility-switcher')).toHaveAttribute('aria-expanded', 'false');
        expect(facilitySwitcher.mounts).toBe(2);
    });

    it('gates 50 sanitized persisted restores until delayed /auth/me succeeds, then mounts once', async () => {
        const fullUser = makeUser('ADMIN');
        for (let iteration = 0; iteration < 50; iteration += 1) {
            facilitySwitcher.mounts = 0;
            let resolveMe!: (value: unknown) => void;
            vi.mocked(authAPI.me).mockReturnValue(new Promise((resolve) => {
                resolveMe = resolve;
            }) as never);
            useAuthStore.setState({
                token: null,
                refreshToken: null,
                user: {
                    id: fullUser.id,
                    email: '',
                    name: fullUser.name,
                    role: fullUser.role,
                    companyId: fullUser.companyId,
                    companyName: '',
                },
                isAuthenticated: true,
                sessionEpoch: iteration,
                isAuthorizationReady: false,
            });
            const queryClient = new QueryClient({
                defaultOptions: { queries: { retry: false } },
            });
            const view = render(
                <MemoryRouter>
                    <QueryClientProvider client={queryClient}>
                        <SessionBoundLayout />
                    </QueryClientProvider>
                </MemoryRouter>,
            );

            expect(screen.queryByTestId('facility-switcher')).toBeNull();
            expect(facilitySwitcher.mounts).toBe(0);

            await act(async () => {
                resolveMe({
                    data: {
                        ...fullUser,
                        company: { name: fullUser.companyName, terminology: null },
                    },
                });
            });

            await waitFor(() => expect(screen.getByTestId('facility-switcher')).toBeDefined());
            expect(facilitySwitcher.mounts).toBe(1);
            view.unmount();
            queryClient.clear();
        }
    });

    it('shows a noninteractive retry and reauthentication path when bootstrap /auth/me fails', async () => {
        const user = makeUser('ADMIN');
        vi.mocked(authAPI.me)
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce({
                data: {
                    ...user,
                    company: { name: user.companyName, terminology: null },
                },
            } as never);
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: {
                id: user.id,
                email: '',
                name: user.name,
                role: user.role,
                companyId: user.companyId,
                companyName: '',
            },
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={queryClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        expect(await screen.findByRole('alert')).toHaveTextContent('common.connectionError');
        expect(screen.queryByTestId('facility-switcher')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

        await waitFor(() => expect(screen.getByTestId('facility-switcher')).toBeDefined());
        expect(facilitySwitcher.mounts).toBe(1);
    });

    it('revokes the server session exactly once before clearing a failed bootstrap locally', async () => {
        const user = makeUser('ADMIN');
        let resolveLogout!: () => void;
        vi.mocked(authAPI.me).mockRejectedValue(new Error('bootstrap failed'));
        vi.mocked(authAPI.logout).mockReturnValue(new Promise<void>((resolve) => {
            resolveLogout = resolve;
        }));
        useAuthStore.setState({
            token: 'access-token',
            refreshToken: 'refresh-token',
            user: {
                id: user.id,
                email: '',
                name: user.name,
                role: user.role,
                companyId: user.companyId,
                companyName: '',
            },
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={queryClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        await screen.findByRole('alert');
        const button = screen.getByRole('button', { name: 'auth.logout' });
        fireEvent.click(button);
        fireEvent.click(button);

        expect(authAPI.logout).toHaveBeenCalledTimes(1);
        expect(useAuthStore.getState().isAuthenticated).toBe(true);
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('aria-busy', 'true');

        resolveLogout();

        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
        expect(router.navigate).toHaveBeenCalledWith('/login', { replace: true });
        expect(localStorage.getItem('auth-storage')).toBeNull();
    });

    it('clears locally after a failed logout request and does not leave sign-out single-flight stuck', async () => {
        const user = makeUser('ADMIN');
        vi.mocked(authAPI.me).mockRejectedValue(new Error('bootstrap failed'));
        vi.mocked(authAPI.logout)
            .mockRejectedValueOnce(new Error('network failed'))
            .mockResolvedValueOnce(undefined);
        useAuthStore.setState({
            token: 'access-token',
            refreshToken: 'refresh-token',
            user,
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        const firstClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const first = render(
            <MemoryRouter>
                <QueryClientProvider client={firstClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: 'auth.logout' }));
        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
        expect(authAPI.logout).toHaveBeenCalledTimes(1);
        first.unmount();

        useAuthStore.setState({
            token: 'second-access',
            refreshToken: 'second-refresh',
            user,
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        const secondClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={secondClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: 'auth.logout' }));
        await waitFor(() => expect(authAPI.logout).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
    });

    it('fails closed on a fresh offline reload and clears locally without a network attempt', async () => {
        const user = makeUser('ADMIN');
        network.isOnline = false;
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: {
                id: user.id,
                email: '',
                name: user.name,
                role: user.role,
                companyId: user.companyId,
                companyName: '',
            },
            isAuthenticated: true,
            isAuthorizationReady: false,
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={queryClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        expect(screen.getByRole('alert')).toHaveTextContent('common.connectionError');
        expect(screen.queryByTestId('facility-switcher')).toBeNull();
        expect(authAPI.me).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'auth.logout' }));
        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
        expect(authAPI.logout).not.toHaveBeenCalled();
        expect(useAuthStore.getState()).toMatchObject({ isAuthorizationReady: false });
    });

    it('preserves the interactive shell offline inside an authorization-ready live runtime', () => {
        const user = makeUser('ADMIN');
        network.isOnline = false;
        useAuthStore.getState().login('tok', 'refresh', user);
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <MemoryRouter>
                <QueryClientProvider client={queryClient}>
                    <SessionBoundLayout />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        expect(screen.getByTestId('facility-switcher')).toBeDefined();
        expect(facilitySwitcher.mounts).toBe(1);
        expect(authAPI.me).not.toHaveBeenCalled();
        expect(useAuthStore.getState()).toMatchObject({ isAuthorizationReady: true });
    });
});

describe('Layout — secure sign-out', () => {
    it('keeps normal server-first semantics and coalesces duplicate clicks', async () => {
        let resolveLogout!: () => void;
        vi.mocked(authAPI.logout).mockReturnValue(new Promise<void>((resolve) => {
            resolveLogout = resolve;
        }));
        renderLayout('ADMIN');
        localStorage.setItem('auth-storage', 'persisted-session');

        const button = screen.getByRole('button', { name: 'nav.logOut' });
        fireEvent.click(button);
        fireEvent.click(button);

        expect(authAPI.logout).toHaveBeenCalledTimes(1);
        expect(useAuthStore.getState().isAuthenticated).toBe(true);
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('aria-busy', 'true');

        resolveLogout();

        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
        expect(localStorage.getItem('auth-storage')).toBeNull();
        expect(router.navigate).toHaveBeenCalledWith('/login', { replace: true });
    });

    it('fails closed locally when server logout exceeds the bounded timeout', async () => {
        vi.useFakeTimers();
        vi.mocked(authAPI.logout).mockReturnValue(new Promise<void>(() => undefined));
        renderLayout('ADMIN');

        try {
            fireEvent.click(screen.getByRole('button', { name: 'nav.logOut' }));
            expect(useAuthStore.getState().isAuthenticated).toBe(true);

            await act(async () => {
                await vi.advanceTimersByTimeAsync(5_000);
            });

            expect(useAuthStore.getState().isAuthenticated).toBe(false);
            expect(authAPI.logout).toHaveBeenCalledTimes(1);
            expect(router.navigate).toHaveBeenCalledWith('/login', { replace: true });
        } finally {
            vi.useRealTimers();
        }
    });

    it('treats a logout 401 as terminal and still clears the local boundary', async () => {
        vi.mocked(authAPI.logout).mockRejectedValue({
            response: { status: 401 },
        });
        renderLayout('ADMIN');

        fireEvent.click(screen.getByRole('button', { name: 'nav.logOut' }));

        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
        expect(authAPI.logout).toHaveBeenCalledTimes(1);
        expect(router.navigate).toHaveBeenCalledWith('/login', { replace: true });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Settings navigation link (admin-only sidebar item)
// The Layout renders /settings only for isAdmin() users.
// ─────────────────────────────────────────────────────────────────────────────

describe('Layout — settings nav link visibility (admin-only)', () => {
    it('shows settings navigation link for ADMIN role after /auth/me capability validation', async () => {
        renderLayout('ADMIN');
        await waitFor(() => expect(document.querySelector('[href="/settings"]')).not.toBeNull());
    });

    it('shows settings navigation link for SUPER_ADMIN after /auth/me capability validation', async () => {
        renderLayout('SUPER_ADMIN');
        await waitFor(() => expect(document.querySelector('[href="/settings"]')).not.toBeNull());
    });

    it('does NOT show settings link for TECHNICIAN', () => {
        renderLayout('TECHNICIAN');
        const settingsLink = document.querySelector('[href="/settings"]') as HTMLAnchorElement | null;
        expect(settingsLink).toBeNull();
    });

    it('does NOT show settings link for VIEWER', () => {
        renderLayout('VIEWER');
        const settingsLink = document.querySelector('[href="/settings"]') as HTMLAnchorElement | null;
        expect(settingsLink).toBeNull();
    });

    it('does NOT show settings link for REQUESTER', () => {
        renderLayout('REQUESTER');
        const settingsLink = document.querySelector('[href="/settings"]') as HTMLAnchorElement | null;
        expect(settingsLink).toBeNull();
    });

    it('MANAGER with no rank permission does NOT see settings', () => {
        // MANAGER role: not isAdmin() → no settings link (but could see personnel if rank says so)
        renderLayout('MANAGER');
        const settingsLink = document.querySelector('[href="/settings"]') as HTMLAnchorElement | null;
        expect(settingsLink).toBeNull();
    });
});

describe('Layout — route-aligned sidebar visibility', () => {
    it('does not offer denied modules to REQUESTER', () => {
        renderLayout('REQUESTER');

        expect(document.querySelector('[href="/reports"]')).toBeNull();
        expect(document.querySelector('[href="/purchase-orders"]')).toBeNull();
        expect(document.querySelector('[href="/slas"]')).toBeNull();
        expect(document.querySelector('[href="/checklists"]')).toBeNull();
    });

    it('keeps VIEWER read-only report and purchase-order links after validation', async () => {
        renderLayout('VIEWER');

        await waitFor(() => expect(document.querySelector('[href="/reports"]')).not.toBeNull());
        expect(document.querySelector('[href="/purchase-orders"]')).not.toBeNull();
        expect(document.querySelector('[href="/slas"]')).toBeNull();
        expect(document.querySelector('[href="/checklists"]')).toBeNull();
    });
});
