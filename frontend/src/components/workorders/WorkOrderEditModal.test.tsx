import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    update: vi.fn(),
    getSystems: vi.fn(),
    getParts: vi.fn(),
    toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../../services/api', () => ({
    workOrdersAPI: { update: mocks.update },
    systemsAPI: { getByFacility: mocks.getSystems },
    partsAPI: { getBySystem: mocks.getParts },
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('../../hooks/useTerminology', () => ({ useTerminology: () => ({ system: 'System', part: 'Part' }) }));

import WorkOrderEditModal from './WorkOrderEditModal';

const workOrder: Parameters<typeof WorkOrderEditModal>[0]['workOrder'] = {
    id: 'wo-1',
    version: 3,
    title: 'Inspect pump',
    description: null,
    priority: 'MEDIUM',
    dueDate: '2026-12-01T00:00:00.000Z',
    facilityId: 'facility-1',
    systemId: 'system-1',
    partId: 'part-1',
};

function renderModal(overrides: Partial<typeof workOrder> = {}) {
    const onClose = vi.fn();
    const onSaved = vi.fn().mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <WorkOrderEditModal isOpen onClose={onClose} workOrder={{ ...workOrder, ...overrides }} onSaved={onSaved} />
        </QueryClientProvider>,
    );
    return { onClose, onSaved };
}

describe('WorkOrderEditModal', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getSystems.mockResolvedValue({ data: [{ id: 'system-1', name: 'Cooling' }, { id: 'system-2', name: 'Fuel' }] });
        mocks.getParts.mockImplementation(async (systemId: string) => ({
            data: systemId === 'system-1' ? [{ id: 'part-1', name: 'Pump' }] : [{ id: 'part-2', name: 'Filter' }],
        }));
        mocks.update.mockResolvedValue({ data: {} });
    });

    it('prefills the current values and sends only the changed fields with the version', async () => {
        const { onClose, onSaved } = renderModal();
        expect(screen.getByLabelText(/workOrders.workOrderTitle/)).toHaveValue('Inspect pump');
        expect(screen.getByLabelText('workOrders.dueDate')).toHaveValue('2026-12-01');
        await screen.findByRole('option', { name: 'Pump' });

        fireEvent.change(screen.getByLabelText(/workOrders.workOrderTitle/), { target: { value: '  Inspect pump seal ' } });
        fireEvent.change(screen.getByLabelText('workOrders.priority'), { target: { value: 'HIGH' } });
        fireEvent.change(screen.getByLabelText('workOrders.dueDate'), { target: { value: '' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('wo-1', {
            version: 3, title: 'Inspect pump seal', priority: 'HIGH', dueDate: null,
        }));
        expect(mocks.toast.success).toHaveBeenCalledWith('workOrders.edit.saved');
        expect(onClose).toHaveBeenCalled();
        expect(onSaved).toHaveBeenCalled();
    });

    it('clears the part when the system changes and saves the new equipment', async () => {
        renderModal();
        await screen.findByRole('option', { name: 'Fuel' });
        fireEvent.change(screen.getByLabelText('System'), { target: { value: 'system-2' } });
        expect(screen.getByLabelText('Part')).toHaveValue('');
        await screen.findByRole('option', { name: 'Filter' });
        fireEvent.change(screen.getByLabelText('Part'), { target: { value: 'part-2' } });
        fireEvent.change(screen.getByLabelText('common.description'), { target: { value: 'Leaking' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('wo-1', {
            version: 3, description: 'Leaking', systemId: 'system-2', partId: 'part-2',
        }));
    });

    it('closes without a request when nothing changed', async () => {
        const { onClose } = renderModal({ dueDate: null, systemId: null, partId: null });
        expect(screen.getByLabelText('Part')).toBeDisabled();
        await screen.findByRole('option', { name: 'Cooling' });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('blocks saving an empty title', async () => {
        renderModal({ facilityId: null });
        expect(screen.queryByLabelText('System')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/workOrders.workOrderTitle/), { target: { value: '   ' } });
        expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();
    });

    it('saves against the version and values it opened with, even if the record refetches meanwhile', async () => {
        const onClose = vi.fn();
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const view = (wo: typeof workOrder) => (
            <QueryClientProvider client={client}>
                <WorkOrderEditModal isOpen onClose={onClose} workOrder={wo} onSaved={vi.fn()} />
            </QueryClientProvider>
        );
        const { rerender } = render(view(workOrder));
        await screen.findByRole('option', { name: 'Pump' });
        fireEvent.change(screen.getByLabelText('common.description'), { target: { value: 'Mine' } });
        // Another user renamed it; the detail query refetched on window focus.
        rerender(view({ ...workOrder, version: 4, title: 'Renamed by B' }));
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('wo-1', { version: 3, description: 'Mine' }));
    });

    it('keeps the typed text after a conflict, refreshes untouched fields and retries on the new version', async () => {
        mocks.update.mockRejectedValueOnce({ response: { status: 409 } }).mockResolvedValueOnce({ data: {} });
        const onClose = vi.fn();
        const onSaved = vi.fn().mockResolvedValue(undefined);
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const view = (wo: typeof workOrder) => (
            <QueryClientProvider client={client}>
                <WorkOrderEditModal isOpen onClose={onClose} workOrder={wo} onSaved={onSaved} />
            </QueryClientProvider>
        );
        const { rerender } = render(view(workOrder));
        await screen.findByRole('option', { name: 'Pump' });
        fireEvent.change(screen.getByLabelText('common.description'), { target: { value: 'Mine' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('workOrders.editNotices.conflict');
        expect(onSaved).toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        rerender(view({ ...workOrder, version: 4, title: 'Renamed by B' }));

        await waitFor(() => expect(screen.getByLabelText(/workOrders.workOrderTitle/)).toHaveValue('Renamed by B'));
        expect(screen.getByLabelText('common.description')).toHaveValue('Mine');
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith('wo-1', { version: 4, description: 'Mine' }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('shows the system and part of a planned order read-only with a hint', async () => {
        renderModal({ type: 'PLANNED' });
        await screen.findByRole('option', { name: 'Pump' });
        expect(screen.getByLabelText('System')).toBeDisabled();
        expect(screen.getByLabelText('Part')).toBeDisabled();
        expect(screen.getByText('workOrders.editNotices.plannedEquipmentLocked')).toBeInTheDocument();
        expect(screen.getByLabelText('workOrders.priority')).not.toBeDisabled();
    });

    it('shows the server message when the update is rejected', async () => {
        mocks.update.mockRejectedValue({ response: { status: 400, data: { error: 'Part must belong to the selected facility' } } });
        const { onClose } = renderModal();
        fireEvent.change(screen.getByLabelText('workOrders.priority'), { target: { value: 'LOW' } });
        await screen.findByRole('option', { name: 'Pump' });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Part must belong to the selected facility'));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'common.save' })).not.toBeDisabled();
    });
});
