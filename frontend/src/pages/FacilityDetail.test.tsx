import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';

const {
    mockFacilitiesAPI,
    mockSystemsAPI,
    mockPartsAPI,
    mockInventoryAPI,
    mockBomAPI,
    mockRunningHoursAPI,
    mockAuthState,
    mockFacilityState,
    mockCapabilities,
    mockToast,
} = vi.hoisted(() => ({
    mockFacilitiesAPI: { getById: vi.fn(), setSlaModule: vi.fn() },
    mockSystemsAPI: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    mockPartsAPI: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    mockInventoryAPI: { getAll: vi.fn() },
    mockBomAPI: { getByPart: vi.fn(), create: vi.fn(), delete: vi.fn() },
    mockRunningHoursAPI: { update: vi.fn() },
    mockAuthState: {
        user: {
            id: 'admin-1',
            name: 'Admin',
            email: 'admin@neryth.test',
            role: 'ADMIN',
            companyId: 'company-1',
            companyName: 'Neryth',
        },
    },
    mockFacilityState: {
        currentFacility: { id: 'facility-1', name: 'Current facility', slaEnabled: false } as any,
        setCurrentFacility: vi.fn(),
    },
    mockCapabilities: { 'sla.configure': true } as Record<string, boolean>,
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({
    facilitiesAPI: mockFacilitiesAPI,
    systemsAPI: mockSystemsAPI,
    partsAPI: mockPartsAPI,
    runningHoursAPI: mockRunningHoursAPI,
    bomAPI: mockBomAPI,
    inventoryAPI: mockInventoryAPI,
    qrAPI: { getQRInfo: vi.fn() },
}));

vi.mock('../store/facilityStore', () => ({
    useFacilityStore: (selector: (state: typeof mockFacilityState) => unknown) => selector(mockFacilityState),
}));

vi.mock('react-hot-toast', () => ({
    default: mockToast,
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: typeof mockAuthState) => unknown) => selector(mockAuthState),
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

vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => ({
        can: (capability: string) => mockCapabilities[capability] === true,
    }),
}));

vi.mock('../components/measurements/ManualMeasurementForm', () => ({
    default: ({
        partId,
        onSuccess,
        onCancel,
    }: {
        partId: string;
        onSuccess: () => void;
        onCancel: () => void;
    }) => (
        <div>
            <span>measurement-form-{partId}</span>
            <button type="button" onClick={onSuccess}>measurement-success</button>
            <button type="button" onClick={onCancel}>measurement-cancel</button>
        </div>
    ),
}));

vi.mock('../components/QRPrintSheet', () => ({
    default: ({ facilityId, onClose }: { facilityId: string; onClose: () => void }) => (
        <div>
            <span>qr-print-{facilityId}</span>
            <button type="button" onClick={onClose}>qr-print-close</button>
        </div>
    ),
}));

const translations: Record<string, string> = {
    'common.add': 'Add',
    'common.cancel': 'Cancel',
    'common.close': 'Close',
    'common.edit': 'Edit',
    'common.delete': 'Delete',
    'common.remove': 'Remove',
    'common.update': 'Update',
    'facilities.backToList': 'Back to Facilities',
    'facilities.addSystem': 'Add System',
    'facilities.addPart': 'Add Part',
    'measurements.addButton': 'Add measurement',
    'bom.title': 'Bill of materials',
    'bom.modalTitle': 'Bill of materials',
    'bom.inventoryItem': 'Inventory item',
    'bom.addMaterial': 'Add material',
    'runningHours.updateCounter': 'Update counter',
    'qr.title': 'QR Code',
    'qrPrint.printLabels': 'Print labels',
    'facilities.partVersionConflict': 'Part changed elsewhere. Latest data loaded; review and retry.',
};

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback?: string | Record<string, unknown>) => (
            translations[key] ?? (typeof fallback === 'string' ? fallback : key)
        ),
    }),
}));

import FacilityDetail from './FacilityDetail';
import { queryKeys } from '../services/queryKeys';

