import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { complianceAPI, facilityState, authState, toast } = vi.hoisted(() => ({
    complianceAPI: {
        getFrameworkSections: vi.fn(),
        getFrameworkStats: vi.fn(),
        updateCheck: vi.fn(),
    },
    facilityState: {
        currentFacility: { id: 'facility-1', name: 'MV Test Vessel' } as {
            id: string;
            name: string;
        } | null,
    },
    authState: {
        user: { id: 'manager-1', role: 'MANAGER' } as {
            id: string;
            role: string;
        } | null,
    },
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({ complianceAPI }));
vi.mock('../store/facilityStore', () => ({
    useFacilityStore: (selector: (state: typeof facilityState) => unknown) => selector(facilityState),
}));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState),
    isAdmin: (user: typeof authState.user) => (
        user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN'
    ),
}));
vi.mock('react-hot-toast', () => ({ default: toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
            if (!options) return key;
            return `${key}:${Object.entries(options)
                .map(([name, value]) => `${name}=${String(value)}`)
                .join(',')}`;
        },
    }),
}));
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
vi.mock('../components/compliance/ComplianceProgressBar', () => ({
    ComplianceProgressBar: ({ percentage }: { percentage: number }) => (
        <output data-testid="progress">{percentage}</output>
    ),
}));

import ComplianceDetail from './ComplianceDetail';

const check = (
    id: string,
    requirement: string,
    status: string,
    overrides: Record<string, unknown> = {},
) => ({
    id,
    requirement,
    evidence: null,
    status,
    assessedDate: null,
    assessedBy: null,
    nextReviewDate: null,
    documentUrl: null,
    notes: null,
    priority: 'normal',
    ...overrides,
});

const sections = [
    {
        id: 'safety',
        sectionNo: '1',
        title: 'Safety Management',
        description: 'ISM controls',
        checks: [
            check('safety-check', 'Safety policy is current', 'compliant', {
                assessedDate: '2026-07-20T00:00:00.000Z',
                assessedBy: 'DPA',
                notes: 'Verified ashore',
                priority: 'critical',
            }),
            check('drill-check', 'Monthly drills are recorded', 'partially_compliant'),
        ],
        children: [
            {
                id: 'fire',
                sectionNo: '1.1',
                title: 'Fire Safety',
                description: null,
                checks: [
                    check('fire-check', 'Fire pump test is documented', 'non_compliant'),
                    check('na-check', 'Legacy extinguisher rule', 'not_applicable'),
                    check('pending-check', 'Emergency lighting review', 'not_assessed'),
                ],
                children: [],
                _count: { checks: 3, children: 0 },
            },
        ],
        _count: { checks: 2, children: 1 },
    },
    {
        id: 'empty',
        sectionNo: '2',
        title: 'Empty Chapter',
        description: null,
        checks: [],
        children: [],
        _count: { checks: 0, children: 0 },
    },
];

