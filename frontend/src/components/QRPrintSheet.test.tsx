import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    facilities: {
        data: undefined as unknown,
    },
    labels: {
        data: undefined as unknown,
        isLoading: false,
    },
    toDataURL: vi.fn(),
    batchGenerate: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => (
        queryKey[0] === 'facilities' ? mocks.facilities : mocks.labels
    ),
}));
vi.mock('../services/api', () => ({
    facilitiesAPI: { getAll: vi.fn() },
    qrAPI: {
        getLabels: vi.fn(),
        batchGenerate: mocks.batchGenerate,
    },
}));
vi.mock('qrcode', () => ({
    default: { toDataURL: mocks.toDataURL },
}));
vi.mock('react-hot-toast', () => ({
    default: {
        success: mocks.toastSuccess,
        error: mocks.toastError,
    },
}));

import QRPrintSheet from './QRPrintSheet';

const labels = [
    {
        id: 'facility-1',
        type: 'facility',
        name: 'MV "Neryth"',
        subtitle: 'Flagship',
        scanUrl: 'https://example.test/facility',
    },
    {
        id: 'system-1',
        type: 'system',
        name: 'Main Engine',
        scanUrl: 'https://example.test/system',
    },
    {
        id: 'part-1',
        type: 'part',
        name: 'Fuel Filter',
        scanUrl: 'https://example.test/part',
    },
    {
        id: 'other-1',
        type: 'other',
        name: '',
        scanUrl: 'https://example.test/other',
    },
];

describe('QRPrintSheet', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.facilities = {
            data: {
                data: [
                    { id: 'facility-1', name: 'MV Neryth' },
                    { id: 'facility-2', name: 'MV Atlas' },
                ],
            },
        };
        mocks.labels = {
            data: {
                labels,
                facility: { name: 'MV Neryth' },
            },
            isLoading: false,
        };
        mocks.toDataURL.mockImplementation(async (url: string) => `data:${url}`);
        mocks.batchGenerate.mockResolvedValue(new Blob(['zip']));
        vi.stubGlobal('URL', {
            ...URL,
            createObjectURL: vi.fn(() => 'blob:zip'),
            revokeObjectURL: vi.fn(),
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('selects facilities and individual or all labels', () => {
        const onClose = vi.fn();
        const { rerender } = render(<QRPrintSheet onClose={onClose} />);
        fireEvent.click(screen.getAllByRole('button')[0]);
        expect(onClose).toHaveBeenCalledTimes(1);

        const selector = screen.getByRole('combobox');
        fireEvent.change(selector, { target: { value: 'facility-1' } });
        expect(screen.getByText('MV "Neryth"')).toBeTruthy();
        expect(screen.getByText('qrPrint.allWillBePrint')).toBeTruthy();

        fireEvent.click(screen.getByText('Main Engine'));
        expect(screen.getByText('qrPrint.selectedCount')).toBeTruthy();
        fireEvent.click(screen.getByText('Main Engine'));
        expect(screen.getByText('qrPrint.allWillBePrint')).toBeTruthy();

        fireEvent.click(screen.getByText('qrPrint.selectAll'));
        expect(screen.getByText('qrPrint.selectedCount')).toBeTruthy();
        fireEvent.click(screen.getByText('qrPrint.selectAll'));
        expect(screen.getByText('qrPrint.allWillBePrint')).toBeTruthy();

        fireEvent.click(screen.getByText('Fuel Filter'));
        fireEvent.change(selector, { target: { value: 'facility-2' } });
        expect(screen.getByText('qrPrint.allWillBePrint')).toBeTruthy();

        rerender(<QRPrintSheet facilityId="facility-1" />);
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(screen.queryByText('qrPrint.title')).toBeTruthy();
    });

    it('renders loading, empty, and no-facility states', () => {
        mocks.labels = { data: undefined, isLoading: true };
        const { rerender, container } = render(
            <QRPrintSheet facilityId="facility-1" />,
        );
        expect(container.querySelectorAll('.animate-pulse')).toHaveLength(3);

        mocks.labels = {
            data: { labels: [], facility: { name: 'Empty' } },
            isLoading: false,
        };
        rerender(<QRPrintSheet facilityId="facility-1" />);
        expect(screen.getByText('qrPrint.noLabelData')).toBeTruthy();

        mocks.labels = { data: undefined, isLoading: false };
        rerender(<QRPrintSheet key="no-facility" />);
        expect(screen.queryByText('qrPrint.noLabelData')).toBeNull();
    });

    it('prints selected labels into an isolated window with escaped attributes', async () => {
        const printDocument = {
            write: vi.fn(),
            close: vi.fn(),
        };
        vi.spyOn(window, 'open').mockReturnValue({
            document: printDocument,
        } as unknown as Window);
        render(<QRPrintSheet facilityId="facility-1" />);

        fireEvent.click(screen.getByText('MV "Neryth"'));
        fireEvent.click(screen.getByText('qrPrint.printCount'));
        await waitFor(() => {
            expect(printDocument.close).toHaveBeenCalledTimes(1);
        });
        expect(mocks.toDataURL).toHaveBeenCalledTimes(1);
        const html = String(printDocument.write.mock.calls[0][0]);
        expect(html).toContain('MV &quot;Neryth&quot;');
        expect(html).toContain('Flagship');
        expect(html).toContain('MV Neryth');
    });

    it('handles blocked popup and QR generation failures', async () => {
        vi.spyOn(window, 'open').mockReturnValue(null);
        const { rerender } = render(<QRPrintSheet facilityId="facility-1" />);
        fireEvent.click(screen.getByText('qrPrint.printCount'));
        await waitFor(() => {
            expect(mocks.toastError).toHaveBeenCalledWith('qrPrint.popupBlocked');
        });

        mocks.toDataURL.mockRejectedValueOnce(new Error('QR failed'));
        rerender(<QRPrintSheet facilityId="facility-1" />);
        fireEvent.click(screen.getByText('qrPrint.printCount'));
        await waitFor(() => {
            expect(mocks.toastError).toHaveBeenCalledTimes(2);
        });
    });

    it('downloads selected or all labels and reports failures', async () => {
        const anchorClick = vi
            .spyOn(HTMLAnchorElement.prototype, 'click')
            .mockImplementation(() => undefined);
        render(<QRPrintSheet facilityId="facility-1" />);
        fireEvent.click(screen.getByText('qrPrint.downloadZip'));
        await waitFor(() => {
            expect(mocks.batchGenerate).toHaveBeenCalledWith([
                { entityType: 'facility', entityId: 'facility-1' },
                { entityType: 'system', entityId: 'system-1' },
                { entityType: 'part', entityId: 'part-1' },
                { entityType: 'other', entityId: 'other-1' },
            ]);
        });
        expect(anchorClick).toHaveBeenCalledTimes(1);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:zip');
        expect(mocks.toastSuccess).toHaveBeenCalledWith('qrPrint.downloadSuccess');

        fireEvent.click(screen.getByText('Main Engine'));
        mocks.batchGenerate.mockRejectedValueOnce(new Error('download failed'));
        fireEvent.click(screen.getByText('qrPrint.downloadZip'));
        await waitFor(() => {
            expect(mocks.toastError).toHaveBeenCalledWith('qrPrint.downloadFailed');
        });
    });
});
