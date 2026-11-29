import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRunningHoursAPI, mockFacilitiesAPI, mockNavigate } = vi.hoisted(() => ({
    mockRunningHoursAPI: { getOverview: vi.fn(), bulkUpdate: vi.fn() },
    mockFacilitiesAPI: { getById: vi.fn() },
    mockNavigate: vi.fn(),
}));

vi.mock('../services/api', () => ({
    runningHoursAPI: mockRunningHoursAPI,
    facilitiesAPI: mockFacilitiesAPI,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (
            options && typeof options === 'object' && Object.keys(options).length > 0
                ? `${key}:${JSON.stringify(options)}`
                : key
        ),
    }),
}));
vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => mockNavigate,
}));
vi.mock('../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Vessel', part: 'Equipment' }),
}));

import RunningHoursEntry from './RunningHoursEntry';

const rows = [
    {
        id: 'engine', name: 'Main engine', partNumber: 'ME-1', systemId: 's1', systemName: 'Propulsion',
        currentRunningHours: 1450, nextMaintenanceHours: 1500, warningHoursBefore: 50, hoursRemaining: 50,
        lastReadingAt: '2026-11-20T08:00:00.000Z',
    },
    {
        id: 'genset', name: 'Generator', partNumber: null, systemId: 's2', systemName: 'Power',
        currentRunningHours: 900, nextMaintenanceHours: 880, warningHoursBefore: 50, hoursRemaining: -20,
        lastReadingAt: null,
    },
    {
        id: 'pump', name: 'Bilge pump', partNumber: null, systemId: 's2', systemName: 'Power',
        currentRunningHours: 10, nextMaintenanceHours: null, warningHoursBefore: 50, hoursRemaining: null,
        lastReadingAt: null,
    },
];

function renderPage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/facilities/fac-1/running-hours']}>
                <Routes>
                    <Route path="/facilities/:id/running-hours" element={<RunningHoursEntry />} />
                </Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

const input = (name: string) => screen.getByLabelText(`runningHours.newValueLabel: ${name}`);

