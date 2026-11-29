import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    feedbackAPI: { list: vi.fn(), stats: vi.fn(), update: vi.fn(), delete: vi.fn() },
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
    'common.edit': 'Edit',
    'common.delete': 'Delete',
    'common.cancel': 'Cancel',
    'settings.feedbackDetail': 'Feedback detail',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string) => translations[key] ?? fallback ?? key,
    }),
}));

import SettingsPage from './Settings';
import { feedbackAPI } from '../services/api';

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
        expect(screen.getByText(/A new duty starts with nothing ticked/)).toBeInTheDocument();
    });

    it('offers only enforced rank permissions, including certificates, and keeps retired stored values on save', async () => {
        mockRanksAPI.getAll.mockResolvedValue({
            data: [{ id: 'rk-1', name: 'Chief', level: 1, permissions: ['REPORT_VIEW', 'WORK_ORDER_CREATE'] }],
        });
        mockRanksAPI.update.mockResolvedValue({ data: {} });
        renderSettings('/settings?tab=ranks');

        const row = (await screen.findByText('Chief')).closest('tr') as HTMLTableRowElement;
        expect(within(row).getByText('Create Work Orders')).toBeInTheDocument();
        expect(within(row).queryByText('View Reports')).not.toBeInTheDocument();
        expect(within(row).queryByText('REPORT_VIEW')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Edit: Chief' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).queryByText(/A new duty starts with nothing ticked/)).not.toBeInTheDocument();
        for (const label of ['Create Certificates', 'Edit Certificates', 'Delete Certificates', 'Manage Manuals']) {
            expect(within(dialog).getByText(label)).toBeInTheDocument();
        }
        for (const retired of ['View Reports', 'Export Reports', 'View Settings', 'Manage Inventory', 'Approve Work Orders']) {
            expect(within(dialog).queryByText(retired)).not.toBeInTheDocument();
        }
        expect(within(dialog).getByText(/server does not check this yet/)).toBeInTheDocument();

        fireEvent.click(within(dialog).getByText('Create Certificates'));
        fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);

        await waitFor(() => expect(mockRanksAPI.update).toHaveBeenCalledTimes(1));
        const sent = mockRanksAPI.update.mock.calls[0][1] as { permissions: string[] };
        expect(sent.permissions).toEqual(['REPORT_VIEW', 'WORK_ORDER_CREATE', 'CERTIFICATE_CREATE']);
    });

    it('keeps settings.ranks.permissionsLabel a plain string in every locale', () => {
        const locales = import.meta.glob('../i18n/locales/*.json', { eager: true }) as Record<string, { default: { settings: { ranks: { permissionsLabel: unknown } } } }>;
        expect(Object.keys(locales)).toHaveLength(11);
        for (const [file, mod] of Object.entries(locales)) {
            expect(typeof mod.default.settings.ranks.permissionsLabel, file).toBe('string');
        }
    });
});

describe('Settings destructive actions use confirmation dialogs and labelled controls', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockFacilityTypesAPI.getAll.mockResolvedValue({ data: [{ id: 'ft-1', name: 'Ship', description: 'Vessel' }] });
        mockRanksAPI.getAll.mockResolvedValue({ data: [{ id: 'rk-1', name: 'Chief', level: 2, permissions: [] }] });
        mockMaintenanceTypesAPI.getAll.mockResolvedValue({ data: [{ id: 'mt-1', name: 'Inspection', description: '', color: '#112233' }] });
        mockFacilityTypesAPI.delete.mockResolvedValue({});
        mockRanksAPI.delete.mockResolvedValue({});
        mockMaintenanceTypesAPI.delete.mockResolvedValue({});
    });

    const tabs = [
        { section: null, name: 'Ship', id: 'ft-1', api: mockFacilityTypesAPI },
        { section: 'ranks', name: 'Chief', id: 'rk-1', api: mockRanksAPI },
        { section: 'maintenanceTypes', name: 'Inspection', id: 'mt-1', api: mockMaintenanceTypesAPI },
    ];

    it.each(tabs)('names the row actions and column headers in the $name table', async ({ section, name }) => {
        renderSettings();
        if (section) fireEvent.change(screen.getByRole('combobox', { name: 'Settings' }), { target: { value: section } });

        expect(await screen.findByRole('button', { name: `Edit: ${name}` })).toHaveAttribute('type', 'button');
        expect(screen.getByRole('button', { name: `Delete: ${name}` })).toHaveAttribute('type', 'button');
        for (const header of screen.getAllByRole('columnheader')) expect(header).toHaveAttribute('scope', 'col');
    });

    it.each(tabs)('deletes the $name row only after the dialog is confirmed', async ({ section, name, id, api }) => {
        renderSettings();
        if (section) fireEvent.change(screen.getByRole('combobox', { name: 'Settings' }), { target: { value: section } });

        fireEvent.click(await screen.findByRole('button', { name: `Delete: ${name}` }));
        const dialog = await screen.findByRole('dialog');
        expect(api.delete).not.toHaveBeenCalled();

        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(api.delete).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: `Delete: ${name}` }));
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1));
        expect(api.delete).toHaveBeenCalledWith(id);
    });

    it.each(tabs)('opens the edit form for the $name row from its labelled edit control', async ({ section, name }) => {
        renderSettings();
        if (section) fireEvent.change(screen.getByRole('combobox', { name: 'Settings' }), { target: { value: section } });

        fireEvent.click(await screen.findByRole('button', { name: `Edit: ${name}` }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByDisplayValue(name)).toBeInTheDocument();
    });

    describe('feedback tab', () => {
        const feedback = {
            id: 'fb-1', type: 'BUG', status: 'NEW', title: 'Broken export',
            description: 'Export fails', createdAt: '2026-01-01T00:00:00Z', user: { name: 'Ayse', email: 'ayse@neryth.test' },
        };

        async function openFeedbackDeleteDialog() {
            vi.mocked(feedbackAPI.list).mockResolvedValue({ data: [feedback] } as never);
            vi.mocked(feedbackAPI.stats).mockResolvedValue({ data: { byStatus: {} } } as never);
            vi.mocked(feedbackAPI.delete).mockResolvedValue({} as never);
            renderSettings('/settings?tab=feedback');
            fireEvent.click(await screen.findByText('Broken export'));
            const detail = await screen.findByRole('dialog', { name: 'Feedback detail' });
            fireEvent.click(within(detail).getByRole('button', { name: 'Delete Feedback' }));
            return screen.findByRole('dialog', { name: 'Delete Feedback' });
        }

        it('does not delete feedback when the confirmation is cancelled', async () => {
            const confirm = await openFeedbackDeleteDialog();
            expect(within(confirm).getByText('Delete this feedback?')).toBeInTheDocument();
            expect(feedbackAPI.delete).not.toHaveBeenCalled();

            fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
            await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete Feedback' })).not.toBeInTheDocument());
            expect(feedbackAPI.delete).not.toHaveBeenCalled();
            expect(screen.getByRole('dialog', { name: 'Feedback detail' })).toBeInTheDocument();
        });

        it('deletes the selected feedback once the confirmation is accepted', async () => {
            const confirm = await openFeedbackDeleteDialog();
            fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

            await waitFor(() => expect(feedbackAPI.delete).toHaveBeenCalledTimes(1));
            expect(feedbackAPI.delete).toHaveBeenCalledWith('fb-1');
            await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete Feedback' })).not.toBeInTheDocument());
        });
    });
});
