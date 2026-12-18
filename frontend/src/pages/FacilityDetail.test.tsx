import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const {
    mockFacilitiesAPI,
    mockSystemsAPI,
    mockPartsAPI,
    mockInventoryAPI,
    mockBomAPI,
    mockRunningHoursAPI,
    mockAuthState,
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

const translations: Record<string, string> = {
    'common.edit': 'Edit',
    'common.delete': 'Delete',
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

vi.mock('../components/QRPrintSheet', () => ({
    default: ({ facilityId, onClose }: { facilityId: string; onClose: () => void }) => (
        <div data-testid="qr-print-sheet" data-facility-id={facilityId}>
            <button type="button" onClick={onClose}>Close sheet</button>
        </div>
    ),
}));

vi.mock('../components/facilities/EquipmentImportPanel', () => ({
    default: ({ facilityId, onImported }: { facilityId: string; onImported: () => void }) => (
        <button type="button" data-facility-id={facilityId} onClick={onImported}>Finish import</button>
    ),
}));

vi.mock('../components/facilities/EquipmentCopyPanel', () => ({
    default: ({ facilityId, onCopied }: { facilityId: string; onCopied: () => void }) => (
        <button type="button" data-facility-id={facilityId} onClick={onCopied}>Finish copy</button>
    ),
}));

import FacilityDetail from './FacilityDetail';
import { queryKeys } from '../services/queryKeys';
import { isModuleHidden } from '../config/capabilityRegistry';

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

function renderPage(path = '/facilities/facility-1') {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    const rendered = render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter
                initialEntries={[path]}
            >
                <Routes>
                    <Route path="/facilities/:id" element={<FacilityRoute />} />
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
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
        mockBomAPI.getByPart.mockResolvedValue({ success: true, data: [] });
        mockBomAPI.create.mockResolvedValue({ success: true, data: {} });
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
        expect(print).toHaveClass('!min-h-11');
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

        expect(screen.queryByRole('button', { name: `Add measurement: ${partName}` }) !== null)
            .toBe(!isModuleHidden('manual-measurements'));
        for (const name of [
            ...(isModuleHidden('manual-measurements') ? [] : [`Add measurement: ${partName}`]),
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

        // Inspection history entry points: the item, its system and the whole facility.
        const partHistory = screen.getByRole('link', { name: `maintenancePlan.history: ${partName}` });
        expect(partHistory).toHaveClass('min-h-11', 'min-w-11');
        expect(partHistory).toHaveAttribute('href', `/maintenance?view=history&partId=${encodeURIComponent(facility.systems[0].parts[0].id)}`);
        expect(screen.getByRole('link', { name: `equipmentHistory.systemButton: ${facility.systems[0].name}` }))
            .toHaveAttribute('href', `/maintenance?view=history&systemId=${encodeURIComponent(facility.systems[0].id)}`);
        expect(screen.getByRole('link', { name: 'equipmentHistory.facilityButton' }))
            .toHaveAttribute('href', `/maintenance?view=history&facilityId=${encodeURIComponent(facility.id)}`);
    });

    it('associates the running-hours fields and ties validation errors to the field (A11Y-02, UX-07)', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        const partName = facility.systems[0].parts[0].name;
        fireEvent.click(await screen.findByRole('button', { name: `Update counter: ${partName}` }));

        const dialog = await screen.findByRole('dialog');
        const reading = within(dialog).getByLabelText(/^runningHours\.newValueLabel/);
        expect(reading).toBeRequired();
        expect(reading).toHaveAttribute('inputmode', 'decimal');
        expect(within(dialog).getByLabelText('measurements.note')).toBeInTheDocument();
        expect(reading).not.toHaveAttribute('aria-invalid');

        fireEvent.change(reading, { target: { value: '5' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));

        const alert = await within(dialog).findByRole('alert');
        expect(reading).toHaveAttribute('aria-invalid', 'true');
        expect(reading).toHaveAccessibleDescription(alert.textContent ?? '');
        expect(mockRunningHoursAPI.update).not.toHaveBeenCalled();

        fireEvent.change(reading, { target: { value: '130' } });
        expect(within(dialog).queryByRole('alert')).toBeNull();
        expect(reading).not.toHaveAttribute('aria-invalid');
    });

    it('rejects a negative running-hours reading without calling the API', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(await screen.findByRole('button', { name: `Update counter: ${facility.systems[0].parts[0].name}` }));
        const dialog = await screen.findByRole('dialog');

        fireEvent.change(within(dialog).getByLabelText(/^runningHours\.newValueLabel/), { target: { value: '-3' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));

        expect(await within(dialog).findByRole('alert')).toHaveTextContent('runningHours.invalidValue');
        expect(mockRunningHoursAPI.update).not.toHaveBeenCalled();
    });

    it('submits a valid running-hours reading with its note and closes the dialog', async () => {
        mockRunningHoursAPI.update.mockResolvedValue({ success: true });
        const { queryClient } = renderPage();
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(await screen.findByRole('button', { name: `Update counter: ${facility.systems[0].parts[0].name}` }));
        const dialog = await screen.findByRole('dialog');

        fireEvent.change(within(dialog).getByLabelText(/^runningHours\.newValueLabel/), { target: { value: '130.5' } });
        fireEvent.change(within(dialog).getByLabelText('measurements.note'), { target: { value: 'Monthly reading' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));

        await waitFor(() => expect(mockRunningHoursAPI.update).toHaveBeenCalledWith('part-1', 130.5, 'Monthly reading', undefined));
        await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith('runningHours.updated'));
        expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.facilities.detail('facility-1') });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('asks before saving a counter that rises more than 24 hours per day since the last reading', async () => {
        mockRunningHoursAPI.update.mockResolvedValue({ success: true });
        Object.assign(mockRunningHoursAPI, {
            getHistory: vi.fn().mockResolvedValue({ data: [{ recordedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() }] }),
        });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(await screen.findByRole('button', { name: `Update counter: ${facility.systems[0].parts[0].name}` }));
        const dialog = await screen.findByRole('dialog');

        fireEvent.change(within(dialog).getByLabelText(/^runningHours\.newValueLabel/), { target: { value: '5000' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));

        fireEvent.click(await screen.findByRole('button', { name: 'runningHours.implausibleConfirm' }));
        await waitFor(() => expect(mockRunningHoursAPI.update).toHaveBeenCalledWith('part-1', 5000, undefined, undefined));
        expect(mockRunningHoursAPI.update).toHaveBeenCalledTimes(1);
        delete (mockRunningHoursAPI as { getHistory?: unknown }).getHistory;
    });

    it('opens the QR label sheet for the facility and closes it again', async () => {
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'Print labels' }));

        const dialog = await screen.findByRole('dialog', { name: 'qrPrint.title' });
        expect(within(dialog).getByTestId('qr-print-sheet')).toHaveAttribute('data-facility-id', 'facility-1');

        fireEvent.click(within(dialog).getByRole('button', { name: 'Close sheet' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it.each([
        ['equipmentImport.importButton', 'equipmentImport.importTitle', 'Finish import'],
        ['equipmentImport.copyButton', 'equipmentImport.copyTitle', 'Finish copy'],
    ])('opens %s for admins and refreshes the hierarchy when it finishes', async (button, title, finish) => {
        const { queryClient } = renderPage();
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

        fireEvent.click(await screen.findByRole('button', { name: button }));
        const dialog = await screen.findByRole('dialog', { name: title });
        fireEvent.click(within(dialog).getByRole('button', { name: finish }));

        expect(within(dialog).getByRole('button', { name: finish })).toHaveAttribute('data-facility-id', 'facility-1');
        expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.facilities.detail('facility-1') });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.parts.all });
    });

    it('hides equipment import and copy from roles that cannot manage the facility', async () => {
        mockAuthState.user.role = 'MANAGER';
        renderPage();

        await screen.findByRole('heading', { name: facility.name });
        expect(screen.queryByRole('button', { name: 'equipmentImport.importButton' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'equipmentImport.copyButton' })).not.toBeInTheDocument();
    });

    it('hides the QR label print action from roles that cannot manage the facility', async () => {
        mockAuthState.user.role = 'VIEWER';
        renderPage();

        await screen.findByRole('heading', { name: facility.name });
        expect(screen.queryByRole('button', { name: 'Print labels' })).not.toBeInTheDocument();
    });

    it('shows the SLA module toggle only for the authoritative configure capability', async () => {
        renderPage();

        if (isModuleHidden('sla')) {
            await screen.findByRole('heading', { name: facility.name });
            expect(screen.queryByRole('switch', { name: 'facilities.slaModule' })).toBeNull();
            return;
        }
        const toggle = await screen.findByRole('switch', { name: 'facilities.slaModule' });
        expect(toggle).toHaveAttribute('aria-checked', 'false');

        mockFacilitiesAPI.setSlaModule.mockResolvedValue({
            success: true,
            data: { id: facility.id, slaEnabled: true },
        });
        fireEvent.click(toggle);
        await waitFor(() => expect(mockFacilitiesAPI.setSlaModule).toHaveBeenCalledWith(facility.id, true));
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
        const submit = screen.getByRole('button', { name: 'common.update' });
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

    it('keeps a 0-hour warning at 0 when the item is edited for something else', async () => {
        const part = { ...facility.systems[0].parts[0], warningHoursBefore: 0, warningDaysBefore: 3 };
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [part] }] } });
        mockPartsAPI.update.mockResolvedValue({ success: true, data: { ...part, version: 2 } });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${part.name}` }));
        const nameInput = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: `${part.name} (renamed)` } });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledWith(
            'part-1',
            expect.objectContaining({ name: `${part.name} (renamed)`, warningHoursBefore: 0, warningDaysBefore: 3 }),
        ));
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
        const submit = screen.getByRole('button', { name: 'common.add' });
        fireEvent.click(submit);

        await waitFor(() => expect(mockSystemsAPI.create).toHaveBeenCalled());
        expect(submit).toBeDisabled();

        resolveCreate({ success: true, data: {} });
        await waitFor(() => expect(submit).not.toBeInTheDocument());
        expect(queryClient.getQueryState(systemsKey)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(partsKey)?.isInvalidated).toBe(true);
    });

    it('offers exactly the shared machine kinds, each named by its translation key, after a Not set choice', async () => {
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'Add System' }));
        const select = screen.getByRole('combobox', { name: 'facilities.systemKind' });
        const shared = readFileSync(join(__dirname, '../../../shared/types/index.ts'), 'utf8');
        const sharedKinds = [...shared.match(/SYSTEM_KINDS = \[([^\]]+)\]/)![1].matchAll(/'([a-z]+)'/g)].map((match) => match[1]);
        const options = within(select).getAllByRole('option');

        expect(sharedKinds).toHaveLength(19);
        expect(options.map((option) => option.textContent)).toEqual(['facilities.systemKindNone', ...sharedKinds.map((kind) => `systems.kind.${kind}`)]);
        expect(options.map((option) => (option as HTMLOptionElement).value)).toEqual(['', ...sharedKinds]);
        expect(select).toHaveValue('');
    });

    it('explains what the kind decides and refreshes the dashboard room once a system is saved', async () => {
        mockSystemsAPI.create.mockResolvedValue({ success: true, data: {} });
        const { queryClient } = renderPage();
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

        fireEvent.click(await screen.findByRole('button', { name: 'Add System' }));
        const select = screen.getByRole('combobox', { name: 'facilities.systemKind' });
        expect(select).toHaveAccessibleDescription('facilities.systemKindHelp');
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Boiler' } });
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.dashboard.room('facility-1') }));
    });

    it('sends the chosen kind when a system is added and null when none is chosen', async () => {
        mockSystemsAPI.create.mockResolvedValue({ success: true, data: {} });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: 'Add System' }));
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Fire pump' } });
        fireEvent.change(screen.getByRole('combobox', { name: 'facilities.systemKind' }), { target: { value: 'yangin' } });
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockSystemsAPI.create).toHaveBeenCalledWith({ name: 'Fire pump', description: undefined, kind: 'yangin', facilityId: 'facility-1' }));
        await waitFor(() => expect(screen.queryByPlaceholderText('facilities.systemNamePlaceholder')).not.toBeInTheDocument());

        fireEvent.click(screen.getByRole('button', { name: 'Add System' }));
        const secondName = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.change(secondName, { target: { value: 'Spare' } });
        fireEvent.submit(secondName.closest('form')!);
        await waitFor(() => expect(mockSystemsAPI.create).toHaveBeenLastCalledWith({ name: 'Spare', description: undefined, kind: null, facilityId: 'facility-1' }));
    });

    it('opens an edit with the stored kind selected and clears it with Not set', async () => {
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], kind: 'dizel' }] } });
        mockSystemsAPI.update.mockResolvedValue({ success: true, data: {} });
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: `Edit: ${facility.systems[0].name}` }));
        const select = screen.getByRole('combobox', { name: 'facilities.systemKind' });
        expect(select).toHaveValue('dizel');

        fireEvent.change(select, { target: { value: '' } });
        fireEvent.submit(select.closest('form')!);
        await waitFor(() => expect(mockSystemsAPI.update).toHaveBeenCalledWith('system-1', expect.objectContaining({ kind: null })));
    });

    it('starts a system without a kind as Not set', async () => {
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: `Edit: ${facility.systems[0].name}` }));
        expect(screen.getByRole('combobox', { name: 'facilities.systemKind' })).toHaveValue('');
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

    it('shows the message, never the error object, when deleting a system or adding a part fails', async () => {
        const envelope = (message: string) => ({ response: { data: { error: { code: 'SOME_RULE', message } } } });
        mockSystemsAPI.delete.mockRejectedValueOnce(envelope('System still has parts'));
        mockPartsAPI.create.mockRejectedValueOnce(envelope('Part number already used'));
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: `Delete: ${facility.systems[0].name}` }));
        const confirms = await screen.findAllByRole('button', { name: 'Delete' });
        fireEvent.click(confirms[confirms.length - 1]);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('System still has parts'));

        fireEvent.click(screen.getByRole('button', { name: `Add Part: ${facility.systems[0].name}` }));
        fireEvent.change(screen.getByPlaceholderText('facilities.partNamePlaceholder'), { target: { value: 'Fuel pump' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Part number already used'));
        expect(mockToast.error).not.toHaveBeenCalledWith(expect.any(Object));
    });

    it.each([
        ['while the dialog is open, only the dialog says it', false],
        ['when the dialog was closed during the save, a toast says it', true],
    ])('a package limit on adding a part: %s', async (_label, closeFirst) => {
        let rejectCreate!: (reason: unknown) => void;
        mockPartsAPI.create.mockReturnValue(new Promise((_resolve, reject) => { rejectCreate = reject; }));
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: `Add Part: ${facility.systems[0].name}` }));
        fireEvent.change(screen.getByPlaceholderText('facilities.partNamePlaceholder'), { target: { value: 'Fuel pump' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);
        await waitFor(() => expect(mockPartsAPI.create).toHaveBeenCalled());
        if (closeFirst) {
            fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
            await waitFor(() => expect(screen.queryByPlaceholderText('facilities.partNamePlaceholder')).not.toBeInTheDocument());
        }
        await act(async () => {
            rejectCreate({ response: { data: { error: { code: 'EQUIPMENT_LIMIT_REACHED', message: 'Equipment limit reached' } } } });
        });

        if (closeFirst) {
            await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Equipment limit reached'));
        } else {
            expect(await screen.findByText('Equipment limit reached')).toBeInTheDocument();
            expect(mockToast.error).not.toHaveBeenCalled();
        }
    });

    it('shows the message when updating a system or deleting a part fails', async () => {
        const envelope = (message: string) => ({ response: { data: { error: { code: 'SOME_RULE', message } } } });
        mockSystemsAPI.update.mockRejectedValueOnce(envelope('System name already used'));
        mockPartsAPI.delete.mockRejectedValueOnce(envelope('Part has open work orders'));
        renderPage();

        fireEvent.click(await screen.findByRole('button', { name: `Edit: ${facility.systems[0].name}` }));
        const nameInput = screen.getByPlaceholderText('facilities.systemNamePlaceholder');
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('System name already used'));

        fireEvent.click(screen.getByRole('button', { expanded: false }));
        fireEvent.click(await screen.findByRole('button', { name: `Delete: ${facility.systems[0].parts[0].name}` }));
        const confirms = await screen.findAllByRole('button', { name: 'Delete' });
        fireEvent.click(confirms[confirms.length - 1]);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Part has open work orders'));
        expect(mockToast.error).not.toHaveBeenCalledWith(expect.any(Object));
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
                    // Shape after services/client.ts normalizes the { error: { code, message } } envelope.
                    data: {
                        errorCode: 'OPTIMISTIC_LOCK',
                        error: 'unsafe raw server conflict',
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
        mockFacilitiesAPI.getById.mockImplementation(async (facilityId: string) => ({
            data: { ...facility, id: facilityId },
        }));
        mockBomAPI.getByPart.mockResolvedValue({ success: true, data: [] });
        mockBomAPI.create.mockResolvedValue({ success: true, data: {} });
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
});

describe('FacilityDetail part last maintenance (audit item 2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
        mockPartsAPI.create.mockResolvedValue({ success: true, data: {} });
        mockPartsAPI.update.mockResolvedValue({ success: true, data: {} });
    });

    it('sends the last maintenance date and counter of existing equipment on create', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: `Add Part: ${facility.systems[0].name}` }));
        fireEvent.change(screen.getByPlaceholderText('facilities.partNamePlaceholder'), { target: { value: 'Fuel pump' } });
        fireEvent.change(screen.getByLabelText('parts.lastMaintenanceDate'), { target: { value: '2026-09-10' } });
        fireEvent.click(screen.getByLabelText('runningHours.tracking'));
        fireEvent.change(await screen.findByLabelText('runningHours.currentCounter'), { target: { value: '4200' } });
        fireEvent.change(screen.getByLabelText('runningHours.lastMaintenanceHours'), { target: { value: '4000' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockPartsAPI.create).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Fuel pump',
            systemId: 'system-1',
            lastMaintenanceDate: '2026-09-10',
            lastMaintenanceHours: 4000,
        })));
    });

    it('omits an empty last maintenance date so the server counts from today', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { name: `Add Part: ${facility.systems[0].name}` }));
        fireEvent.change(screen.getByPlaceholderText('facilities.partNamePlaceholder'), { target: { value: 'Fuel pump' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockPartsAPI.create).toHaveBeenCalled());
        const payload = mockPartsAPI.create.mock.calls[0][0];
        expect(payload.lastMaintenanceDate).toBeUndefined();
        expect(payload.lastMaintenanceHours).toBeUndefined();
    });

    it('prefills the stored last maintenance date and only sends it when the admin changes it', async () => {
        const maintained = { ...facility.systems[0].parts[0], lastMaintenanceDate: '2026-08-01T00:00:00.000Z', lastMaintenanceHours: 100 };
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [maintained] }] } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${maintained.name}` }));

        const dateInput = screen.getByLabelText('parts.lastMaintenanceDate') as HTMLInputElement;
        expect(dateInput.value).toBe('2026-08-01');
        fireEvent.submit(dateInput.closest('form')!);
        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(1));
        expect(mockPartsAPI.update.mock.calls[0][1].lastMaintenanceDate).toBeUndefined();
        expect(mockPartsAPI.update.mock.calls[0][1].lastMaintenanceHours).toBeUndefined();
    });
});