describe('RunningHoursEntry', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockFacilitiesAPI.getById.mockResolvedValue({ data: { id: 'fac-1', name: 'MV One' } });
        mockRunningHoursAPI.getOverview.mockResolvedValue({ data: rows });
    });

    it('lists every tracked part with its counter and hours left or overdue', async () => {
        renderPage();

        expect(await screen.findByText('Main engine')).toBeInTheDocument();
        expect(await screen.findByText('MV One')).toBeInTheDocument();
        expect(mockRunningHoursAPI.getOverview).toHaveBeenCalledWith('fac-1');
        expect(screen.getByText('runningHours.hoursLeft:{"hours":50}')).toBeInTheDocument();
        expect(screen.getByText('runningHours.hoursOverdue:{"hours":20}')).toBeInTheDocument();
    });

    it('saves several readings at once and shows each row result and what became due', async () => {
        mockRunningHoursAPI.bulkUpdate.mockResolvedValue({
            data: {
                results: [
                    { partId: 'engine', ok: true, reading: 1490, hoursRemaining: 10, due: true, workOrder: { id: 'wo-9', workOrderNumber: 'WO-9' } },
                    { partId: 'genset', ok: false, code: 'RUNNING_HOURS_CONFLICT', message: 'changed' },
                ],
            },
        });
        renderPage();
        await screen.findByText('Main engine');

        fireEvent.change(input('Main engine'), { target: { value: '1490' } });
        fireEvent.change(input('Generator'), { target: { value: '950' } });
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        await waitFor(() => expect(mockRunningHoursAPI.bulkUpdate).toHaveBeenCalledWith('fac-1', [
            { partId: 'engine', reading: 1490 },
            { partId: 'genset', reading: 950 },
        ]));
        expect(await screen.findByText('runningHours.bulkSummary:{"saved":1,"failed":1}')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'runningHours.bulkWorkOrderOpened:{"number":"WO-9"}' }))
            .toHaveAttribute('href', '/work-orders/wo-9');
        expect(screen.getByText('runningHours.bulkRowSaved')).toBeInTheDocument();
        expect(screen.getByText('runningHours.bulkRowChanged')).toBeInTheDocument();
        expect(input('Main engine')).toHaveValue(null);
        expect(input('Generator')).toHaveValue(950);
    });

    it('keeps a value below the counter on the screen instead of sending it', async () => {
        mockRunningHoursAPI.bulkUpdate.mockResolvedValue({ data: { results: [] } });
        renderPage();
        await screen.findByText('Main engine');

        fireEvent.change(input('Main engine'), { target: { value: '100' } });
        fireEvent.change(input('Bilge pump'), { target: { value: '12' } });
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        await waitFor(() => expect(mockRunningHoursAPI.bulkUpdate).toHaveBeenCalledWith('fac-1', [{ partId: 'pump', reading: 12 }]));
        expect(screen.getByText('runningHours.valueTooLow:{"current":1450}')).toBeInTheDocument();
    });

    it('says when nothing was typed, and shows an invalid value without saving', async () => {
        renderPage();
        await screen.findByText('Main engine');

        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('runningHours.bulkNothingToSave');

        fireEvent.change(input('Generator'), { target: { value: '-5' } });
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));
        expect(await screen.findByText('runningHours.invalidValue')).toBeInTheDocument();
        expect(mockRunningHoursAPI.bulkUpdate).not.toHaveBeenCalled();
    });

    it('reports a failed request as a whole', async () => {
        mockRunningHoursAPI.bulkUpdate.mockRejectedValue(new Error('offline'));
        renderPage();
        await screen.findByText('Main engine');

        fireEvent.change(input('Main engine'), { target: { value: '1460' } });
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('runningHours.updateFailed');
    });

    it('shows an empty state, a load error with retry, and goes back to the facility', async () => {
        mockRunningHoursAPI.getOverview.mockResolvedValueOnce({ data: [] });
        const { unmount } = renderPage();
        expect(await screen.findByText('runningHours.bulkEmpty')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
        expect(mockNavigate).toHaveBeenCalledWith('/facilities/fac-1');
        unmount();

        mockRunningHoursAPI.getOverview.mockRejectedValueOnce(new Error('down'));
        renderPage();
        expect(await screen.findByText('runningHours.bulkLoadFailed')).toBeInTheDocument();
        mockRunningHoursAPI.getOverview.mockResolvedValueOnce({ data: rows });
        fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
        expect(await screen.findByText('Main engine')).toBeInTheDocument();
    });

    it('sends many rows in chunks of 25 and never sends a saved row again after a failed chunk', async () => {
        const many = Array.from({ length: 30 }, (_, i) => ({
            id: `p${i}`, name: `Machine ${i}`, partNumber: null, systemId: 's1', systemName: 'Power',
            currentRunningHours: 100, nextMaintenanceHours: null, warningHoursBefore: 50, hoursRemaining: null, lastReadingAt: null,
        }));
        mockRunningHoursAPI.getOverview.mockResolvedValue({ data: many });
        const ok = (chunk: Array<{ partId: string; reading: number }>) => ({
            data: { results: chunk.map(({ partId, reading }) => ({ partId, ok: true, reading, hoursRemaining: null, due: false, workOrder: null })) },
        });
        mockRunningHoursAPI.bulkUpdate
            .mockImplementationOnce(async (_facility: string, chunk: Array<{ partId: string; reading: number }>) => ok(chunk))
            .mockRejectedValueOnce(new Error('timeout'));
        renderPage();
        await screen.findByText('Machine 0');
        for (const row of many) fireEvent.change(input(row.name), { target: { value: '110' } });

        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('runningHours.updateFailed');
        expect(mockRunningHoursAPI.bulkUpdate.mock.calls[0][1]).toHaveLength(25);
        expect(mockRunningHoursAPI.bulkUpdate.mock.calls[1][1]).toHaveLength(5);
        expect(input('Machine 0')).toHaveValue(null);

        mockRunningHoursAPI.bulkUpdate.mockImplementationOnce(async (_facility: string, chunk: Array<{ partId: string; reading: number }>) => ok(chunk));
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        await waitFor(() => expect(mockRunningHoursAPI.bulkUpdate).toHaveBeenCalledTimes(3));
        expect(mockRunningHoursAPI.bulkUpdate.mock.calls[2][1].map((row: { partId: string }) => row.partId))
            .toEqual(['p25', 'p26', 'p27', 'p28', 'p29']);
    });

    it('asks before saving a counter that rises more than 24 hours per day since the last reading', async () => {
        mockRunningHoursAPI.bulkUpdate.mockResolvedValue({ data: { results: [] } });
        renderPage();
        await screen.findByText('Main engine');

        fireEvent.change(input('Main engine'), { target: { value: '14500' } });
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        expect(await screen.findByText('runningHours.implausibleMessage:{"parts":"Main engine"}')).toBeInTheDocument();
        expect(mockRunningHoursAPI.bulkUpdate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        expect(mockRunningHoursAPI.bulkUpdate).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));
        fireEvent.click(await screen.findByRole('button', { name: 'runningHours.implausibleConfirm' }));
        await waitFor(() => expect(mockRunningHoursAPI.bulkUpdate).toHaveBeenCalledWith('fac-1', [{ partId: 'engine', reading: 14500 }]));
    });

    it('marks a failed chunk as not confirmed and later rows as not sent, and does not resend what the server already saved', async () => {
        const many = Array.from({ length: 60 }, (_, i) => ({
            id: `p${i}`, name: `Machine ${i}`, partNumber: null, systemId: 's1', systemName: 'Power',
            currentRunningHours: 100, nextMaintenanceHours: null, warningHoursBefore: 50, hoursRemaining: null, lastReadingAt: null,
        }));
        mockRunningHoursAPI.getOverview.mockResolvedValue({ data: many });
        const ok = (chunk: Array<{ partId: string; reading: number }>) => ({
            data: { results: chunk.map(({ partId, reading }) => ({ partId, ok: true, reading, hoursRemaining: null, due: false, workOrder: null })) },
        });
        mockRunningHoursAPI.bulkUpdate
            .mockImplementationOnce(async (_facility: string, chunk: Array<{ partId: string; reading: number }>) => ok(chunk))
            .mockRejectedValueOnce(new Error('timeout'));
        renderPage();
        await screen.findByText('Machine 0');
        for (const row of many) fireEvent.change(input(row.name), { target: { value: '110' } });

        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        expect(await screen.findByText('runningHours.bulkSummaryIncomplete:{"unconfirmed":25,"notSent":10}')).toBeInTheDocument();
        expect(screen.getAllByText('runningHours.bulkRowUnconfirmed')).toHaveLength(25);
        expect(screen.getAllByText('runningHours.bulkRowNotSent')).toHaveLength(10);
        expect(mockRunningHoursAPI.bulkUpdate).toHaveBeenCalledTimes(2);

        // The failed request did save its rows: the fresh overview shows them at the typed value.
        mockRunningHoursAPI.getOverview.mockResolvedValue({
            data: many.map((row, i) => (i < 50 ? { ...row, currentRunningHours: 110 } : row)),
        });
        // A newly typed row that happens to equal the stored counter is still sent (its own reading).
        fireEvent.change(input('Machine 0'), { target: { value: '110' } });
        mockRunningHoursAPI.bulkUpdate.mockImplementation(async (_facility: string, chunk: Array<{ partId: string; reading: number }>) => ok(chunk));
        fireEvent.click(screen.getByRole('button', { name: 'runningHours.bulkSave' }));

        await waitFor(() => expect(mockRunningHoursAPI.bulkUpdate).toHaveBeenCalledTimes(3));
        expect(mockRunningHoursAPI.bulkUpdate.mock.calls[2][1].map((row: { partId: string }) => row.partId))
            .toEqual(['p0', ...Array.from({ length: 10 }, (_, i) => `p${50 + i}`)]);
        expect(await screen.findByText('runningHours.bulkSummary:{"saved":36,"failed":0}')).toBeInTheDocument();
        expect(screen.queryByText('runningHours.bulkRowUnconfirmed')).toBeNull();
    });
});
