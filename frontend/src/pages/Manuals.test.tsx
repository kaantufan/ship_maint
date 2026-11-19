import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockManualsAPI, mockFacilitiesAPI, mockSystemsAPI, mockToast } = vi.hoisted(() => ({
    mockManualsAPI: {
        getAll: vi.fn(),
        upload: vi.fn(),
        delete: vi.fn(),
        openDownload: vi.fn(),
    },
    mockFacilitiesAPI: { getAll: vi.fn() },
    mockSystemsAPI: { getAll: vi.fn() },
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('../services/api', () => ({
    manualsAPI: mockManualsAPI,
    facilitiesAPI: mockFacilitiesAPI,
    systemsAPI: mockSystemsAPI,
}));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { item?: string }) => ({
            'manuals.download': 'Download',
            'common.downloadFailed': 'Download failed',
        } as Record<string, string>)[key] ?? (options?.item ? `${key}[${options.item}]` : key),
    }),
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Facility', system: 'System' }),
}));

import Manuals, { SUPPORTED_MANUAL_CATEGORIES } from './Manuals';
import { DownloadWindowBlockedError } from '../services/api/documents';
import { useFacilityStore } from '../store/facilityStore';

function renderManuals() {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false, gcTime: Infinity },
            mutations: { retry: false },
        },
    });
    return render(
        <QueryClientProvider client={client}>
            <Manuals />
        </QueryClientProvider>
    );
}