describe('FacilityDetail running-hours counter changes (audit item 3)', () => {
    const part = facility.systems[0].parts[0];

    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
        mockPartsAPI.update.mockResolvedValue({ success: true, data: {} });
        mockRunningHoursAPI.update.mockResolvedValue({ success: true });
    });

    async function openCounterDialog() {
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(await screen.findByRole('button', { name: `Update counter: ${part.name}` }));
        return screen.findByRole('dialog');
    }

    it('shows the counter read-only in the part edit form and never sends it', async () => {
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${part.name}` }));

        expect(screen.queryByLabelText('runningHours.currentCounter')).not.toBeInTheDocument();
        expect(screen.getByText('runningHours.editCounterHint')).toBeInTheDocument();
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(1));
        expect(mockPartsAPI.update.mock.calls[0][1].currentRunningHours).toBeUndefined();
    });

    it('keeps the counter editable when tracking is switched on for an untracked part', async () => {
        const untracked = { ...part, runningHoursEnabled: false, currentRunningHours: 0, nextMaintenanceHours: null };
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [untracked] }] } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${part.name}` }));
        fireEvent.click(screen.getByLabelText('runningHours.tracking'));
        fireEvent.change(await screen.findByLabelText('runningHours.currentCounter'), { target: { value: '5000' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledWith('part-1', expect.objectContaining({
            runningHoursEnabled: true,
            currentRunningHours: 5000,
        })));
    });

    it('lets an admin lower the counter only after confirming it as a correction with a reason', async () => {
        renderPage();
        const dialog = await openCounterDialog();
        fireEvent.change(within(dialog).getByLabelText(/^runningHours.newValueLabel/), { target: { value: '100' } });

        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('runningHours.valueTooLow');

        fireEvent.click(within(dialog).getByLabelText('runningHours.correctionConfirm'));
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('runningHours.correctionReasonRequired');
        expect(mockRunningHoursAPI.update).not.toHaveBeenCalled();

        fireEvent.change(within(dialog).getByLabelText('measurements.note'), { target: { value: 'Typo: 1200 was entered as 120' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));
        await waitFor(() => expect(mockRunningHoursAPI.update).toHaveBeenCalledWith('part-1', 100, 'Typo: 1200 was entered as 120', { correction: true, expectedCurrent: 120 }));
    });

    it('does not offer the downward correction to a technician', async () => {
        mockAuthState.user.role = 'TECHNICIAN';
        renderPage();
        const dialog = await openCounterDialog();
        fireEvent.change(within(dialog).getByLabelText(/^runningHours.newValueLabel/), { target: { value: '100' } });

        expect(within(dialog).queryByLabelText('runningHours.correctionConfirm')).not.toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('runningHours.valueTooLow');
        expect(mockRunningHoursAPI.update).not.toHaveBeenCalled();
    });

    it('shows the server error message instead of an object when a reading fails', async () => {
        mockRunningHoursAPI.update.mockRejectedValue({ response: { data: { error: { code: 'RUNNING_HOURS_CONFLICT', message: 'Counter changed' } } } });
        renderPage();
        const dialog = await openCounterDialog();
        fireEvent.change(within(dialog).getByLabelText(/^runningHours.newValueLabel/), { target: { value: '200' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Counter changed'));
    });
});

describe('FacilityDetail QR scan landing (audit item 4)', () => {
    const part = facility.systems[0].parts[0];
    let scrollIntoView: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
        scrollIntoView = vi.fn();
        Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView'];
    });

    it('opens the system of a scanned part, marks the part and scrolls to it once', async () => {
        renderPage(`/facilities/facility-1?scan=part&scanId=${part.id}`);

        const toggle = await screen.findByRole('button', { expanded: true });
        expect(toggle).toHaveTextContent(facility.systems[0].name);
        const row = screen.getByText(part.name).closest('[aria-current="true"]');
        expect(row).not.toBeNull();
        expect(row).toHaveClass('ring-2');
        await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
        expect(scrollIntoView.mock.instances[0]).toBe(row);

        fireEvent.click(toggle);
        fireEvent.click(screen.getByRole('button', { expanded: false }));
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });

    it('marks a scanned system', async () => {
        renderPage('/facilities/facility-1?scan=system&scanId=system-1');

        await screen.findByRole('button', { expanded: true });
        const marked = document.querySelector('[aria-current="true"]');
        expect(marked).toHaveClass('ring-inset');
        expect(within(marked as HTMLElement).getByText(facility.systems[0].name)).toBeInTheDocument();
        await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    });

    it('leaves the page as it was for a facility scan or an unknown part', async () => {
        renderPage('/facilities/facility-1?scan=part&scanId=missing-part');

        await screen.findByRole('button', { expanded: false });
        expect(document.querySelector('[aria-current="true"]')).toBeNull();
        expect(scrollIntoView).not.toHaveBeenCalled();
    });
});

