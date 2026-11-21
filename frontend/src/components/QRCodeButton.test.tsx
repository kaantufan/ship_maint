import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import QRCodeButton from './QRCodeButton';

const PAYLOAD = '<img src=x onerror="alert(1)">';
const mockGetQRInfo = vi.fn();

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../services/api', () => ({
    qrAPI: { getQRInfo: (...args: unknown[]) => mockGetQRInfo(...args) },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('framer-motion', () => ({
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: new Proxy({}, {
        get: (_target, property: string) => ({ children, ...props }: { children?: React.ReactNode; [prop: string]: unknown }) => {
            const { initial, animate, exit, transition, ...domProps } = props;
            void initial; void animate; void exit; void transition;
            return React.createElement(property, domProps, children);
        },
    }),
}));

describe('QRCodeButton print', () => {
    let written: string;
    let openSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        written = '';
        mockGetQRInfo.mockResolvedValue({
            entityName: PAYLOAD,
            pngDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
            svgContent: '<svg/>',
            scanUrl: 'https://app.neryth.test/scan/system/id-1',
        });
        const fakeWindow = {
            document: { write: (html: string) => { written += html; }, close: vi.fn() },
            print: vi.fn(),
            onload: null,
        };
        openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWindow as unknown as Window);
    });

    afterEach(() => {
        openSpy.mockRestore();
        vi.clearAllMocks();
    });

    it('writes the tenant-controlled entity name escaped into the print window', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <QueryClientProvider client={queryClient}>
                <QRCodeButton entityType="system" entityId="id-1" entityName={PAYLOAD} />
            </QueryClientProvider>,
        );

        fireEvent.click(screen.getByRole('button', { name: /qr\.title/ }));
        fireEvent.click(await screen.findByText('qr.print'));

        expect(openSpy).toHaveBeenCalledOnce();
        expect(written).not.toContain(PAYLOAD);
        expect(written).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
        const doc = new DOMParser().parseFromString(written, 'text/html');
        expect(doc.querySelector('[onerror]')).toBeNull();
        expect(doc.querySelectorAll('img')).toHaveLength(1);
    });

    it('shows translated toast keys instead of hardcoded English', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <QueryClientProvider client={queryClient}>
                <QRCodeButton entityType="system" entityId="id-1" entityName="Pump" />
            </QueryClientProvider>,
        );
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
        const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        fireEvent.click(screen.getByRole('button', { name: /qr\.title/ }));
        fireEvent.click(await screen.findByText('SVG'));
        expect(toast.success).toHaveBeenCalledWith('qr.svgDownloaded');

        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
        fireEvent.click(screen.getByTitle('qr.copyUrl'));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('qr.copyFailed'));
        clickSpy.mockRestore();
    });
});
