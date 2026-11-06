import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    MemoryRouter,
    Route,
    Routes,
    useLocation,
    useNavigate,
} from 'react-router-dom';

const { mockFacilityTypesAPI, mockRanksAPI, mockMaintenanceTypesAPI, mockAuthState } = vi.hoisted(() => ({
    mockFacilityTypesAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
    mockRanksAPI: { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    mockMaintenanceTypesAPI: { getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    mockAuthState: {
        user: {
            id: 'admin-1',
            name: 'Admin',
            email: 'admin@neryth.test',
            role: 'ADMIN',
            companyId: 'company-1',
            companyName: 'Neryth',
        },
        updateUser: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({
    facilityTypesAPI: mockFacilityTypesAPI,
    ranksAPI: mockRanksAPI,
    maintenanceTypesAPI: mockMaintenanceTypesAPI,
    authAPI: { updateTerminology: vi.fn() },
    feedbackAPI: { getAll: vi.fn(), update: vi.fn(), delete: vi.fn() },
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: () => mockAuthState,
    isAdmin: (user: typeof mockAuthState.user) => (
        user.role === 'ADMIN' || user.role === 'SUPER_ADMIN'
    ),
}));

vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({
        facility: 'Facility',
        facilities: 'Facilities',
        system: 'System',
        systems: 'Systems',
        part: 'Part',
        parts: 'Parts',
    }),
}));

vi.mock('../components/BrandingSettings', () => ({ default: () => <div>Branding panel</div> }));
vi.mock('../components/ApiIntegrationsSettings', () => ({ default: () => <div>API panel</div> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div>Language selector</div> }));
vi.mock('../components/DemoDataSettings', () => ({ default: () => <div>Demo data panel</div> }));

const translations: Record<string, string> = {
    'settings.title': 'Settings',
    'settings.subtitle': 'System configuration and definitions',
    'settings.configureHint': 'Configure settings',
    'settings.facilityTypes.title': 'Facility Types',
    'settings.ranks.title': 'Ranks',
    // The real locale value is an object of permission definitions; i18next stringifies it into an error message.
    'settings.ranks.permissions': "key 'settings.ranks.permissions' returned an object instead of string.",
    'settings.ranks.permissionsLabel': 'Permissions',
    'settings.maintenanceTypes.title': 'Maintenance Types',
    'settings.terminology': 'Terminology',
    'settings.language': 'Language',
    'settings.branding': 'Brand',
    'settings.apiKeys': 'API & Integrations',
    'settings.feedback': 'Feedback',
    'settings.demoData': 'Demo Data',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) => translations[key] ?? fallback ?? key,
    }),
}));

import SettingsPage from './Settings';

function LocationControls() {
    const location = useLocation();
    const navigate = useNavigate();
    return (
        <>
            <output data-testid="location">{location.pathname}{location.search}</output>
            <button type="button" onClick={() => navigate(-1)}>Back</button>
        </>
    );
}