function renderPage(entry = '/compliance/framework-1?facilityId=facility-1') {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });

    return render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[entry]}>
                <Routes>
                    <Route path="/compliance/:id" element={<ComplianceDetail />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

describe('ComplianceDetail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        facilityState.currentFacility = { id: 'facility-1', name: 'MV Test Vessel' };
        authState.user = { id: 'manager-1', role: 'MANAGER' };
        complianceAPI.getFrameworkSections.mockResolvedValue({ data: sections });
        complianceAPI.getFrameworkStats.mockResolvedValue({
            data: {
                totalChecks: 5,
                compliantChecks: 1,
                nonCompliantChecks: 1,
                compliancePercentage: 20,
            },
        });
        complianceAPI.updateCheck.mockResolvedValue({ data: { id: 'fire-check' } });
    });

    it('keeps the detail skeleton visible until both framework requests finish', () => {
        complianceAPI.getFrameworkSections.mockReturnValue(new Promise(() => undefined));
        complianceAPI.getFrameworkStats.mockReturnValue(new Promise(() => undefined));

        const { container } = renderPage();

        expect(container.querySelectorAll('.skeleton')).toHaveLength(2);
    });

    it('fails closed with facility guidance and does not request facility-scoped stats', async () => {
        renderPage('/compliance/framework-1');

        expect(await screen.findByText('compliance.selectFacility')).toBeInTheDocument();
        expect(screen.getByText('compliance.facilityRequiredDetail')).toBeInTheDocument();
        expect(complianceAPI.getFrameworkSections).toHaveBeenCalledWith('framework-1', undefined);
        expect(complianceAPI.getFrameworkStats).not.toHaveBeenCalled();
    });

    it('renders hierarchy and statistics, filters checks, and expands or collapses nested sections', async () => {
        renderPage();

        expect(await screen.findByRole('heading', { name: /Safety Management/ })).toBeInTheDocument();
        expect(screen.getByText(/MV Test Vessel/)).toBeInTheDocument();
        expect(screen.getByTestId('progress')).toHaveTextContent('20');
        expect(screen.getByText('20%')).toBeInTheDocument();
        expect(screen.getByText('compliance.checksShownOfTotal:shown=5,total=5')).toBeInTheDocument();
        expect(screen.queryByText('Safety policy is current')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'compliance.expandAll' }));
        expect(await screen.findByText('Safety policy is current')).toBeInTheDocument();
        expect(screen.getByText('Fire pump test is documented')).toBeInTheDocument();
        expect(screen.getByText('workOrders.critical')).toBeInTheDocument();
        expect(screen.getAllByText('compliance.status.nonCompliant').length).toBeGreaterThan(1);

        fireEvent.change(screen.getByPlaceholderText('compliance.searchPlaceholder'), {
            target: { value: 'fire pump' },
        });
        expect(screen.queryByText('Safety policy is current')).not.toBeInTheDocument();
        expect(screen.getByText('Fire pump test is documented')).toBeInTheDocument();

        fireEvent.change(screen.getByPlaceholderText('compliance.searchPlaceholder'), {
            target: { value: '' },
        });
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'not_applicable' } });
        expect(screen.getByText('Legacy extinguisher rule')).toBeInTheDocument();
        expect(screen.queryByText('Fire pump test is documented')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'nav.collapseMenu' }));
        expect(screen.queryByText('Legacy extinguisher rule')).not.toBeInTheDocument();

        const safetyHeader = screen.getAllByText('Safety Management')[1].closest('.cursor-pointer') as HTMLElement;
        fireEvent.click(within(safetyHeader).getByRole('button'));
        expect(screen.getByText('Fire Safety')).toBeInTheDocument();
        fireEvent.click(safetyHeader);
        expect(screen.queryByText('Fire Safety')).not.toBeInTheDocument();
    });

    it('lets managers assess a check and invalidates both framework views after success', async () => {
        renderPage();
        await screen.findByRole('heading', { name: /Safety Management/ });
        fireEvent.click(screen.getByRole('button', { name: 'compliance.expandAll' }));
        fireEvent.click(await screen.findByText('Fire pump test is documented'));

        let dialog = screen.getByRole('dialog', { name: 'compliance.checkDetailTitle' });
        expect(within(dialog).getByText('compliance.never')).toBeInTheDocument();
        expect(within(dialog).getByText('N/A')).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: /common.saveChanges/ })).toBeDisabled();

        fireEvent.click(within(dialog).getByRole('button', { name: 'compliance.status.compliant' }));
        fireEvent.change(within(dialog).getByPlaceholderText('compliance.notesPlaceholder'), {
            target: { value: 'Verified after repair' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: /common.saveChanges/ }));

        await waitFor(() => {
            expect(complianceAPI.updateCheck).toHaveBeenCalledWith('fire-check', {
                status: 'compliant',
                notes: 'Verified after repair',
            });
            expect(toast.success).toHaveBeenCalledWith('compliance.checkUpdated');
        });
        expect(screen.queryByRole('dialog', { name: 'compliance.checkDetailTitle' })).not.toBeInTheDocument();

        fireEvent.click(screen.getByText('Safety policy is current'));
        dialog = screen.getByRole('dialog', { name: 'compliance.checkDetailTitle' });
        expect(within(dialog).getByText('DPA')).toBeInTheDocument();
        expect(within(dialog).getByText(/2026/)).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('keeps the editable check open and reports update failures', async () => {
        complianceAPI.updateCheck.mockRejectedValue(new Error('network'));
        renderPage();
        await screen.findByRole('heading', { name: /Safety Management/ });
        fireEvent.click(screen.getByRole('button', { name: 'compliance.expandAll' }));
        fireEvent.click(await screen.findByText('Emergency lighting review'));

        const dialog = screen.getByRole('dialog', { name: 'compliance.checkDetailTitle' });
        fireEvent.change(within(dialog).getByPlaceholderText('compliance.notesPlaceholder'), {
            target: { value: 'Awaiting spare lamp' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: /common.saveChanges/ }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('compliance.checkUpdateFailed'));
        expect(screen.getByRole('dialog', { name: 'compliance.checkDetailTitle' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'modal-close' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('makes check evidence read-only for viewers', async () => {
        authState.user = { id: 'viewer-1', role: 'VIEWER' };
        renderPage();
        await screen.findByRole('heading', { name: /Safety Management/ });
        fireEvent.click(screen.getByRole('button', { name: 'compliance.expandAll' }));
        fireEvent.click(await screen.findByText('Monthly drills are recorded'));

        const dialog = screen.getByRole('dialog', { name: 'compliance.checkDetailTitle' });
        expect(within(dialog).getByPlaceholderText('compliance.notesPlaceholder')).toBeDisabled();
        expect(within(dialog).queryByText('surveys.updateStatus')).not.toBeInTheDocument();
        expect(within(dialog).queryByRole('button', { name: /common.saveChanges/ })).not.toBeInTheDocument();
    });

    it('uses safe fallbacks when the facility and framework contain no display metadata', async () => {
        facilityState.currentFacility = null;
        complianceAPI.getFrameworkSections.mockResolvedValue({ data: [] });
        complianceAPI.getFrameworkStats.mockResolvedValue({ data: undefined });

        renderPage();

        expect(await screen.findByRole('heading', { name: /compliance.frameworkFallback/ })).toBeInTheDocument();
        expect(screen.queryByTestId('progress')).not.toBeInTheDocument();
        expect(screen.getByText('compliance.checksShownOfTotal:shown=0,total=0')).toBeInTheDocument();
    });
});