const facility = {
    id: 'facility-1',
    name: 'A Very Long Premium Industrial Facility Name That Must Wrap Safely',
    identifier: 'NR-1000',
    flag: 'TR',
    slaEnabled: false,
    facilityType: { name: 'Manufacturing Campus' },
    systems: [{
        id: 'system-1',
        name: 'Main Propulsion and Auxiliary Power Generation System',
        parts: [{
            id: 'part-1',
            version: 1,
            name: 'High Pressure Cooling Water Circulation Pump Assembly',
            partNumber: 'P-100',
            criticality: 'HIGH',
            runningHoursEnabled: true,
            currentRunningHours: 120,
            nextMaintenanceHours: 500,
            warningHoursBefore: 50,
        }],
    }],
};

function FacilityRoute() {
    const navigate = useNavigate();

    return (
        <>
            <button type="button" onClick={() => navigate('/facilities/facility-2')}>
                Switch facility
            </button>
            <FacilityDetail />
        </>
    );
}

function renderPage() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    const rendered = render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter
                initialEntries={['/facilities/facility-1']}
            >
                <Routes>
                    <Route path="/facilities/:id" element={<FacilityRoute />} />
                    <Route path="/facilities" element={<div>Facilities index</div>} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
    return { ...rendered, queryClient };
}