describe('FacilityDetail part update errors as services/client exposes them (review point 6)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockFacilitiesAPI.getById.mockResolvedValue({ data: facility });
    });

    it('shows the localized server message for a rule error instead of the generic failure', async () => {
        mockPartsAPI.update.mockRejectedValue({
            response: { status: 400, data: { errorCode: 'RUNNING_HOURS_USE_READING', error: 'Change the counter with Update Counter.' } },
        });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${facility.systems[0].parts[0].name}` }));
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Change the counter with Update Counter.'));
    });
});

describe('FacilityDetail counter correction conflict (review point 2)', () => {
    const part = facility.systems[0].parts[0];

    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
    });

    it('reloads the stored counter into the dialog when it moved before the correction', async () => {
        mockFacilitiesAPI.getById
            .mockResolvedValueOnce({ data: facility })
            .mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [{ ...part, currentRunningHours: 160 }] }] } });
        mockRunningHoursAPI.update.mockRejectedValue({
            response: { status: 409, data: { errorCode: 'RUNNING_HOURS_CONFLICT', error: 'The counter changed in the meantime.' } },
        });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(await screen.findByRole('button', { name: `Update counter: ${part.name}` }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText(/^runningHours.newValueLabel/), { target: { value: '100' } });
        fireEvent.click(within(dialog).getByLabelText('runningHours.correctionConfirm'));
        fireEvent.change(within(dialog).getByLabelText('measurements.note'), { target: { value: 'typo' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.update' }));

        expect(await within(dialog).findByRole('alert')).toHaveTextContent('The counter changed in the meantime.');
        expect(mockRunningHoursAPI.update).toHaveBeenCalledWith('part-1', 100, 'typo', { correction: true, expectedCurrent: 120 });
        await waitFor(() => expect(within(dialog).getByPlaceholderText('>= 160')).toBeInTheDocument());
        expect(within(dialog).getByLabelText('runningHours.correctionConfirm')).not.toBeChecked();
        expect(mockToast.error).not.toHaveBeenCalled();
    });
});

describe('FacilityDetail last maintenance after approved records (review point 3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockPartsAPI.update.mockResolvedValue({ success: true, data: {} });
    });

    it('shows last maintenance read-only with the records hint once an approved record exists', async () => {
        const recorded = { ...facility.systems[0].parts[0], lastMaintenanceDate: '2026-08-01T00:00:00.000Z', lastMaintenanceHours: 100, maintenanceRecords: [{ id: 'record-1' }] };
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [recorded] }] } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${recorded.name}` }));

        expect(screen.getByLabelText('parts.lastMaintenanceDate')).toHaveAttribute('readonly');
        expect(screen.getByLabelText('runningHours.lastMaintenanceHours')).toHaveAttribute('readonly');
        expect(screen.getByText('parts.lastMaintenanceFromRecords')).toBeInTheDocument();
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);
        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(1));
        expect(mockPartsAPI.update.mock.calls[0][1].lastMaintenanceDate).toBeUndefined();
    });
});

