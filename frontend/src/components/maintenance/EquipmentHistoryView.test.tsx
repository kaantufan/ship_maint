import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import EquipmentHistoryView, { historyRow } from './EquipmentHistoryView';
import type { EquipmentHistory, HistoryEvent } from '../../services/api/maintenance';

const mocks = vi.hoisted(() => ({
    getHistory: vi.fn(),
    openDownload: vi.fn(),
    saveCsv: vi.fn(),
    openPrintDocument: vi.fn(),
    toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));

vi.mock('../../services/api', () => ({
    maintenanceAPI: { getHistory: mocks.getHistory },
    documentsAPI: { openDownload: mocks.openDownload },
}));
vi.mock('../../lib/maintenanceExport', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/maintenanceExport')>()),
    saveCsv: mocks.saveCsv,
    openPrintDocument: mocks.openPrintDocument,
}));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, options?: { value?: unknown }) => (options?.value !== undefined ? `${key}:${options.value}` : key) }),
}));
vi.mock('../../hooks/useTerminology', () => ({
    useTerminology: () => ({ facility: 'Vessel', part: 'Equipment' }),
}));

const part = (id: string, name: string): EquipmentHistory['parts'][number] => ({
    id, name, partNumber: id === 'pump' ? 'P-1' : null,
    facility: { id: 'facility-1', name: 'MV One' }, system: { id: 'system-1', name: 'Cooling' },
    intervalDays: 90, intervalHours: id === 'pump' ? 500 : null,
    lastMaintenanceDate: '2026-08-01T00:00:00.000Z', nextMaintenanceDate: null,
    currentRunningHours: id === 'pump' ? 1180 : null, nextMaintenanceHours: id === 'pump' ? 1500 : null,
});

const events: HistoryEvent[] = [
    {
        kind: 'maintenance', id: 'rec-1', partId: 'pump', at: '2026-08-01T00:00:00.000Z', performedTime: '09:30', status: 'APPROVED',
        description: 'Oil change', notes: 'ok', reviewComment: null, counter: 1000, maintenanceType: 'PM', performedBy: 'Ali',
        approvedBy: 'Chief', approvedAt: '2026-08-02T10:00:00', workOrder: { id: 'wo-1', workOrderNumber: 'WO-1' },
        documents: [{ id: 'doc-1', name: 'report.pdf', scan: 'CLEAN' }, { id: 'doc-2', name: 'virus.pdf', scan: 'INFECTED' }], photos: [{ id: 'ph-1', name: 'seal.jpg', url: '/api/maintenance/rec-1/photos/ph-1/download' }],
    },
    {
        kind: 'maintenance', id: 'rec-2', partId: 'pump', at: '2026-09-01T00:00:00.000Z', performedTime: null, status: 'REJECTED',
        description: '=cmd', notes: null, reviewComment: 'Photo missing', counter: null, maintenanceType: null, performedBy: null,
        approvedBy: null, approvedAt: null, workOrder: null, documents: [], photos: [],
    },
    { kind: 'workOrder', id: 'wo-1', partId: 'pump', at: '2026-08-01T11:00:00', workOrderNumber: 'WO-1', title: 'Oil change', type: 'PLANNED', completedBy: 'Ali', documents: [] },
    { kind: 'reading', id: 'rh-1', partId: 'pump', at: '2026-10-01T08:00:00', reading: 1200, previousReading: 1000, correction: false, notes: 'noon report', recordedBy: 'Ali' },
    { kind: 'reading', id: 'rh-2', partId: 'pump', at: '2026-10-05T08:00:00', reading: 1180, previousReading: 1200, correction: true, notes: 'Meter replaced', recordedBy: null },
    { kind: 'document', id: 'doc-9', partId: 'pump', at: '2026-07-01T08:00:00', name: 'Manual', scan: 'CLEAN' },
];

const history = (extra: Partial<EquipmentHistory> = {}): { data: EquipmentHistory } => ({
    data: {
        parts: [part('pump', 'Pump'), part('valve', 'Valve')],
        events,
        truncated: { parts: false, events: false, attachments: false },
        limits: { parts: 200, events: 2000 },
        ...extra,
    },
});

function Probe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderView(path: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[path]}>
                <Routes><Route path="/maintenance" element={<><EquipmentHistoryView /><Probe /></>} /></Routes>
            </MemoryRouter>
        </QueryClientProvider>,
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getHistory.mockResolvedValue(history());
    mocks.openDownload.mockResolvedValue(undefined);
    mocks.openPrintDocument.mockReturnValue(true);
});

