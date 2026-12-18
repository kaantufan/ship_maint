import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { useAuthStore } from '../../store/authStore';

const { mockApi, i18nState } = vi.hoisted(() => ({
    mockApi: { preview: vi.fn(), import: vi.fn(), copyPreview: vi.fn(), copy: vi.fn() },
    i18nState: { language: 'tr' },
}));

vi.mock('../../services/api/equipmentImport', () => ({ equipmentImportAPI: mockApi }));

const TRANSLATED_ERRORS = new Set(['FILE_MISSING_COLUMNS', 'FILE_DUPLICATE_COLUMN', 'FILE_CHANGED', 'OPERATION_REUSED'].map((code) => `equipmentImport.errors.${code}`));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key),
        i18n: { language: i18nState.language, exists: (key: string) => TRANSLATED_ERRORS.has(key) },
    }),
}));

import EquipmentImportPanel, { buildEquipmentTemplate } from './EquipmentImportPanel';

const summary = {
    rows: 3, ok: 1, duplicates: 1, errors: 1, newSystems: 1,
    ifSkip: { parts: 1, systems: 1 },
    ifImport: { parts: 2, systems: 1 },
};

const row = (rowNumber: number, status: 'ok' | 'duplicate' | 'error', extra: Record<string, unknown> = {}) => ({
    rowNumber, status, systemName: 'Ana makine', name: `Part ${rowNumber}`, partNumber: null, issues: [], duplicateOf: null,
    newSystem: true, nextMaintenanceDate: '2026-12-29T00:00:00.000Z', nextMaintenanceHours: null, dueNow: false, ...extra,
});

const preview = {
    fileSha256: 'sha-1',
    encoding: 'windows-1254',
    separator: ';',
    ignoredColumns: ['Notes'],
    summary,
    rows: [
        row(2, 'ok', { dueNow: true }),
        row(3, 'error', { issues: [{ column: 'name', code: 'REQUIRED', message: 'name is required' }] }),
        row(4, 'duplicate', { duplicateOf: { kind: 'file', rowNumber: 2 }, dueNow: true }),
    ],
};

const file = new File(['Sistem;Parça adı;Bakım aralığı (gün)\n'], 'equipment.csv', { type: 'text/csv' });

function renderPanel() {
    const onImported = vi.fn();
    render(<EquipmentImportPanel facilityId="facility-1" onImported={onImported} />);
    return { onImported };
}

async function choose(chosen = file) {
    fireEvent.change(screen.getByLabelText(/equipmentImport\.choose/), { target: { files: [chosen] } });
}

const apiError = (code: string, details?: Record<string, unknown>) => ({ response: { data: { error: { code, message: code }, details } } });

beforeEach(() => {
    vi.clearAllMocks();
    i18nState.language = 'tr';
    mockApi.preview.mockResolvedValue(preview);
});