function renderSettings(initialEntry = '/settings') {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    return render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter
                initialEntries={[initialEntry]}
            >
                <LocationControls />
                <Routes>
                    <Route path="/settings" element={<SettingsPage />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('Settings responsive section navigation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockFacilityTypesAPI.getAll.mockResolvedValue({ data: [] });
        mockRanksAPI.getAll.mockResolvedValue({ data: [] });
        mockMaintenanceTypesAPI.getAll.mockResolvedValue({ data: [] });
    });

    afterEach(() => vi.unstubAllEnvs());

    it('exposes branding navigation only when the build-time branding flag is enabled', () => {
        vi.stubEnv('VITE_ENABLE_BRANDING', 'true');
        renderSettings('/settings?tab=branding');

        expect(screen.getByRole('combobox', { name: 'Settings' })).toHaveValue('branding');
        expect(screen.getByText('Branding panel')).toBeInTheDocument();
    });

    it('offers every available section in a mobile select while retaining desktop tabs', () => {
        renderSettings();

        const mobilePicker = screen.getByRole('combobox', { name: 'Settings' });
        const options = Array.from((mobilePicker as HTMLSelectElement).options).map(option => option.text);
        expect(options).toEqual([
            'Facility Types',
            'Ranks',
            'Maintenance Types',
            'Terminology',
            'Language',
            'API & Integrations',
            'Feedback',
            'Demo Data',
        ]);
        expect(mobilePicker.closest('.md\\:hidden')).not.toBeNull();

        const desktopTabs = screen.getByRole('tablist');
        expect(desktopTabs).toHaveClass('hidden', 'md:flex');
        expect(screen.getAllByRole('tab')).toHaveLength(8);
    });

    it('keeps mobile selection, deep links, and browser back history in sync', async () => {
        renderSettings();
        const mobilePicker = screen.getByRole('combobox', { name: 'Settings' });

        fireEvent.change(mobilePicker, { target: { value: 'language' } });

        await waitFor(() => {
            expect(screen.getByTestId('location')).toHaveTextContent('/settings?tab=language');
            expect(mobilePicker).toHaveValue('language');
            expect(screen.getByText('Language selector')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole('button', { name: 'Back' }));

        await waitFor(() => {
            expect(screen.getByTestId('location')).toHaveTextContent(/^\/settings$/);
            expect(mobilePicker).toHaveValue('facilityTypes');
        });
    });

    it('activates a valid query deep link and cleans an unavailable section', async () => {
        const { unmount } = renderSettings('/settings?tab=terminology');
        expect(screen.getByRole('combobox', { name: 'Settings' })).toHaveValue('terminology');
        expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'settings-panel-terminology');

        unmount();
        renderSettings('/settings?tab=branding');

        await waitFor(() => {
            expect(screen.getByTestId('location')).toHaveTextContent(/^\/settings$/);
            expect(screen.getByRole('combobox', { name: 'Settings' })).toHaveValue('facilityTypes');
        });
    });

    it('renders logical-direction rank and maintenance table controls', async () => {
        renderSettings();
        const picker = screen.getByRole('combobox', { name: 'Settings' });

        fireEvent.change(picker, { target: { value: 'ranks' } });
        await waitFor(() => expect(picker).toHaveValue('ranks'));
        expect(screen.getByRole('button', { name: 'New Rank' }).querySelector('svg')).toHaveClass('me-1');
        const rankHeaders = await screen.findAllByRole('columnheader');
        expect(rankHeaders[0]).toHaveClass('text-start');
        expect(rankHeaders[rankHeaders.length - 1]).toHaveClass('text-end');

        fireEvent.change(picker, { target: { value: 'maintenanceTypes' } });
        await waitFor(() => expect(picker).toHaveValue('maintenanceTypes'));
        expect(screen.getByRole('button', { name: 'New Maintenance Type' }).querySelector('svg')).toHaveClass('me-1');
        const maintenanceHeaders = await screen.findAllByRole('columnheader');
        expect(maintenanceHeaders[0]).toHaveClass('text-start');
        expect(maintenanceHeaders[1]).toHaveClass('text-start');
        expect(maintenanceHeaders[maintenanceHeaders.length - 1]).toHaveClass('text-end');
    });

    it('labels the rank permissions grid with the string key, not the permissions object', async () => {
        renderSettings();
        fireEvent.change(screen.getByRole('combobox', { name: 'Settings' }), { target: { value: 'ranks' } });
        fireEvent.click(await screen.findByRole('button', { name: 'New Rank' }));

        expect(await screen.findByText('Permissions')).toBeInTheDocument();
        expect(screen.queryByText(/returned an object/)).not.toBeInTheDocument();
    });

    it('keeps settings.ranks.permissionsLabel a plain string in every locale', () => {
        const locales = import.meta.glob('../i18n/locales/*.json', { eager: true }) as Record<string, { default: { settings: { ranks: { permissionsLabel: unknown } } } }>;
        expect(Object.keys(locales)).toHaveLength(11);
        for (const [file, mod] of Object.entries(locales)) {
            expect(typeof mod.default.settings.ranks.permissionsLabel, file).toBe('string');
        }
    });
});
