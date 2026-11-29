import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { mockApi, mockFacilitiesAPI } = vi.hoisted(() => ({
    mockApi: { preview: vi.fn(), import: vi.fn(), copyPreview: vi.fn(), copy: vi.fn() },
    mockFacilitiesAPI: { getAll: vi.fn() },
}));

vi.mock('../../services/api/equipmentImport', () => ({ equipmentImportAPI: mockApi }));
vi.mock('../../services/api', () => ({ facilitiesAPI: mockFacilitiesAPI }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
        i18n: { language: 'tr', exists: (key: string) => key === 'equipmentImport.errors.SAME_FACILITY' },
    }),
}));

import EquipmentCopyPanel from './EquipmentCopyPanel';

const summary = (duplicates = 0) => ({
    rows: 3 + duplicates, ok: 3, duplicates, errors: 0, newSystems: 2,
    ifSkip: { parts: 3, systems: 2, trackingOff: 2 },
    ifImport: { parts: 3 + duplicates, systems: 2, trackingOff: 2 },
});

// Waits for the facility list so the option exists before it is chosen.
async function chooseSource(value = 'facility-2') {
    await screen.findByRole('option', { name: 'Sister vessel' });
    fireEvent.change(screen.getByLabelText('equipmentImport.copySource'), { target: { value } });
}

function renderPanel() {
    const onCopied = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={queryClient}>
            <EquipmentCopyPanel facilityId="facility-1" onCopied={onCopied} />
        </QueryClientProvider>,
    );
    return { onCopied };
}

beforeEach(() => {
    vi.clearAllMocks();
    mockFacilitiesAPI.getAll.mockResolvedValue({ data: [{ id: 'facility-1', name: 'This vessel' }, { id: 'facility-2', name: 'Sister vessel' }] });
    mockApi.copyPreview.mockResolvedValue({ summary: summary() });
});

describe('EquipmentCopyPanel', () => {
    it('offers the other facilities, previews the copy and copies it once confirmed', async () => {
        mockApi.copy.mockResolvedValue({ partsCreated: 3, systemsCreated: 2, systemsUsed: 2, duplicatesSkipped: 0, duplicatesImported: 0, errorRows: 0, trackingOff: 2, replayed: false });
        const { onCopied } = renderPanel();

        const select = await screen.findByLabelText('equipmentImport.copySource');
        await screen.findByRole('option', { name: 'Sister vessel' });
        expect(screen.queryByRole('option', { name: 'This vessel' })).not.toBeInTheDocument();

        fireEvent.change(select, { target: { value: 'facility-2' } });
        expect(await screen.findByText(/equipmentImport\.willCreate/)).toHaveTextContent('"parts":3');
        expect(mockApi.copyPreview).toHaveBeenCalledWith('facility-1', 'facility-2');
        expect(screen.queryByText('equipmentImport.duplicatesLabel')).not.toBeInTheDocument();
        expect(screen.getByText(/equipmentImport\.copyTrackingOffPreview/)).toHaveTextContent('"machines":2');

        fireEvent.click(screen.getByRole('button', { name: 'equipmentImport.confirmCopy {"parts":3}' }));
        expect(await screen.findByRole('status')).toHaveTextContent('equipmentImport.result');
        expect(screen.getByRole('status')).toHaveTextContent('equipmentImport.copyTrackingOffResult {"machines":2}');
        expect(mockApi.copy).toHaveBeenCalledWith('facility-1', {
            sourceFacilityId: 'facility-2', duplicates: 'skip', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        });
        expect(onCopied).toHaveBeenCalledTimes(1);
    });

    it('lets the user import duplicates too', async () => {
        mockApi.copyPreview.mockResolvedValue({ summary: summary(2) });
        renderPanel();
        await chooseSource();

        fireEvent.click(await screen.findByLabelText('equipmentImport.duplicatesImport'));
        expect(screen.getByRole('button', { name: 'equipmentImport.confirmCopy {"parts":5}' })).toBeInTheDocument();
    });

    it('shows a translated error and keeps the choice open after a failed copy', async () => {
        mockApi.copy.mockRejectedValue({ response: { data: { error: { code: 'SAME_FACILITY', message: 'x' } } } });
        renderPanel();
        await chooseSource();
        fireEvent.click(await screen.findByRole('button', { name: /equipmentImport\.confirmCopy/ }));

        expect(await screen.findByRole('alert')).toHaveTextContent('equipmentImport.errors.SAME_FACILITY');
        expect(screen.getByRole('button', { name: /equipmentImport\.confirmCopy/ })).toBeEnabled();
    });

    it('asks to choose the source again when the operation id was already used for another choice', async () => {
        mockApi.copy.mockRejectedValue({ response: { data: { error: { code: 'OPERATION_REUSED', message: 'reused' } } } });
        renderPanel();
        await chooseSource();
        fireEvent.click(await screen.findByRole('button', { name: /equipmentImport\.confirmCopy/ }));

        expect(await screen.findByRole('alert')).toBeInTheDocument();
        expect(screen.getByLabelText('equipmentImport.copySource')).toHaveValue('');
        expect(screen.queryByRole('button', { name: /equipmentImport\.confirmCopy/ })).not.toBeInTheDocument();
    });

    it('shows a failed preview and clears it when the selection is reset', async () => {
        mockApi.copyPreview.mockRejectedValueOnce(new Error('Network Error'));
        renderPanel();
        await chooseSource();
        expect(await screen.findByRole('alert')).toHaveTextContent('equipmentImport.errors.generic');

        await chooseSource('');
        await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
        expect(mockApi.copyPreview).toHaveBeenCalledTimes(1);
    });

    it('says nothing would be copied when every part is already there', async () => {
        mockApi.copyPreview.mockResolvedValue({ summary: { ...summary(3), ok: 0, ifSkip: { parts: 0, systems: 0 } } });
        renderPanel();
        await chooseSource();
        expect(await screen.findByText('equipmentImport.nothingToImport')).toBeInTheDocument();
    });

    it('explains when there is no other facility', async () => {
        mockFacilitiesAPI.getAll.mockResolvedValue({ data: [{ id: 'facility-1', name: 'This vessel' }] });
        renderPanel();
        expect(await screen.findByText('equipmentImport.copyNoSources')).toBeInTheDocument();
    });
});
