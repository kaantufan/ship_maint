import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
    MemoryRouter,
    Route,
    Routes,
    useLocation,
    useNavigate,
} from 'react-router';

const {
    mockFacilityTypesAPI,
    mockRanksAPI,
    mockMaintenanceTypesAPI,
    mockAuthAPI,
    mockFeedbackAPI,
    mockAuthState,
    mockToast,
} = vi.hoisted(() => ({
    mockFacilityTypesAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
    mockRanksAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
    mockMaintenanceTypesAPI: {
        getAll: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
    mockAuthAPI: {
        updateTerminology: vi.fn(),
    },
    mockFeedbackAPI: {
        list: vi.fn(),
        stats: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
    },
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
    mockToast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({
    facilityTypesAPI: mockFacilityTypesAPI,
    ranksAPI: mockRanksAPI,
    maintenanceTypesAPI: mockMaintenanceTypesAPI,
    authAPI: mockAuthAPI,
    feedbackAPI: mockFeedbackAPI,
}));
vi.mock('react-hot-toast', () => ({ default: mockToast }));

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
vi.mock('../components/Modal', () => ({
    default: ({
        isOpen,
        title,
        children,
        onClose,
    }: {
        isOpen: boolean;
        title: string;
        children: React.ReactNode;
        onClose: () => void;
    }) => isOpen ? (
        <section role="dialog" aria-label={title}>
            {children}
            <button type="button" onClick={onClose}>modal-close</button>
        </section>
    ) : null,
}));
vi.mock('../components/ConfirmDialog', () => ({
    default: ({
        isOpen,
        title,
        onConfirm,
        onClose,
    }: {
        isOpen: boolean;
        title: string;
        onConfirm: () => void;
        onClose: () => void;
    }) => isOpen ? (
        <section role="alertdialog" aria-label={title}>
            <button type="button" onClick={onConfirm}>confirm-delete</button>
            <button type="button" onClick={onClose}>cancel-delete</button>
        </section>
    ) : null,
}));

const translations: Record<string, string> = {
    'settings.title': 'Settings',
    'settings.subtitle': 'System configuration and definitions',
    'settings.configureHint': 'Configure settings',
    'settings.facilityTypes.title': 'Facility Types',
    'settings.ranks.title': 'Ranks',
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
        mockAuthState.user.role = 'ADMIN';
        mockFacilityTypesAPI.getAll.mockResolvedValue({ data: [] });
        mockFacilityTypesAPI.create.mockResolvedValue({ data: {} });
        mockFacilityTypesAPI.update.mockResolvedValue({ data: {} });
        mockFacilityTypesAPI.delete.mockResolvedValue({ data: {} });
        mockRanksAPI.getAll.mockResolvedValue({ data: [] });
        mockRanksAPI.create.mockResolvedValue({ data: {} });
        mockRanksAPI.update.mockResolvedValue({ data: {} });
        mockRanksAPI.delete.mockResolvedValue({ data: {} });
        mockMaintenanceTypesAPI.getAll.mockResolvedValue({ data: [] });
        mockMaintenanceTypesAPI.create.mockResolvedValue({ data: {} });
        mockMaintenanceTypesAPI.update.mockResolvedValue({ data: {} });
        mockMaintenanceTypesAPI.delete.mockResolvedValue({ data: {} });
        mockAuthAPI.updateTerminology.mockResolvedValue({ data: {} });
        mockFeedbackAPI.list.mockResolvedValue({ data: [] });
        mockFeedbackAPI.stats.mockResolvedValue({ data: undefined });
        mockFeedbackAPI.update.mockResolvedValue({ data: {} });
        mockFeedbackAPI.delete.mockResolvedValue({ data: {} });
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
});

describe('Settings definition management', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockFacilityTypesAPI.getAll.mockResolvedValue({ data: [] });
        mockFacilityTypesAPI.create.mockResolvedValue({ data: {} });
        mockFacilityTypesAPI.update.mockResolvedValue({ data: {} });
        mockFacilityTypesAPI.delete.mockResolvedValue({ data: {} });
        mockRanksAPI.getAll.mockResolvedValue({ data: [] });
        mockRanksAPI.create.mockResolvedValue({ data: {} });
        mockRanksAPI.update.mockResolvedValue({ data: {} });
        mockRanksAPI.delete.mockResolvedValue({ data: {} });
        mockMaintenanceTypesAPI.getAll.mockResolvedValue({ data: [] });
        mockMaintenanceTypesAPI.create.mockResolvedValue({ data: {} });
        mockMaintenanceTypesAPI.update.mockResolvedValue({ data: {} });
        mockMaintenanceTypesAPI.delete.mockResolvedValue({ data: {} });
        mockAuthAPI.updateTerminology.mockResolvedValue({ data: {} });
        mockFeedbackAPI.list.mockResolvedValue({ data: [] });
        mockFeedbackAPI.stats.mockResolvedValue({ data: undefined });
        mockFeedbackAPI.update.mockResolvedValue({ data: {} });
        mockFeedbackAPI.delete.mockResolvedValue({ data: {} });
    });

    it('creates, updates, and deletes facility types with normalized optional fields', async () => {
        mockFacilityTypesAPI.getAll.mockResolvedValue({
            data: [
                { id: 'yard', name: 'Shipyard', description: 'Repair site' },
                { id: 'vessel', name: 'Vessel', description: null },
            ],
        });

        renderSettings();
        const shipyard = await screen.findByText('Shipyard');
        expect(screen.getByText('Vessel')).toBeInTheDocument();
        expect(screen.getByText('-')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'New Type' }));
        let dialog = screen.getByRole('dialog', { name: 'New {{facility}} Type' });
        let inputs = within(dialog).getAllByRole('textbox');
        fireEvent.change(inputs[0], { target: { value: 'Workshop' } });
        fireEvent.change(inputs[1], { target: { value: '   ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        await waitFor(() => {
            expect(mockFacilityTypesAPI.create).toHaveBeenCalledWith({
                name: 'Workshop',
                description: undefined,
            });
        });

        const shipyardRow = shipyard.closest('tr') as HTMLElement;
        fireEvent.click(within(shipyardRow).getAllByRole('button')[0]);
        dialog = screen.getByRole('dialog', { name: 'Edit Type' });
        inputs = within(dialog).getAllByRole('textbox');
        expect(inputs[0]).toHaveValue('Shipyard');
        fireEvent.change(inputs[1], { target: { value: '  Updated repair site  ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => {
            expect(mockFacilityTypesAPI.update).toHaveBeenCalledWith('yard', {
                name: 'Shipyard',
                description: 'Updated repair site',
            });
        });

        fireEvent.click(within(shipyardRow).getAllByRole('button')[1]);
        fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }));
        await waitFor(() => expect(mockFacilityTypesAPI.delete).toHaveBeenCalledWith('yard'));
        expect(mockToast.success).toHaveBeenCalled();
    });

    it('surfaces facility type mutation error contracts and supports cancelling deletion', async () => {
        mockFacilityTypesAPI.getAll.mockResolvedValue({
            data: [{ id: 'vessel', name: 'Vessel', description: 'Ship' }],
        });
        mockFacilityTypesAPI.create.mockRejectedValueOnce({
            response: { data: { error: 'Duplicate type' } },
        });
        mockFacilityTypesAPI.update.mockRejectedValueOnce(new Error('network'));
        mockFacilityTypesAPI.delete.mockRejectedValueOnce({
            response: { data: { error: 'Type in use' } },
        });

        renderSettings();
        const vessel = await screen.findByText('Vessel');
        fireEvent.click(screen.getByRole('button', { name: 'New Type' }));
        let dialog = screen.getByRole('dialog', { name: 'New {{facility}} Type' });
        fireEvent.change(within(dialog).getAllByRole('textbox')[0], { target: { value: 'Vessel' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Duplicate type'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'modal-close' }));

        const row = vessel.closest('tr') as HTMLElement;
        fireEvent.click(within(row).getAllByRole('button')[0]);
        dialog = screen.getByRole('dialog', { name: 'Edit Type' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Could not update'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'modal-close' }));

        fireEvent.click(within(row).getAllByRole('button')[1]);
        fireEvent.click(screen.getByRole('button', { name: 'cancel-delete' }));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        fireEvent.click(within(row).getAllByRole('button')[1]);
        fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Type in use'));
    });

    it('sorts ranks and preserves explicit permissions across create, edit, and delete', async () => {
        mockRanksAPI.getAll.mockResolvedValue({
            data: [
                { id: 'junior', name: 'Junior', level: 20, permissions: [] },
                {
                    id: 'chief',
                    name: 'Chief',
                    level: 1,
                    permissions: [
                        'WORK_ORDER_CREATE',
                        'WORK_ORDER_MANAGE',
                        'WORK_ORDER_APPROVE',
                        'MAINTENANCE_CREATE',
                        'CUSTOM_PERMISSION',
                    ],
                },
            ],
        });
        renderSettings('/settings?tab=ranks');

        const chief = await screen.findByText('Chief');
        const rows = screen.getAllByRole('row');
        expect(within(rows[1]).getByText('Chief')).toBeInTheDocument();
        expect(screen.getByText('No permissions')).toBeInTheDocument();
        expect(screen.getByText('+1 more')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'New Rank' }));
        let dialog = screen.getByRole('dialog', { name: 'New Rank' });
        fireEvent.change(within(dialog).getByPlaceholderText('Chief Engineer'), {
            target: { value: 'Second Engineer' },
        });
        fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '5' } });
        const permissions = within(dialog).getAllByRole('checkbox');
        fireEvent.click(permissions[0]);
        fireEvent.click(permissions[1]);
        fireEvent.click(permissions[0]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        await waitFor(() => {
            expect(mockRanksAPI.create).toHaveBeenCalledWith({
                name: 'Second Engineer',
                level: 5,
                permissions: ['WORK_ORDER_MANAGE'],
            });
        });

        const chiefRow = chief.closest('tr') as HTMLElement;
        fireEvent.click(within(chiefRow).getAllByRole('button')[0]);
        dialog = screen.getByRole('dialog', { name: 'Edit Rank' });
        expect(within(dialog).getByPlaceholderText('Chief Engineer')).toHaveValue('Chief');
        fireEvent.click(within(dialog).getAllByRole('checkbox')[0]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => {
            expect(mockRanksAPI.update).toHaveBeenCalledWith(
                'chief',
                expect.objectContaining({
                    name: 'Chief',
                    level: 1,
                    permissions: expect.not.arrayContaining(['WORK_ORDER_CREATE']),
                }),
            );
        });

        fireEvent.click(within(chiefRow).getAllByRole('button')[1]);
        fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }));
        await waitFor(() => expect(mockRanksAPI.delete).toHaveBeenCalledWith('chief'));
    });

    it('creates, edits, and deletes maintenance types including color defaults', async () => {
        mockMaintenanceTypesAPI.getAll.mockResolvedValue({
            data: [
                { id: 'periodic', name: 'Periodic', description: null, color: null },
            ],
        });
        renderSettings('/settings?tab=maintenanceTypes');
        const periodic = await screen.findByText('Periodic');
        expect(screen.getByText('-')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'New Maintenance Type' }));
        let dialog = screen.getByRole('dialog', { name: 'New Maintenance Type' });
        let textboxes = within(dialog).getAllByRole('textbox');
        fireEvent.change(textboxes[0], { target: { value: 'Condition based' } });
        fireEvent.change(textboxes[1], { target: { value: '   ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        await waitFor(() => {
            expect(mockMaintenanceTypesAPI.create).toHaveBeenCalledWith({
                name: 'Condition based',
                description: undefined,
                color: '#3B82F6',
            });
        });

        const row = periodic.closest('tr') as HTMLElement;
        fireEvent.click(within(row).getAllByRole('button')[0]);
        dialog = screen.getByRole('dialog', { name: 'Edit Maintenance Type' });
        textboxes = within(dialog).getAllByRole('textbox');
        fireEvent.change(textboxes[1], { target: { value: '  Monthly  ' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => {
            expect(mockMaintenanceTypesAPI.update).toHaveBeenCalledWith('periodic', {
                name: 'Periodic',
                description: 'Monthly',
                color: '#3B82F6',
            });
        });

        fireEvent.click(within(row).getAllByRole('button')[1]);
        fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }));
        await waitFor(() => expect(mockMaintenanceTypesAPI.delete).toHaveBeenCalledWith('periodic'));
    });

    it('surfaces maintenance type create, update, and delete failures without losing the editor state', async () => {
        mockMaintenanceTypesAPI.getAll.mockResolvedValue({
            data: [{ id: 'periodic', name: 'Periodic', description: 'Monthly', color: '#123456' }],
        });
        mockMaintenanceTypesAPI.create.mockRejectedValueOnce({
            response: { data: { error: 'Duplicate maintenance type' } },
        });
        mockMaintenanceTypesAPI.update.mockRejectedValueOnce(new Error('network'));
        mockMaintenanceTypesAPI.delete.mockRejectedValueOnce({
            response: { data: { error: 'Maintenance type in use' } },
        });

        renderSettings('/settings?tab=maintenanceTypes');
        const periodic = await screen.findByText('Periodic');

        fireEvent.click(screen.getByRole('button', { name: 'New Maintenance Type' }));
        let dialog = screen.getByRole('dialog', { name: 'New Maintenance Type' });
        fireEvent.change(within(dialog).getAllByRole('textbox')[0], { target: { value: 'Periodic' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Duplicate maintenance type'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'modal-close' }));

        const row = periodic.closest('tr') as HTMLElement;
        fireEvent.click(within(row).getAllByRole('button')[0]);
        dialog = screen.getByRole('dialog', { name: 'Edit Maintenance Type' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Could not update'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'modal-close' }));

        fireEvent.click(within(row).getAllByRole('button')[1]);
        fireEvent.click(screen.getByRole('button', { name: 'confirm-delete' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Maintenance type in use'));
    });

    it('wraps desktop keyboard navigation and hides privileged sections from non-admin users', async () => {
        const { unmount } = renderSettings();
        const tablist = screen.getByRole('tablist');
        fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
        await waitFor(() => {
            expect(screen.getByTestId('location')).toHaveTextContent('/settings?tab=demoData');
        });
        fireEvent.keyDown(tablist, { key: 'ArrowRight' });
        await waitFor(() => {
            expect(screen.getByTestId('location')).toHaveTextContent(/^\/settings$/);
        });
        fireEvent.keyDown(tablist, { key: 'Enter' });
        expect(screen.getByTestId('location')).toHaveTextContent(/^\/settings$/);

        unmount();
        mockAuthState.user.role = 'VIEWER';
        renderSettings('/settings?tab=feedback');
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/settings$/));
        expect(screen.getAllByRole('tab')).toHaveLength(5);
        expect(screen.queryByRole('tab', { name: 'Feedback' })).not.toBeInTheDocument();
    });

    it('saves and resets terminology while keeping failed writes local', async () => {
        renderSettings('/settings?tab=terminology');
        const panel = screen.getByRole('tabpanel');
        const inputs = within(panel).getAllByRole('textbox');
        expect(inputs.map(input => (input as HTMLInputElement).value)).toEqual([
            'Facility',
            'Facilities',
            'System',
            'Systems',
            'Part',
            'Parts',
        ]);

        fireEvent.change(inputs[0], { target: { value: 'Vessel' } });
        fireEvent.change(inputs[1], { target: { value: 'Vessels' } });
        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
        await waitFor(() => {
            expect(mockAuthAPI.updateTerminology).toHaveBeenCalledWith(expect.objectContaining({
                facility: 'Vessel',
                facilities: 'Vessels',
            }));
            expect(mockAuthState.updateUser).toHaveBeenCalledWith({
                terminology: expect.objectContaining({ facility: 'Vessel' }),
            });
        });

        fireEvent.click(within(panel).getByRole('button', { name: 'Reset to Default' }));
        expect(inputs[0]).toHaveValue('Facility');

        mockAuthAPI.updateTerminology.mockRejectedValueOnce(new Error('network'));
        fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('common.couldNotUpdate'));
    });

    it('renders feedback statistics, filters records, and applies detail actions', async () => {
        mockFeedbackAPI.stats.mockResolvedValue({
            data: {
                byStatus: {
                    NEW: 2,
                    REVIEWED: 1,
                    IN_PROGRESS: 0,
                    RESOLVED: 3,
                    DISMISSED: 0,
                },
            },
        });
        mockFeedbackAPI.list.mockResolvedValue({
            data: [
                {
                    id: 'feedback-1',
                    type: 'BUG',
                    status: 'NEW',
                    title: 'Scanner freezes',
                    description: 'Camera remains open',
                    adminNote: 'Investigating',
                    createdAt: '2026-07-20T10:00:00.000Z',
                    user: { name: 'Chief', email: 'chief@example.test' },
                },
                {
                    id: 'feedback-2',
                    type: 'OTHER',
                    status: 'RESOLVED',
                    title: 'General note',
                    description: '',
                    createdAt: '2026-07-21T10:00:00.000Z',
                    user: null,
                },
            ],
        });
        vi.stubGlobal('confirm', vi.fn(() => true));

        renderSettings('/settings?tab=feedback');
        await screen.findByText('Scanner freezes');
        expect(screen.getByText('General note')).toBeInTheDocument();
        expect(screen.getByText('2')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: '2 New' }));
        await waitFor(() => {
            expect(mockFeedbackAPI.list).toHaveBeenLastCalledWith({
                status: 'NEW',
                limit: 50,
            });
        });
        fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'BUG' } });
        await waitFor(() => {
            expect(mockFeedbackAPI.list).toHaveBeenLastCalledWith({
                status: 'NEW',
                type: 'BUG',
                limit: 50,
            });
        });
        fireEvent.click(screen.getByRole('button', { name: 'common.clearFilters' }));

        fireEvent.click((await screen.findByText('Scanner freezes')).closest('.card') as HTMLElement);
        let dialog = screen.getByRole('dialog', { name: 'settings.feedbackDetail' });
        const statusSelect = within(dialog).getByRole('combobox');
        fireEvent.change(statusSelect, { target: { value: 'IN_PROGRESS' } });
        await waitFor(() => {
            expect(mockFeedbackAPI.update).toHaveBeenCalledWith('feedback-1', {
                status: 'IN_PROGRESS',
            });
        });

        fireEvent.click((await screen.findByText('Scanner freezes')).closest('.card') as HTMLElement);
        dialog = screen.getByRole('dialog', { name: 'settings.feedbackDetail' });
        fireEvent.change(within(dialog).getByPlaceholderText('Add an internal note...'), {
            target: { value: 'Reproduced onboard' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save Note' }));
        await waitFor(() => {
            expect(mockFeedbackAPI.update).toHaveBeenCalledWith('feedback-1', {
                adminNote: 'Reproduced onboard',
            });
        });

        fireEvent.click((await screen.findByText('Scanner freezes')).closest('.card') as HTMLElement);
        dialog = screen.getByRole('dialog', { name: 'settings.feedbackDetail' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Feedback' }));
        await waitFor(() => expect(mockFeedbackAPI.delete).toHaveBeenCalledWith('feedback-1'));
    });

    it('reports feedback update and deletion failures and respects a rejected confirmation', async () => {
        mockFeedbackAPI.list.mockResolvedValue({
            data: [{
                id: 'feedback-1',
                type: 'FEATURE_REQUEST',
                status: 'REVIEWED',
                title: 'Add export',
                description: 'Need CSV',
                createdAt: '2026-07-20T10:00:00.000Z',
                user: { name: 'Manager', email: 'manager@example.test' },
            }],
        });
        mockFeedbackAPI.update.mockRejectedValueOnce(new Error('network'));
        mockFeedbackAPI.delete.mockRejectedValueOnce(new Error('network'));
        const confirmMock = vi.fn(() => false);
        vi.stubGlobal('confirm', confirmMock);

        renderSettings('/settings?tab=feedback');
        fireEvent.click((await screen.findByText('Add export')).closest('.card') as HTMLElement);
        let dialog = screen.getByRole('dialog', { name: 'settings.feedbackDetail' });
        fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'RESOLVED' } });
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('common.couldNotUpdate'));

        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Feedback' }));
        expect(mockFeedbackAPI.delete).not.toHaveBeenCalled();
        confirmMock.mockReturnValue(true);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Feedback' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('common.couldNotDelete'));
    });
});