describe('FacilityDetail responsive hierarchy actions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockCapabilities['sla.configure'] = true;
        mockAuthState.user.role = 'ADMIN';
        mockFacilityState.currentFacility = { id: 'facility-1', name: 'Current facility', slaEnabled: false };
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
        mockFacilitiesAPI.setSlaModule.mockResolvedValue({ success: true, data: {} });
        mockSystemsAPI.create.mockResolvedValue({ success: true, data: {} });
        mockSystemsAPI.update.mockResolvedValue({ success: true, data: {} });
        mockSystemsAPI.delete.mockResolvedValue({ success: true, data: {} });
        mockPartsAPI.create.mockResolvedValue({ success: true, data: {} });
        mockPartsAPI.update.mockResolvedValue({ success: true, data: {} });
        mockPartsAPI.delete.mockResolvedValue({ success: true, data: {} });
        mockRunningHoursAPI.update.mockResolvedValue({ success: true, data: {} });
        mockBomAPI.getByPart.mockResolvedValue({ success: true, data: [] });
        mockBomAPI.create.mockResolvedValue({ success: true, data: {} });
        mockBomAPI.delete.mockResolvedValue({ success: true, data: {} });
        mockInventoryAPI.getAll.mockResolvedValue({ success: true, data: [] });
    });

    it('wraps the header and keeps primary actions reachable on narrow screens', async () => {
        renderPage();

        const heading = await screen.findByRole('heading', { name: facility.name });
        expect(heading).toHaveClass('break-words');
        expect(heading.closest('.min-w-0')).not.toBeNull();

        const back = screen.getByRole('button', { name: 'Back to Facilities' });
        expect(back).toHaveClass('min-h-11', 'min-w-11');

        const print = screen.getByRole('button', { name: 'Print labels' });
        expect(print).toHaveClass('min-h-11');
        expect(print.parentElement).toHaveClass('flex-wrap');

        const facilityQr = screen.getByRole('button', { name: `QR Code: ${facility.name}` });
        expect(facilityQr).toHaveClass('min-h-11');
    });

    it('separates long titles from badges and exposes named 44px row actions', async () => {
        renderPage();

        const systemToggle = await screen.findByRole('button', {
            expanded: false,
        });
        expect(systemToggle).toHaveClass('flex-wrap', 'min-h-11');
        expect(systemToggle).toHaveAttribute('aria-expanded', 'false');

        for (const name of [`Add Part: ${facility.systems[0].name}`, `Edit: ${facility.systems[0].name}`, `Delete: ${facility.systems[0].name}`]) {
            expect(screen.getByRole('button', { name })).toHaveClass('min-h-11', 'min-w-11');
        }

        fireEvent.click(systemToggle);
        await waitFor(() => expect(systemToggle).toHaveAttribute('aria-expanded', 'true'));

        const partName = facility.systems[0].parts[0].name;
        const partLabel = screen.getByText(partName);
        expect(partLabel).toHaveClass('break-words', 'min-w-0');
        expect(partLabel.parentElement?.parentElement).toHaveClass('flex-col', 'sm:flex-row');

        for (const name of [
            `Add measurement: ${partName}`,
            `Bill of materials: ${partName}`,
            `Update counter: ${partName}`,
            `Edit: ${partName}`,
            `Delete: ${partName}`,
        ]) {
            expect(screen.getByRole('button', { name })).toHaveClass('min-h-11', 'min-w-11');
        }

        const partQr = screen.getByRole('button', { name: `QR Code: ${partName}` });
        expect(partQr).toHaveClass('min-h-11', 'min-w-11');
        expect(partQr.parentElement).toHaveClass('flex-wrap', 'w-full', 'sm:w-auto');
    });

    it('shows the SLA module toggle only for the authoritative configure capability', async () => {
        renderPage();

        const toggle = await screen.findByRole('switch', { name: 'facilities.slaModule' });
        expect(toggle).toHaveAttribute('aria-checked', 'false');

        mockFacilitiesAPI.setSlaModule.mockResolvedValue({
            success: true,
            data: { id: facility.id, slaEnabled: true },
        });
        fireEvent.click(toggle);
        await waitFor(() => expect(mockFacilitiesAPI.setSlaModule).toHaveBeenCalledWith(facility.id, true));
        await waitFor(() => expect(mockFacilityState.setCurrentFacility).toHaveBeenCalledWith({
            ...mockFacilityState.currentFacility,
            slaEnabled: true,
        }));
    });

    it('does not expose the SLA module toggle to SUPER_ADMIN when the capability matrix denies configuration', async () => {
        mockAuthState.user.role = 'SUPER_ADMIN';
        mockCapabilities['sla.configure'] = false;

        renderPage();

        await screen.findByRole('heading', { name: facility.name });
        expect(screen.queryByRole('switch', { name: 'facilities.slaModule' })).toBeNull();
        expect(screen.queryByText('facilities.slaModuleDescription')).toBeNull();
        expect(mockFacilitiesAPI.setSlaModule).not.toHaveBeenCalled();
    });

    it('sends the observed part version and disables part submission while the update is pending', async () => {
        let resolveUpdate!: (value: unknown) => void;
        mockPartsAPI.update.mockReturnValue(new Promise((resolve) => {
            resolveUpdate = resolve;
        }));
        const { queryClient } = renderPage();
        const systemsKey = queryKeys.systems.byFacility('facility-2');
        const partsKey = queryKeys.parts.bySystem('system-2', 'facility-2');
        queryClient.setQueryData(systemsKey, [{ id: 'system-2' }]);
        queryClient.setQueryData(partsKey, [{ id: 'part-2' }]);

        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', {
            name: `Edit: ${facility.systems[0].parts[0].name}`,
        }));
        const nameInput = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: facility.systems[0].parts[0].name } });
        const submit = screen.getByRole('button', { name: 'Update' });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledWith(
            'part-1',
            expect.objectContaining({ expectedVersion: 1 }),
        ));
        expect(submit).toBeDisabled();

        resolveUpdate({ success: true, data: { ...facility.systems[0].parts[0], version: 2 } });
        await waitFor(() => expect(submit).not.toBeInTheDocument());
        expect(queryClient.getQueryState(systemsKey)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(partsKey)?.isInvalidated).toBe(true);
    });

    it('disables system submission while creation is pending', async () => {
        let resolveCreate!: (value: unknown) => void;
        mockSystemsAPI.create.mockReturnValue(new Promise((resolve) => {
            resolveCreate = resolve;
        }));
        const { queryClient } = renderPage();
        const systemsKey = queryKeys.systems.byFacility('facility-2');
        const partsKey = queryKeys.parts.bySystem('system-2', 'facility-2');
        queryClient.setQueryData(systemsKey, [{ id: 'system-2' }]);
        queryClient.setQueryData(partsKey, [{ id: 'part-2' }]);

        fireEvent.click(await screen.findByRole('button', { name: 'Add System' }));
        fireEvent.change(screen.getByPlaceholderText('facilities.systemNamePlaceholder'), {
            target: { value: 'Emergency generator' },
        });
        const submit = screen.getByRole('button', { name: 'Add' });
        fireEvent.click(submit);

        await waitFor(() => expect(mockSystemsAPI.create).toHaveBeenCalled());
        expect(submit).toBeDisabled();

        resolveCreate({ success: true, data: {} });
        await waitFor(() => expect(submit).not.toBeInTheDocument());
        expect(queryClient.getQueryState(systemsKey)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(partsKey)?.isInvalidated).toBe(true);
    });

    it('extracts a safe string from the canonical system-create error envelope', async () => {
        mockSystemsAPI.create.mockRejectedValueOnce({
            response: {
                data: {
                    error: {
                        code: 'FACILITY_NOT_FOUND',
                        message: 'Facility is no longer active',
                    },
                },
            },
        });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'Add System' }));
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Must not exist' } });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Facility is no longer active',
        ));
        expect(mockToast.error).not.toHaveBeenCalledWith(expect.any(Object));
    });

    it('uses the localized system-create fallback when the server error is not a safe string', async () => {
        mockSystemsAPI.create.mockRejectedValueOnce({
            response: {
                data: {
                    error: {
                        code: 'BROKEN_ERROR',
                        message: { unsafe: true },
                    },
                },
            },
        });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'Add System' }));
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Must not exist' } });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'facilities.systemAddFailed',
        ));
    });

    it('keeps the part dialog and draft open, refetches, and retries with the refreshed version on conflict', async () => {
        const refreshedFacility = {
            ...facility,
            systems: [{
                ...facility.systems[0],
                parts: [{
                    ...facility.systems[0].parts[0],
                    version: 2,
                    name: 'Server-side edit',
                }],
            }],
        };
        mockFacilitiesAPI.getById
            .mockResolvedValueOnce({ data: facility })
            .mockResolvedValueOnce({ data: refreshedFacility });
        mockPartsAPI.update
            .mockRejectedValueOnce({
                response: {
                    status: 409,
                    data: {
                        error: {
                            code: 'OPTIMISTIC_LOCK',
                            message: 'unsafe raw server conflict',
                        },
                    },
                },
            })
            .mockResolvedValueOnce({
                success: true,
                data: { ...facility.systems[0].parts[0], version: 3, name: 'Local draft' },
            });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', {
            name: `Edit: ${facility.systems[0].parts[0].name}`,
        }));
        const nameInput = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Local draft' } });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'Part changed elsewhere. Latest data loaded; review and retry.',
        ));
        expect(mockToast.error).not.toHaveBeenCalledWith('unsafe raw server conflict');
        expect(mockFacilitiesAPI.getById).toHaveBeenCalledTimes(2);
        expect(nameInput).toHaveValue('Local draft');

        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenLastCalledWith(
            'part-1',
            expect.objectContaining({
                name: 'Local draft',
                expectedVersion: 2,
            }),
        ));
    });

    it('renders loading and no-data states without exposing stale hierarchy content', async () => {
        let resolveFacility!: (value: unknown) => void;
        mockFacilitiesAPI.getById.mockReturnValueOnce(new Promise((resolve) => {
            resolveFacility = resolve;
        }));
        const { container } = renderPage();

        expect(container.querySelectorAll('.skeleton')).toHaveLength(4);
        expect(screen.queryByRole('heading', { name: facility.name })).toBeNull();

        resolveFacility({ data: null });
        expect(await screen.findByText('facilities.loadDetailError')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Back to Facilities' }));
        expect(await screen.findByText('Facilities index')).toBeInTheDocument();
    });

    it('shows an empty hierarchy and hides management actions from a viewer', async () => {
        mockAuthState.user.role = 'VIEWER';
        mockFacilitiesAPI.getById.mockResolvedValueOnce({
            data: { ...facility, systems: [] },
        });

        renderPage();

        expect(await screen.findByText('facilities.noSystems')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Add System' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Print labels' })).toBeNull();
    });

    it('updates and deletes a system through explicit confirmation', async () => {
        renderPage();

        fireEvent.click(await screen.findByRole('button', {
            name: `Edit: ${facility.systems[0].name}`,
        }));
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Emergency power system' } });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockSystemsAPI.update).toHaveBeenCalledWith('system-1', {
            name: 'Emergency power system',
            description: undefined,
        }));
        await waitFor(() => expect(screen.queryByPlaceholderText('facilities.systemNamePlaceholder'))
            .not.toBeInTheDocument());

        fireEvent.click(screen.getByRole('button', {
            name: `Delete: ${facility.systems[0].name}`,
        }));
        const confirmDialog = await screen.findByRole('dialog', {
            name: 'facilities.deleteItemTitle',
        });
        fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete' }));

        await waitFor(() => expect(mockSystemsAPI.delete).toHaveBeenCalledWith('system-1'));
        await waitFor(() => expect(screen.queryByRole('dialog', {
            name: 'facilities.deleteItemTitle',
        })).not.toBeInTheDocument());
    });

    it('keeps system editing recoverable when update and delete requests fail', async () => {
        mockSystemsAPI.update.mockRejectedValueOnce({
            response: { data: { error: 'System update rejected' } },
        });
        mockSystemsAPI.delete.mockRejectedValueOnce(new Error('network down'));
        renderPage();

        fireEvent.click(await screen.findByRole('button', {
            name: `Edit: ${facility.systems[0].name}`,
        }));
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Rejected edit' } });
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('System update rejected'));
        expect(nameInput).toHaveValue('Rejected edit');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        fireEvent.click(screen.getByRole('button', {
            name: `Delete: ${facility.systems[0].name}`,
        }));
        fireEvent.click(within(await screen.findByRole('dialog', {
            name: 'facilities.deleteItemTitle',
        })).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'facilities.systemDeleteFailed',
        ));
        expect(screen.getByRole('dialog', {
            name: 'facilities.deleteItemTitle',
        })).toBeInTheDocument();
    });

    it('creates and deletes parts while preserving facility hierarchy scope', async () => {
        renderPage();

        fireEvent.click(await screen.findByRole('button', {
            name: `Add Part: ${facility.systems[0].name}`,
        }));
        const partName = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(partName, { target: { value: 'Emergency coolant pump' } });
        const partForm = partName.closest('form')!;
        fireEvent.change(partForm.querySelector('input[name="partNumber"]')!, {
            target: { value: '  EP-200  ' },
        });
        fireEvent.click(within(partForm).getByRole('checkbox', {
            name: 'runningHours.tracking',
        }));
        fireEvent.change(within(partForm).getByPlaceholderText('500'), {
            target: { value: '750' },
        });
        fireEvent.submit(partForm);

        await waitFor(() => expect(mockPartsAPI.create).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'Emergency coolant pump',
                partNumber: 'EP-200',
                systemId: 'system-1',
                runningHoursEnabled: true,
                maintenanceIntervalHours: 750,
            }),
        ));
        await waitFor(() => expect(screen.queryByPlaceholderText('facilities.partNamePlaceholder'))
            .not.toBeInTheDocument());

        const systemToggle = screen.getByRole('button', { expanded: false });
        fireEvent.click(systemToggle);
        fireEvent.click(screen.getByRole('button', {
            name: `Delete: ${facility.systems[0].parts[0].name}`,
        }));
        fireEvent.click(within(await screen.findByRole('dialog', {
            name: 'facilities.deleteItemTitle',
        })).getByRole('button', { name: 'Delete' }));

        await waitFor(() => expect(mockPartsAPI.delete).toHaveBeenCalledWith('part-1'));
    });

    it('surfaces part create, update, and delete failures without closing the active control', async () => {
        mockPartsAPI.create.mockRejectedValueOnce({
            response: { data: { error: 'Part create rejected' } },
        });
        mockPartsAPI.update.mockRejectedValueOnce({
            response: { data: { error: { message: 'Part update rejected' } } },
        });
        mockPartsAPI.delete.mockRejectedValueOnce(new Error('offline'));
        renderPage();

        fireEvent.click(await screen.findByRole('button', {
            name: `Add Part: ${facility.systems[0].name}`,
        }));
        let nameInput = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Rejected part' } });
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Part create rejected'));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        fireEvent.click(screen.getByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', {
            name: `Edit: ${facility.systems[0].parts[0].name}`,
        }));
        nameInput = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Rejected update' } });
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Part update rejected'));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        fireEvent.click(screen.getByRole('button', {
            name: `Delete: ${facility.systems[0].parts[0].name}`,
        }));
        fireEvent.click(within(await screen.findByRole('dialog', {
            name: 'facilities.deleteItemTitle',
        })).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(
            'facilities.partDeleteFailed',
        ));
    });

    it('validates and persists monotonic running hours with optional notes', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        const updateCounter = screen.getByRole('button', {
            name: `Update counter: ${facility.systems[0].parts[0].name}`,
        });

        fireEvent.click(updateCounter);
        let dialog = await screen.findByRole('dialog', { name: 'Update counter' });
        let reading = within(dialog).getByPlaceholderText('>= 120');
        fireEvent.change(reading, { target: { value: '-1' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        expect(mockToast.error).toHaveBeenLastCalledWith('runningHours.invalidValue');
        expect(mockRunningHoursAPI.update).not.toHaveBeenCalled();

        fireEvent.change(reading, { target: { value: '100' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        expect(mockToast.error).toHaveBeenLastCalledWith('runningHours.valueTooLow');

        fireEvent.change(reading, { target: { value: '150.5' } });
        fireEvent.change(within(dialog).getByPlaceholderText('runningHours.notePlaceholder'), {
            target: { value: 'Shift handover reading' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockRunningHoursAPI.update).toHaveBeenCalledWith(
            'part-1',
            150.5,
            'Shift handover reading',
        ));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update counter' }))
            .not.toBeInTheDocument());

        mockRunningHoursAPI.update.mockRejectedValueOnce({
            response: { data: { error: 'Counter locked' } },
        });
        fireEvent.click(updateCounter);
        dialog = await screen.findByRole('dialog', { name: 'Update counter' });
        reading = within(dialog).getByPlaceholderText('>= 120');
        fireEvent.change(reading, { target: { value: '160' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Counter locked'));
        expect(dialog).toBeInTheDocument();
    });

    it('opens and closes manual measurement and QR print workflows', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));

        const measurementButton = screen.getByRole('button', {
            name: `Add measurement: ${facility.systems[0].parts[0].name}`,
        });
        fireEvent.click(measurementButton);
        expect(await screen.findByText('measurement-form-part-1')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'measurement-success' }));
        await waitFor(() => expect(screen.queryByText('measurement-form-part-1'))
            .not.toBeInTheDocument());

        fireEvent.click(measurementButton);
        fireEvent.click(await screen.findByRole('button', { name: 'measurement-cancel' }));
        await waitFor(() => expect(screen.queryByText('measurement-form-part-1'))
            .not.toBeInTheDocument());

        fireEvent.click(screen.getByRole('button', { name: 'Print labels' }));
        expect(await screen.findByText('qr-print-facility-1')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'qr-print-close' }));
        await waitFor(() => expect(screen.queryByText('qr-print-facility-1'))
            .not.toBeInTheDocument());
    });

    it('keeps the SLA value unchanged and reports the canonical toggle error', async () => {
        mockFacilitiesAPI.setSlaModule.mockRejectedValueOnce({
            response: { data: { error: { message: 'SLA policy denied' } } },
        });
        renderPage();

        fireEvent.click(await screen.findByRole('switch', {
            name: 'facilities.slaModule',
        }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('SLA policy denied'));
        expect(mockFacilityState.setCurrentFacility).not.toHaveBeenCalled();
    });
});