describe('EquipmentHistoryView', () => {
    it('asks for a selection when no equipment is given and links back to the plan', async () => {
        renderView('/maintenance?view=history');
        expect(screen.getByText('equipmentHistory.chooseTitle')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'equipmentHistory.openPlan' }));
        expect(screen.getByTestId('location').textContent).toBe('/maintenance');
        expect(mocks.getHistory).not.toHaveBeenCalled();
    });

    it.each([
        ['partId=pump', { partId: 'pump' }],
        ['partIds=pump,valve', { partIds: 'pump,valve' }],
        ['systemId=system-1', { systemId: 'system-1' }],
        ['facilityId=facility-1', { facilityId: 'facility-1' }],
    ])('loads the history for %s', async (query, params) => {
        renderView(`/maintenance?view=history&${query}`);
        await screen.findByRole('heading', { name: /Pump/ });
        expect(mocks.getHistory).toHaveBeenCalledWith(params);
    });

    it('shows each entry with its status, people, counter, work order and files, per item', async () => {
        renderView('/maintenance?view=history&partId=pump');
        const pump = await screen.findByRole('region', { name: 'Pump' });
        expect(within(pump).getByRole('heading', { name: 'MV One › Cooling › Pump (#P-1)' })).toBeInTheDocument();
        expect(within(pump).getByText(/maintenancePlan.interval: maintenancePlan.days:90 \/ maintenancePlan.hours:500/)).toBeInTheDocument();
        const rows = within(pump).getAllByRole('row').slice(1);
        expect(rows).toHaveLength(6);
        const approved = rows[0];
        expect(within(approved).getByText('PM: Oil change — ok')).toBeInTheDocument();
        expect(within(approved).getByRole('link', { name: 'WO-1' })).toHaveAttribute('href', '/work-orders/wo-1');
        expect(within(approved).getByText('Chief, 2026-08-02 10:00')).toBeInTheDocument();
        expect(within(rows[1]).getByText(/maintenance.reviewNote: Photo missing/)).toBeInTheDocument();
        expect(within(rows[4]).getByText('equipmentHistory.kind.correction')).toBeInTheDocument();
        expect(within(rows[4]).getByText(/equipmentHistory.previous:maintenancePlan.hours:1,?200 — equipmentHistory.reason:Meter replaced/)).toBeInTheDocument();
        const valve = screen.getByRole('region', { name: 'Valve' });
        expect(within(valve).getByText('equipmentHistory.empty')).toBeInTheDocument();
    });

    it('opens documents through the scan-gated download and photos through their own route', async () => {
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        mocks.openDownload.mockRejectedValueOnce(new Error('423'));
        renderView('/maintenance?view=history&partId=pump');
        fireEvent.click(await screen.findByRole('button', { name: /report.pdf/ }));
        expect(mocks.openDownload).toHaveBeenCalledWith('doc-1');
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('equipmentHistory.downloadFailed'));
        fireEvent.click(screen.getByRole('button', { name: /seal.jpg/ }));
        expect(open).toHaveBeenCalledWith('/api/maintenance/rec-1/photos/ph-1/download', '_blank', 'noopener,noreferrer');
        open.mockRestore();
    });

    it('exports all entries to CSV with the item on every row, and prints one section per item', async () => {
        renderView('/maintenance?view=history&partIds=pump,valve');
        fireEvent.click(await screen.findByRole('button', { name: /maintenancePlan.exportCsv/ }));
        const [fileName, csv] = mocks.saveCsv.mock.calls[0];
        expect(fileName).toMatch(/^equipment-history-\d{4}-\d{2}-\d{2}\.csv$/);
        const lines = csv.slice(1).split('\n');
        expect(lines[0]).toBe('"Equipment","equipmentHistory.date","equipmentHistory.entry","equipmentHistory.details","maintenancePlan.workOrder","equipmentHistory.by","equipmentHistory.counter","common.status","equipmentHistory.approval","equipmentHistory.attachments"');
        expect(lines).toHaveLength(7);
        expect(lines[1]).toContain('"MV One › Cooling › Pump (#P-1)","2026-08-01 09:30"');
        expect(lines[1]).toContain('"report.pdf; virus.pdf (manuals.malwareStatus.INFECTED); seal.jpg"');
        expect(lines[2]).toContain(`"'=cmd — maintenance.reviewNote: Photo missing"`);

        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.print/ }));
        const printed = mocks.openPrintDocument.mock.calls[0][0];
        expect(printed.sections.map((s: { heading: string }) => s.heading)).toEqual(['MV One › Cooling › Pump (#P-1)', 'MV One › Cooling › Valve']);
        expect(printed.sections[0].table.rows).toHaveLength(6);
        expect(printed.sections[1].table.rows).toHaveLength(0);

        mocks.openPrintDocument.mockReturnValueOnce(false);
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.print/ }));
        expect(mocks.toast.error).toHaveBeenCalledWith('maintenancePlan.printBlocked');
        mocks.saveCsv.mockImplementationOnce(() => { throw new Error('too big'); });
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.exportCsv/ }));
        expect(mocks.toast.error).toHaveBeenCalledWith('maintenancePlan.exportFailed');
    });

    it('says what the caps left out on screen, in the CSV and in the printout', async () => {
        mocks.getHistory.mockResolvedValueOnce(history({ truncated: { parts: true, events: true, attachments: true } }));
        renderView('/maintenance?view=history&facilityId=facility-1');
        expect(await screen.findByText('equipmentHistory.truncatedParts:200')).toBeInTheDocument();
        expect(screen.getByText('equipmentHistory.truncatedEvents:2000')).toBeInTheDocument();
        expect(screen.getByText('equipmentHistory.truncatedAttachments:2000')).toBeInTheDocument();
        // An item without entries in the shown range must not read "nothing recorded".
        const valve = screen.getByRole('region', { name: 'Valve' });
        expect(within(valve).getByText('equipmentHistory.olderNotShown')).toBeInTheDocument();
        expect(within(valve).queryByText('equipmentHistory.empty')).not.toBeInTheDocument();

        const notice = 'equipmentHistory.truncatedParts:200 equipmentHistory.truncatedEvents:2000 equipmentHistory.truncatedAttachments:2000';
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.exportCsv/ }));
        expect(mocks.saveCsv.mock.calls[0][1].slice(1).split('\n')[0]).toBe(`"${notice}"`);
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.print/ }));
        const printed = mocks.openPrintDocument.mock.calls[0][0];
        expect(printed.subtitle).toBe(notice);
        expect(printed.sections[1].meta).toContain('equipmentHistory.olderNotShown');
    });

    it('flags only the attachments when only the document cap was reached', async () => {
        mocks.getHistory.mockResolvedValueOnce(history({ truncated: { parts: false, events: false, attachments: true } }));
        renderView('/maintenance?view=history&partId=pump');
        expect(await screen.findByText('equipmentHistory.truncatedAttachments:2000')).toBeInTheDocument();
        expect(screen.queryByText(/equipmentHistory.truncatedEvents/)).not.toBeInTheDocument();
        expect(within(screen.getByRole('region', { name: 'Valve' })).getByText('equipmentHistory.empty')).toBeInTheDocument();
    });

    it('shows an empty selection and a load error', async () => {
        mocks.getHistory.mockResolvedValueOnce(history({ parts: [], events: [] }));
        renderView('/maintenance?view=history&systemId=empty');
        expect(await screen.findByText('equipmentHistory.noParts')).toBeInTheDocument();
    });

    it('lists a document that has not passed its scan with its state, not as a download, also in the CSV', async () => {
        renderView('/maintenance?view=history&partId=pump');
        const blocked = await screen.findByText('virus.pdf');
        expect(blocked.closest('button')).toBeNull();
        expect(blocked.closest('span')).toHaveAttribute('title', 'manuals.downloadBlocked');
        expect(screen.getByText('manuals.malwareStatus.INFECTED')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.exportCsv/ }));
        expect(mocks.saveCsv.mock.calls[0][1]).toContain('"report.pdf; virus.pdf (manuals.malwareStatus.INFECTED); seal.jpg"');
    });

    it('keeps the scan state of a document attached directly to the item: not clickable, state in the CSV', async () => {
        mocks.getHistory.mockResolvedValueOnce(history({ events: [...events, { kind: 'document', id: 'doc-10', partId: 'pump', at: '2026-07-02T08:00:00', name: 'Old drawing', scan: 'PENDING' }] }));
        renderView('/maintenance?view=history&partId=pump');
        const pending = (await screen.findAllByTitle('manuals.downloadBlocked')).find((element) => element.textContent?.includes('Old drawing'))!;
        expect(pending).toHaveTextContent('Old drawingmanuals.malwareStatus.PENDING');
        expect(pending.closest('button')).toBeNull();
        expect(screen.queryByRole('button', { name: /Old drawing/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Manual/ })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /maintenancePlan.exportCsv/ }));
        expect(mocks.saveCsv.mock.calls[0][1]).toContain('"Old drawing (manuals.malwareStatus.PENDING)"');
    });
    it('says the facility is not accessible, without a Retry', async () => {
        mocks.getHistory.mockRejectedValue({ response: { status: 403 } });
        renderView('/maintenance?view=history&facilityId=facility-9');
        expect(await screen.findByText('errors.FACILITY_ACCESS_DENIED')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /common.retry/ })).not.toBeInTheDocument();
    });
    it('shows a retry after a load error', async () => {
        mocks.getHistory.mockRejectedValueOnce(new Error('down'));
        renderView('/maintenance?view=history&partId=pump');
        fireEvent.click(await screen.findByRole('button', { name: /common.retry/ }));
        expect(await screen.findByRole('heading', { name: /Pump/ })).toBeInTheDocument();
    });
});

describe('historyRow', () => {
    const t = (key: string, options?: Record<string, unknown>) => `${key}${options ? `:${options.value}` : ''}`;
    it('keeps a plain reading note and a document entry', () => {
        expect(historyRow(events[3], t)).toMatchObject({ entry: 'equipmentHistory.kind.reading', details: 'noon report', counter: 1200, by: 'Ali' });
        expect(historyRow(events[5], t)).toMatchObject({ entry: 'equipmentHistory.kind.document', files: [{ id: 'doc-9', name: 'Manual', scan: 'CLEAN' }] });
        expect(historyRow(events[2], t)).toMatchObject({ status: 'status.COMPLETED', workOrder: { id: 'wo-1', workOrderNumber: 'WO-1' } });
    });
});
