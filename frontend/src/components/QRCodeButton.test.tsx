import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface QueryOptions {
    enabled: boolean;
    queryFn: () => Promise<unknown>;
}

const { getQRInfo, toastSuccess, toastError, queryState } = vi.hoisted(() => ({
    getQRInfo: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    queryState: {
        data: undefined as unknown,
        isLoading: false,
    },
}));

vi.mock('@tanstack/react-query', () => ({
    useQuery: (options: QueryOptions) => {
        if (options.enabled) void options.queryFn();
        return queryState;
    },
}));
vi.mock('../services/api', () => ({ qrAPI: { getQRInfo } }));
vi.mock('react-hot-toast', () => ({
    default: { success: toastSuccess, error: toastError },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => (
            values ? `${key}:${JSON.stringify(values)}` : key
        ),
    }),
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const Motion = React.forwardRef<HTMLDivElement, Record<string, unknown>>(
        ({ children, initial: _initial, animate: _animate, exit: _exit, ...props }, ref) => (
            <div ref={ref} {...props}>{children as React.ReactNode}</div>
        ),
    );
    Motion.displayName = 'Motion';
    return {
        motion: { div: Motion },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    };
});

import QRCodeButton from './QRCodeButton';

function qrInfo(overrides: Record<string, unknown> = {}) {
    return {
        pngDataUrl: 'data:image/png;base64,qr',
        svgContent: '<svg></svg>',
        scanUrl: 'https://app.example.com/scan/part-1',
        entityName: 'Fuel Filter',
        ...overrides,
    };
}

describe('QRCodeButton', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        queryState.data = undefined;
        queryState.isLoading = false;
        getQRInfo.mockResolvedValue(qrInfo());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('supports named button and icon triggers, loading, close and load-error states', () => {
        queryState.isLoading = true;
        const { rerender } = render(
            <QRCodeButton
                entityType="part"
                entityId="part-1"
                entityName="Fuel Filter"
                size="md"
            />,
        );
        fireEvent.click(screen.getByRole('button', { name: 'qr.title: Fuel Filter' }));
        expect(getQRInfo).toHaveBeenCalledWith('part', 'part-1');
        expect(document.querySelector('.animate-pulse')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
        expect(screen.queryByText('Fuel Filter')).toBeNull();

        queryState.isLoading = false;
        queryState.data = undefined;
        rerender(
            <QRCodeButton entityType="system" entityId="system-1" variant="icon" size="sm" />,
        );
        fireEvent.click(screen.getByRole('button', { name: 'qr.title' }));
        expect(screen.getByText('qr.loadError')).toBeTruthy();
        const backdrop = document.querySelector('.fixed.inset-0.bg-black\\/50');
        fireEvent.click(backdrop as HTMLElement);
        expect(screen.queryByText('qr.loadError')).toBeNull();
    });

    it('copies, downloads and prints a complete QR payload', async () => {
        vi.useFakeTimers();
        queryState.data = qrInfo();
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click')
            .mockImplementation(() => undefined);
        const createObjectURL = vi.fn(() => 'blob:qr');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
        const print = vi.fn();
        const documentWrite = vi.fn();
        const documentClose = vi.fn();
        const printWindow = {
            document: { write: documentWrite, close: documentClose },
            print,
            onload: null as null | (() => void),
        };
        vi.spyOn(window, 'open').mockReturnValue(
            printWindow as unknown as Window,
        );

        render(
            <QRCodeButton entityType="part" entityId="part-1" entityName="Fuel Filter" />,
        );
        fireEvent.click(screen.getByRole('button', { name: 'qr.title: Fuel Filter' }));
        expect(screen.getByAltText('qr.title')).toHaveAttribute(
            'src',
            'data:image/png;base64,qr',
        );

        fireEvent.click(screen.getByRole('button', { name: 'qr.copyUrl' }));
        await act(async () => {
            await Promise.resolve();
        });
        expect(writeText).toHaveBeenCalledWith('https://app.example.com/scan/part-1');
        expect(toastSuccess).toHaveBeenCalledWith('qr.urlCopied');
        act(() => vi.advanceTimersByTime(2000));

        fireEvent.click(screen.getByText('PNG'));
        fireEvent.click(screen.getByText('SVG'));
        expect(anchorClick).toHaveBeenCalledTimes(2);
        expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:qr');
        expect(toastSuccess).toHaveBeenCalledWith(
            'qr.downloaded:{"format":"PNG"}',
        );
        expect(toastSuccess).toHaveBeenCalledWith(
            'qr.downloaded:{"format":"SVG"}',
        );

        fireEvent.click(screen.getByText('qr.print'));
        expect(documentWrite).toHaveBeenCalledWith(expect.stringContaining('Fuel Filter'));
        expect(documentClose).toHaveBeenCalled();
        printWindow.onload?.();
        expect(print).toHaveBeenCalled();
    });

    it('handles clipboard denial, missing fields and blocked print windows without side effects', async () => {
        queryState.data = qrInfo({
            pngDataUrl: '',
            svgContent: '',
            scanUrl: '',
            entityName: '',
        });
        const writeText = vi.fn().mockRejectedValue(new Error('denied'));
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const open = vi.spyOn(window, 'open').mockReturnValue(null);
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click')
            .mockImplementation(() => undefined);

        render(<QRCodeButton entityType="facility" entityId="facility-1" />);
        fireEvent.click(screen.getByRole('button', { name: 'qr.title' }));
        fireEvent.click(screen.getByRole('button', { name: 'qr.copyUrl' }));
        fireEvent.click(screen.getByText('PNG'));
        fireEvent.click(screen.getByText('SVG'));
        fireEvent.click(screen.getByText('qr.print'));
        expect(writeText).not.toHaveBeenCalled();
        expect(anchorClick).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();

        queryState.data = qrInfo();
        fireEvent.click(screen.getByRole('button', { name: 'common.close' }));
        fireEvent.click(screen.getByRole('button', { name: 'qr.title' }));
        fireEvent.click(screen.getByRole('button', { name: 'qr.copyUrl' }));
        await act(async () => {
            await Promise.resolve();
        });
        expect(toastError).toHaveBeenCalledWith('qr.copyFailed');
        fireEvent.click(screen.getByText('qr.print'));
        expect(open).toHaveBeenCalled();
    });
});