const facilityOneItem = {
    id: 'item-1',
    name: 'Facility one spark plug',
    partNumber: 'SP-1',
    description: null,
    unit: 'pcs',
    currentStock: 9,
    minimumStock: 2,
    location: null,
    companyId: 'company-1',
    facilityId: 'facility-1',
    supplierId: null,
    supplier: null,
    supplierNameSnapshot: null,
    version: 1,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
};

const facilityTwoItem = {
    ...facilityOneItem,
    id: 'item-2',
    name: 'Facility two filter',
    partNumber: 'FL-2',
    facilityId: 'facility-2',
};

async function openBomModal() {
    const systemToggle = await screen.findByRole('button', { expanded: false });
    fireEvent.click(systemToggle);
    fireEvent.click(await screen.findByRole('button', {
        name: `Bill of materials: ${facility.systems[0].parts[0].name}`,
    }));
}

describe('FacilityDetail facility-scoped BOM inventory', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockFacilityState.currentFacility = { id: 'facility-1', name: 'Current facility', slaEnabled: false };
        mockFacilitiesAPI.getById.mockImplementation(async (facilityId: string) => ({
            data: { ...facility, id: facilityId },
        }));
        mockRunningHoursAPI.update.mockResolvedValue({ success: true, data: {} });
        mockBomAPI.getByPart.mockResolvedValue({ success: true, data: [] });
        mockBomAPI.create.mockResolvedValue({ success: true, data: {} });
        mockBomAPI.delete.mockResolvedValue({ success: true, data: {} });
        mockInventoryAPI.getAll.mockResolvedValue({ success: true, data: [] });
    });

    it('does not fetch inventory before the BOM opens and then sends the exact facility selector', async () => {
        renderPage();

        await screen.findByRole('heading', { name: facility.name });
        expect(mockInventoryAPI.getAll).not.toHaveBeenCalled();

        await openBomModal();

        await waitFor(() => expect(mockInventoryAPI.getAll).toHaveBeenCalledWith({
            facilityId: 'facility-1',
            limit: 500,
        }));
    });

    it('closes and resets the owned BOM scope before a route facility can load', async () => {
        const facilityTwo = {
            ...facility,
            id: 'facility-2',
            systems: [{
                ...facility.systems[0],
                id: 'system-2',
                name: 'Facility two system',
                parts: [{
                    ...facility.systems[0].parts[0],
                    id: 'part-2',
                    name: 'Facility two filter housing',
                }],
            }],
        };
        mockFacilitiesAPI.getById.mockImplementation(async (requestedFacilityId: string) => ({
            data: requestedFacilityId === 'facility-2' ? facilityTwo : facility,
        }));
        mockBomAPI.getByPart.mockImplementation(async (partId: string) => ({
            success: true,
            data: partId === 'part-1' ? [{
                id: 'bom-1',
                quantity: '1',
                notes: 'Old facility BOM evidence',
                partId: 'part-1',
                inventoryItemId: 'item-old-bom',
                inventoryItem: {
                    ...facilityOneItem,
                    id: 'item-old-bom',
                    name: 'Old BOM material',
                },
                companyId: 'company-1',
                createdAt: new Date(),
                updatedAt: new Date(),
            }] : [],
        }));
        mockInventoryAPI.getAll.mockImplementation(async ({ facilityId }: { facilityId: string }) => ({
            success: true,
            data: facilityId === 'facility-1' ? [facilityOneItem] : [facilityTwoItem],
        }));
        renderPage();
        await openBomModal();

        const selector = await screen.findByRole('combobox');
        await screen.findByRole('option', { name: /Facility one spark plug/ });
        fireEvent.change(selector, { target: { value: 'item-1' } });
        expect(selector).toHaveValue('item-1');
        expect(screen.getByText(/Old facility BOM evidence/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Switch facility' }));

        await waitFor(() => expect(mockFacilitiesAPI.getById).toHaveBeenCalledWith('facility-2'));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Bill of materials' }))
            .not.toBeInTheDocument());
        await waitFor(() => expect(screen.queryByText(/Old facility BOM evidence/))
            .not.toBeInTheDocument());
        expect(mockInventoryAPI.getAll).not.toHaveBeenCalledWith({
            facilityId: 'facility-2',
            limit: 500,
        });
        expect(mockBomAPI.create).not.toHaveBeenCalled();

        const newSystemToggle = await screen.findByRole('button', { expanded: false });
        fireEvent.click(newSystemToggle);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Bill of materials: Facility two filter housing',
        }));

        const newSelector = await screen.findByRole('combobox');
        expect(newSelector).toHaveValue('');
        await screen.findByRole('option', { name: /Facility two filter/ });
        fireEvent.change(newSelector, { target: { value: 'item-2' } });
        expect(newSelector).toHaveValue('item-2');
        fireEvent.click(screen.getByRole('button', { name: 'Add material' }));

        await waitFor(() => expect(mockBomAPI.create).toHaveBeenCalledWith('part-2', {
            inventoryItemId: 'item-2',
            quantity: '1',
            notes: undefined,
        }));
        expect(mockBomAPI.create).not.toHaveBeenCalledWith('part-1', expect.objectContaining({
            inventoryItemId: 'item-2',
        }));
    });

    it('keeps an empty or failed inventory response safe', async () => {
        mockInventoryAPI.getAll.mockRejectedValue(new Error('inventory unavailable'));
        renderPage();

        await openBomModal();

        await waitFor(() => expect(mockInventoryAPI.getAll).toHaveBeenCalledOnce());
        expect(screen.getByRole('combobox')).toHaveValue('');
        expect(screen.getAllByRole('option')).toHaveLength(1);
    });

    it('creates a BOM entry only from the current facility inventory response', async () => {
        mockInventoryAPI.getAll.mockResolvedValue({ success: true, data: [facilityOneItem] });
        renderPage();
        await openBomModal();

        fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'item-1' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add material' }));

        await waitFor(() => expect(mockBomAPI.create).toHaveBeenCalledWith('part-1', {
            inventoryItemId: 'item-1',
            quantity: '1',
            notes: undefined,
        }));
    });

    it('rejects invalid quantities and reports failed BOM creation safely', async () => {
        mockInventoryAPI.getAll.mockResolvedValue({ success: true, data: [facilityOneItem] });
        mockBomAPI.create.mockRejectedValueOnce({
            response: { data: { error: 'Material write denied' } },
        });
        renderPage();
        await openBomModal();

        const dialog = await screen.findByRole('dialog', { name: 'Bill of materials' });
        fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'item-1' } });
        const quantity = dialog.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
        fireEvent.change(quantity, { target: { value: '0' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add material' }));
        expect(mockToast.error).toHaveBeenLastCalledWith('bom.qtyMin');
        expect(mockBomAPI.create).not.toHaveBeenCalled();

        fireEvent.change(quantity, { target: { value: '2.5' } });
        fireEvent.change(within(dialog).getByPlaceholderText('common.optional'), {
            target: { value: 'Critical spare' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Add material' }));
        await waitFor(() => expect(mockBomAPI.create).toHaveBeenCalledWith('part-1', {
            inventoryItemId: 'item-1',
            quantity: '2.5',
            notes: 'Critical spare',
        }));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Material write denied'));
    });

    it('removes an existing BOM entry and leaves it actionable after an API failure', async () => {
        const bomEntry = {
            id: 'bom-1',
            quantity: '3',
            notes: 'On-board stock',
            partId: 'part-1',
            inventoryItemId: 'item-1',
            inventoryItem: { ...facilityOneItem, currentStock: 1 },
            companyId: 'company-1',
            createdAt: new Date(),
            updatedAt: new Date(),
        };
        mockBomAPI.getByPart.mockResolvedValue({ success: true, data: [bomEntry] });
        renderPage();
        await openBomModal();

        fireEvent.click(await screen.findByTitle('Remove'));
        await waitFor(() => expect(mockBomAPI.delete).toHaveBeenCalledWith('part-1', 'bom-1'));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('bom.removed'));

        mockBomAPI.delete.mockRejectedValueOnce({
            response: { data: { error: 'Material is in use' } },
        });
        fireEvent.click(screen.getByTitle('Remove'));
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Material is in use'));
    });
});