describe('EquipmentImportPanel', () => {
    it('previews the file with errors first and imports with the chosen duplicate handling', async () => {
        mockApi.import.mockResolvedValue({ partsCreated: 2, systemsCreated: 1, systemsUsed: 1, duplicatesSkipped: 0, duplicatesImported: 1, errorRows: 1, replayed: false });
        const { onImported } = renderPanel();
        await choose();

        expect(await screen.findByText(/equipmentImport\.willCreate/)).toHaveTextContent('"parts":1');
        expect(mockApi.preview).toHaveBeenCalledWith('facility-1', file, 'tr');
        expect(screen.getByText(/equipmentImport\.fileInfo/)).toHaveTextContent('Windows-1254');
        expect(screen.getByText(/equipmentImport\.fileInfo/)).toHaveTextContent('"columns":"Notes"');
        expect(screen.getByText(/equipmentImport\.errorRowsNote/)).toBeInTheDocument();
        expect(screen.getByText(/equipmentImport\.dueNow/)).toHaveTextContent('"due":1');

        const bodyRows = screen.getAllByRole('row').slice(1);
        expect(bodyRows.map((tr) => within(tr).getAllByRole('cell')[0].textContent)).toEqual(['3', '4', '2']);
        expect(bodyRows[0]).toHaveTextContent('equipmentImport.columns.name: equipmentImport.issues.REQUIRED');
        expect(bodyRows[0]).toHaveTextContent('name is required');
        expect(bodyRows[1]).toHaveTextContent('equipmentImport.duplicateOfRow {"row":2}');
        expect(bodyRows[2]).toHaveTextContent('equipmentImport.newSystem');

        fireEvent.click(screen.getByLabelText('equipmentImport.duplicatesImport'));
        expect(screen.getByText(/equipmentImport\.willCreate/)).toHaveTextContent('"parts":2');
        expect(screen.getByText(/equipmentImport\.dueNow/)).toHaveTextContent('"due":2');

        fireEvent.click(screen.getByRole('button', { name: 'equipmentImport.confirmImport {"parts":2}' }));

        expect(await screen.findByRole('status')).toHaveTextContent('equipmentImport.resultTitle');
        expect(mockApi.import).toHaveBeenCalledWith('facility-1', file, {
            locale: 'tr', fileSha256: 'sha-1', duplicates: 'import', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        });
        expect(onImported).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('retries a failed import with the same operation id so it cannot import twice', async () => {
        mockApi.import
            .mockRejectedValueOnce(new Error('Network Error'))
            .mockResolvedValueOnce({ partsCreated: 1, systemsCreated: 0, systemsUsed: 1, duplicatesSkipped: 1, duplicatesImported: 0, errorRows: 1, replayed: true });
        renderPanel();
        await choose();

        const confirm = await screen.findByRole('button', { name: 'equipmentImport.confirmImport {"parts":1}' });
        fireEvent.click(confirm);
        expect(await screen.findByRole('alert')).toHaveTextContent('equipmentImport.errors.generic');
        fireEvent.click(screen.getByRole('button', { name: 'equipmentImport.confirmImport {"parts":1}' }));

        expect(await screen.findByText('equipmentImport.replayed')).toBeInTheDocument();
        const [first, second] = mockApi.import.mock.calls.map((call) => call[2].operationId);
        expect(second).toBe(first);
    });

    it('shows a file-level error with translated column names', async () => {
        mockApi.preview.mockRejectedValue(apiError('FILE_MISSING_COLUMNS', { columns: ['systemName', 'maintenanceIntervalDays'] }));
        renderPanel();
        await choose();

        expect(await screen.findByRole('alert')).toHaveTextContent(
            'equipmentImport.errors.FILE_MISSING_COLUMNS {"columns":"equipmentImport.columns.systemName, equipmentImport.columns.maintenanceIntervalDays"}',
        );
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('names the column of a duplicate-column error', async () => {
        mockApi.preview.mockRejectedValue(apiError('FILE_DUPLICATE_COLUMN', { column: 'name' }));
        renderPanel();
        await choose();
        expect(await screen.findByRole('alert')).toHaveTextContent('"column":"equipmentImport.columns.name"');
    });

    it('falls back to the server message for codes it does not know', async () => {
        mockApi.preview.mockRejectedValue(apiError('FACILITY_ACCESS_DENIED'));
        renderPanel();
        await choose();
        // localizeApiErrorMessage keeps the server text when i18next has no translation for it.
        expect(await screen.findByRole('alert')).toHaveTextContent('FACILITY_ACCESS_DENIED');
    });

    it.each(['FILE_CHANGED', 'OPERATION_REUSED'])('asks for a new check after %s', async (code) => {
        mockApi.import.mockRejectedValue(apiError(code));
        renderPanel();
        await choose();
        fireEvent.click(await screen.findByRole('button', { name: 'equipmentImport.confirmImport {"parts":1}' }));

        expect(await screen.findByRole('alert')).toHaveTextContent(`equipmentImport.errors.${code}`);
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        expect(screen.getByLabelText('equipmentImport.chooseFile')).toBeInTheDocument();
    });

    it('offers an admin the way to the packages when the equipment limit refuses the import', async () => {
        useAuthStore.setState({ user: { id: 'u', email: 'u@example.com', name: 'U', role: 'ADMIN', companyId: 'c', companyName: 'C' } });
        mockApi.import.mockRejectedValue(apiError('EQUIPMENT_LIMIT_REACHED'));
        render(<MemoryRouter><EquipmentImportPanel facilityId="facility-1" onImported={vi.fn()} /></MemoryRouter>);
        await choose();
        fireEvent.click(await screen.findByRole('button', { name: 'equipmentImport.confirmImport {"parts":1}' }));

        const alert = await screen.findByRole('alert');
        expect(within(alert).getByRole('link', { name: 'subscription.contactUpgrade' })).toHaveAttribute('href', '/settings/subscription');
        useAuthStore.setState({ user: null });
    });

    it('offers no import when every row has an error', async () => {
        mockApi.preview.mockResolvedValue({
            ...preview,
            ignoredColumns: [],
            encoding: 'utf-8',
            summary: { ...summary, ok: 0, duplicates: 0, errors: 1, ifSkip: { parts: 0, systems: 0 }, ifImport: { parts: 0, systems: 0 } },
            rows: [row(3, 'error', { issues: [{ column: 'maintenanceIntervalDays', code: 'TOO_LONG', message: 'x', max: 9 }] })],
        });
        renderPanel();
        await choose();

        expect(await screen.findByText('equipmentImport.nothingToImport')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /equipmentImport\.confirmImport/ })).not.toBeInTheDocument();
        expect(screen.queryByText('equipmentImport.duplicatesLabel')).not.toBeInTheDocument();
        expect(screen.getByText(/equipmentImport\.fileInfo/)).toHaveTextContent('UTF-8');
        expect(screen.getAllByRole('row')[1]).toHaveTextContent('equipmentImport.issues.TOO_LONG {"max":9,"defaultValue":"x"}');
    });

    it('labels duplicates of parts already in the facility', async () => {
        mockApi.preview.mockResolvedValue({ ...preview, rows: [row(2, 'duplicate', { duplicateOf: { kind: 'existing' }, newSystem: false })] });
        renderPanel();
        await choose();
        expect(await screen.findByText('equipmentImport.duplicateExisting')).toBeInTheDocument();
        expect(screen.queryByText('(equipmentImport.newSystem)')).not.toBeInTheDocument();
    });
});

describe('equipment template', () => {
    let createObjectURL: ReturnType<typeof vi.fn>;
    let click: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        createObjectURL = vi.fn(() => 'blob:template');
        Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
        click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    });

    afterEach(() => {
        click.mockRestore();
    });

    const t = ((key: string) => ({
        'equipmentImport.template.system1': 'Ana makine',
        'equipmentImport.template.description1': 'Temizlik; basınç "testi"',
    } as Record<string, string>)[key] ?? key) as unknown as TFunction;

    it('writes Turkish headers, ; and decimal commas for Turkish', () => {
        const [header, first, second] = buildEquipmentTemplate('tr', t).split('\r\n');
        expect(header).toBe('﻿Sistem;Parça adı;Parça numarası;Açıklama;Bakım aralığı (gün);Son bakım tarihi;Çalışma saati takibi;Güncel sayaç;Bakım aralığı (saat);Son bakımdaki sayaç;Uyarı penceresi (saat)');
        expect(first).toBe('Ana makine;equipmentImport.template.part1;FI-4471;"Temizlik; basınç ""testi""";180;15.06.2026;evet;12500,5;1000;12000;50');
        expect(second).toBe('equipmentImport.template.system2;equipmentImport.template.part2;OF-220;;90;;hayır;;;;');
    });

    it('writes English headers, commas and ISO dates for English', () => {
        const [header, first] = buildEquipmentTemplate('en', t).split('\r\n');
        expect(header).toBe('﻿System,Part name,Part number,Description,Maintenance interval (days),Last maintenance date,Running hours tracked,Current counter,Interval (hours),Counter at last maintenance,Warning window (hours)');
        expect(first).toContain(',2026-06-15,yes,12500.5,');
    });

    it('keeps English headers but the local number style for other languages', () => {
        const [header, first] = buildEquipmentTemplate('de', t).split('\r\n');
        expect(header.startsWith('﻿System;Part name;')).toBe(true);
        expect(first).toContain(';15.06.2026;yes;12500,5;');
    });

    it('downloads the template from the panel', () => {
        i18nState.language = 'en';
        renderPanel();
        fireEvent.click(screen.getByRole('button', { name: 'equipmentImport.downloadTemplate' }));

        expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
        expect((createObjectURL.mock.calls[0][0] as Blob).type).toBe('text/csv;charset=utf-8');
        expect(click).toHaveBeenCalledTimes(1);
        expect((click.mock.instances[0] as HTMLAnchorElement).download).toBe('equipment-import-template.csv');
    });

    it('reads the locale from i18n for the preview request', async () => {
        i18nState.language = 'en-GB';
        renderPanel();
        await choose();
        await waitFor(() => expect(mockApi.preview).toHaveBeenCalledWith('facility-1', file, 'en-GB'));
    });
});