describe('Manuals downloads', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockFacilitiesAPI.getAll.mockResolvedValue({ data: [] });
        mockManualsAPI.getAll.mockResolvedValue({
            data: [{
                id: 'manual-1',
                title: 'Pump manual',
                fileName: 'pump.pdf',
                fileSize: 1024,
                category: 'TECHNICAL_MANUAL',
                malwareScanStatus: 'CLEAN',
                createdAt: '2026-07-11T10:00:00.000Z',
            }],
        });
        mockManualsAPI.openDownload.mockResolvedValue(undefined);
    });

    it('uses the authenticated popup flow instead of a direct download anchor', async () => {
        renderManuals();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        expect(mockManualsAPI.openDownload).toHaveBeenCalledWith('manual-1');
        expect(screen.queryByRole('link', { name: 'Download' })).not.toBeInTheDocument();
    });

    it('shows the translated error when preflight or popup creation fails', async () => {
        mockManualsAPI.openDownload.mockRejectedValue(new Error('blocked'));
        renderManuals();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('Download failed'));
    });

    it('shows a distinct message when the browser blocks the download window', async () => {
        mockManualsAPI.openDownload.mockRejectedValue(new DownloadWindowBlockedError());
        renderManuals();

        fireEvent.click(await screen.findByRole('button', { name: 'Download' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('common.downloadPopupBlocked'));
    });

    it.each(['PENDING', 'INFECTED'])('disables download while the scan status is %s', async (status) => {
        mockManualsAPI.getAll.mockResolvedValue({
            data: [{
                id: 'manual-2', title: 'Scan pending', fileName: 'a.pdf', fileSize: 10,
                category: 'GENERAL', malwareScanStatus: status, createdAt: '2026-07-11T10:00:00.000Z',
            }],
        });
        renderManuals();

        const button = await screen.findByRole('button', { name: 'Download' });
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('title', 'manuals.downloadBlocked');
        fireEvent.click(button);
        expect(mockManualsAPI.openDownload).not.toHaveBeenCalled();
    });

    it('rejects a file over the 10 MB server limit before uploading', async () => {
        renderManuals();
        fireEvent.click(await screen.findByRole('button', { name: 'manuals.upload' }));
        const input = document.querySelector('input[type="file"]') as HTMLInputElement;
        const big = new File(['x'], 'big.pdf', { type: 'application/pdf' });
        Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });

        fireEvent.change(input, { target: { files: [big] } });

        expect(mockToast.error).toHaveBeenCalledWith('manuals.fileTooLarge');
        expect(screen.queryByText('big.pdf')).not.toBeInTheDocument();
    });

    it('renders filter and upload category controls from the same typed registry', async () => {
        renderManuals();

        const filter = await screen.findByRole('combobox', {
            name: 'manuals.filterByCategory',
        });
        fireEvent.click(screen.getByRole('button', { name: 'manuals.upload' }));
        const upload = await screen.findByRole('combobox', {
            name: 'manuals.category',
        });
        const supportedValues = SUPPORTED_MANUAL_CATEGORIES.map(
            (category) => category.value,
        );
        const filterValues = within(filter).getAllByRole('option')
            .map((option) => (option as HTMLOptionElement).value)
            .filter(Boolean);
        const uploadValues = within(upload).getAllByRole('option')
            .map((option) => (option as HTMLOptionElement).value);

        expect(filterValues).toEqual(supportedValues);
        expect(uploadValues).toEqual(supportedValues);
        expect(filterValues.filter((value) => value === 'TECHNICAL_MANUAL')).toHaveLength(1);
        expect(uploadValues.filter((value) => value === 'TECHNICAL_MANUAL')).toHaveLength(1);
    });

    describe('upload form facility and system pickers', () => {
        const selectNamed = (name: string) => document.querySelector(`select[name="${name}"]`) as HTMLSelectElement;

        beforeEach(() => {
            mockFacilitiesAPI.getAll.mockResolvedValue({
                data: [{ id: 'facility-1', name: 'Main plant' }, { id: 'facility-2', name: 'Annex' }],
            });
            mockSystemsAPI.getAll.mockImplementation(async (facilityId: string) => ({
                data: facilityId === 'facility-1'
                    ? [{ id: 'system-1', name: 'Cooling loop' }]
                    : [{ id: 'system-2', name: 'Boiler' }],
            }));
        });

        async function openUploadModal() {
            renderManuals();
            fireEvent.click(await screen.findByRole('button', { name: 'manuals.upload' }));
            await waitFor(() => expect(within(selectNamed('facilityId')).getByText('Main plant')).toBeInTheDocument());
        }

        it('defaults the upload facility to the facility being worked in', async () => {
            useFacilityStore.setState({ currentFacilityId: 'facility-2', currentFacility: null });
            try {
                await openUploadModal();
                await waitFor(() => expect(selectNamed('facilityId').value).toBe('facility-2'));
                expect(screen.queryByText('manuals.aiNeedsFacility')).not.toBeInTheDocument();
            } finally {
                useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
            }
        });

        it('warns that a manual without a facility is stored but not AI-searchable', async () => {
            await openUploadModal();
            expect(screen.getByText('manuals.aiNeedsFacility')).toBeInTheDocument();
        });

        it('loads the selected facility systems into the System select and clears a stale choice', async () => {
            await openUploadModal();
            const systemSelect = selectNamed('systemId');
            expect(systemSelect).toBeDisabled();
            expect(mockSystemsAPI.getAll).not.toHaveBeenCalled();

            fireEvent.change(selectNamed('facilityId'), { target: { value: 'facility-1' } });
            await waitFor(() => expect(within(systemSelect).getByText('Cooling loop')).toBeInTheDocument());
            expect(mockSystemsAPI.getAll).toHaveBeenCalledWith('facility-1');
            expect(systemSelect).toBeEnabled();

            fireEvent.change(systemSelect, { target: { value: 'system-1' } });
            expect(systemSelect.value).toBe('system-1');
            fireEvent.change(selectNamed('facilityId'), { target: { value: 'facility-2' } });
            await waitFor(() => expect(within(systemSelect).getByText('Boiler')).toBeInTheDocument());
            expect(within(systemSelect).queryByText('Cooling loop')).not.toBeInTheDocument();
            expect(systemSelect.value).toBe('');
        });

        it('words the general option and the hint without duplicated or uninterpolated text', async () => {
            await openUploadModal();

            expect(within(selectNamed('facilityId')).getAllByRole('option')[0])
                .toHaveTextContent('manuals.general (manuals.notTied)');
            expect(screen.getByText('manuals.selectFirst[facility]')).toBeInTheDocument();
            expect(document.body.textContent).not.toContain('{{item}}');

            fireEvent.change(selectNamed('facilityId'), { target: { value: 'facility-1' } });
            await waitFor(() => expect(screen.queryByText('manuals.selectFirst[facility]')).not.toBeInTheDocument());
        });
    });
});