describe('FacilityDetail part form limits and clearing (review points 5 and 7)', () => {
    const part = facility.systems[0].parts[0];

    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
        mockPartsAPI.update.mockResolvedValue({ success: true, data: {} });
    });

    async function openEdit(edited: Record<string, unknown>) {
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [edited] }] } });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${part.name}` }));
    }

    it('limits the date to the server rule on the UTC day the field shows', async () => {
        await openEdit({ ...part });
        expect(screen.getByLabelText('parts.lastMaintenanceDate'))
            .toHaveAttribute('max', new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
    });

    it('sends null when a hand-entered date and counter are emptied', async () => {
        await openEdit({ ...part, lastMaintenanceDate: '2026-08-01T00:00:00.000Z', lastMaintenanceHours: 100 });
        fireEvent.change(screen.getByLabelText('parts.lastMaintenanceDate'), { target: { value: '' } });
        fireEvent.change(screen.getByLabelText('runningHours.lastMaintenanceHours'), { target: { value: '' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(1));
        expect(mockPartsAPI.update.mock.calls[0][1]).toMatchObject({ lastMaintenanceDate: null, lastMaintenanceHours: null });
    });

    it('sends a starting counter of 0 when tracking is switched on', async () => {
        await openEdit({ ...part, runningHoursEnabled: false, currentRunningHours: 0, nextMaintenanceHours: null });
        fireEvent.click(screen.getByLabelText('runningHours.tracking'));
        fireEvent.change(await screen.findByLabelText('runningHours.currentCounter'), { target: { value: '0' } });
        fireEvent.submit(screen.getByPlaceholderText('facilities.partNamePlaceholder').closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(1));
        expect(mockPartsAPI.update.mock.calls[0][1]).toMatchObject({ runningHoursEnabled: true, currentRunningHours: 0 });
    });
});

describe('FacilityDetail part retry after a 409 (review point A)', () => {
    const stored = { ...facility.systems[0].parts[0], version: 1, lastMaintenanceDate: '2026-06-01T00:00:00.000Z' };
    const withPart = (part: Record<string, unknown>) => ({ data: { ...facility, systems: [{ ...facility.systems[0], parts: [part] }] } });
    const conflict = { response: { status: 409, data: { errorCode: 'OPTIMISTIC_LOCK', error: 'Part changed; refresh and retry' } } };

    beforeEach(() => {
        vi.clearAllMocks();
        mockAuthState.user.role = 'ADMIN';
    });

    async function renameAndHitConflict(refreshed: Record<string, unknown>, editDate?: string) {
        mockFacilitiesAPI.getById.mockResolvedValueOnce(withPart(stored)).mockResolvedValue(withPart(refreshed));
        mockPartsAPI.update.mockRejectedValueOnce(conflict).mockResolvedValue({ success: true, data: {} });
        renderPage();
        fireEvent.click(await screen.findByRole('button', { expanded: false }));
        fireEvent.click(screen.getByRole('button', { name: `Edit: ${stored.name}` }));
        const nameInput = screen.getByPlaceholderText('facilities.partNamePlaceholder');
        fireEvent.change(nameInput, { target: { value: 'Renamed pump' } });
        if (editDate) fireEvent.change(screen.getByLabelText('parts.lastMaintenanceDate'), { target: { value: editDate } });
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Part changed elsewhere. Latest data loaded; review and retry.'));
        return nameInput;
    }

    it('takes the last maintenance an approval set meanwhile and can save again', async () => {
        const nameInput = await renameAndHitConflict({
            ...stored, version: 2, lastMaintenanceDate: '2026-11-20T00:00:00.000Z', maintenanceRecords: [{ id: 'record-1' }],
        });

        const dateInput = screen.getByLabelText('parts.lastMaintenanceDate');
        await waitFor(() => expect(dateInput).toHaveValue('2026-11-20'));
        expect(dateInput).toHaveAttribute('readonly');
        expect(nameInput).toHaveValue('Renamed pump');
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(2));
        const retry = mockPartsAPI.update.mock.calls[1][1];
        expect(retry).toMatchObject({ name: 'Renamed pump', expectedVersion: 2 });
        expect(retry.lastMaintenanceDate).toBeUndefined();
    });

    it('does not revert another admin last maintenance the user did not touch', async () => {
        const nameInput = await renameAndHitConflict({ ...stored, version: 2, lastMaintenanceDate: '2026-10-01T00:00:00.000Z' });
        await waitFor(() => expect(screen.getByLabelText('parts.lastMaintenanceDate')).toHaveValue('2026-10-01'));
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(2));
        expect(mockPartsAPI.update.mock.calls[1][1].lastMaintenanceDate).toBeUndefined();
    });

    it('shows and keeps the approved date when the user had typed one and a record landed meanwhile', async () => {
        const nameInput = await renameAndHitConflict({
            ...stored, version: 2, lastMaintenanceDate: '2026-11-20T00:00:00.000Z', maintenanceRecords: [{ id: 'record-1' }],
        }, '2026-10-01');

        const dateInput = screen.getByLabelText('parts.lastMaintenanceDate');
        await waitFor(() => expect(dateInput).toHaveValue('2026-11-20'));
        expect(dateInput).toHaveAttribute('readonly');
        expect(nameInput).toHaveValue('Renamed pump');
        fireEvent.submit(nameInput.closest('form')!);

        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(2));
        const retry = mockPartsAPI.update.mock.calls[1][1];
        expect(retry).toMatchObject({ name: 'Renamed pump', expectedVersion: 2 });
        expect(retry.lastMaintenanceDate).toBeUndefined();
        expect(retry.lastMaintenanceHours).toBeUndefined();
    });

    it('keeps the date the user typed through the refresh', async () => {
        const nameInput = await renameAndHitConflict({ ...stored, version: 2, lastMaintenanceDate: '2026-10-01T00:00:00.000Z' }, '2026-07-15');
        expect(screen.getByLabelText('parts.lastMaintenanceDate')).toHaveValue('2026-07-15');
        fireEvent.submit(nameInput.closest('form')!);
        await waitFor(() => expect(mockPartsAPI.update).toHaveBeenCalledTimes(2));
        expect(mockPartsAPI.update.mock.calls[1][1].lastMaintenanceDate).toBe('2026-07-15');
    });
});
