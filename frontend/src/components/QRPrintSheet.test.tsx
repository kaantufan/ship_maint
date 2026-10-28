import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import QRPrintSheet from './QRPrintSheet';

const PAYLOAD = '<img src=x onerror="alert(1)">';
const mockGetLabels = vi.fn();

vi.mock('../services/api', () => ({
    qrAPI: {
        getLabels: (...args: unknown[]) => mockGetLabels(...args),
        batchGenerate: vi.fn(),
    },
    facilitiesAPI: { getAll: vi.fn().mockResolvedValue({ data: [] }) },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('qrcode', () => ({
    default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,iVBORw0KGgo=') },
}));

describe('QRPrintSheet print', () => {
    let written: string;
    let openSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        written = '';
        mockGetLabels.mockResolvedValue({
            facility: { name: `Plant ${PAYLOAD}` },
            labels: [
                { id: 'l1', type: 'system', name: PAYLOAD, subtitle: '<script>alert(2)</script>', scanUrl: 'https://x/scan/system/l1' },
                { id: 'l2', type: 'part', name: 'Valve', scanUrl: 'https://x/scan/part/l2' },
            ],
        });
        const fakeWindow = {
            document: { write: (html: string) => { written += html; }, close: vi.fn() },
        };
        openSpy = vi.spyOn(window, 'open').mockReturnValue(fakeWindow as unknown as Window);
    });

    afterEach(() => {
        openSpy.mockRestore();
        vi.clearAllMocks();
    });

    it('escapes facility and label values written into the print window', async () => {
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
            <QueryClientProvider client={queryClient}>
                <QRPrintSheet facilityId="facility-1" />
            </QueryClientProvider>,
        );

        fireEvent.click(await screen.findByText('qrPrint.printCount'));
        await waitFor(() => expect(written).not.toBe(''));

        expect(written).not.toContain(PAYLOAD);
        expect(written).not.toContain('<script>alert(2)</script>');
        const doc = new DOMParser().parseFromString(written, 'text/html');
        expect(doc.querySelectorAll('script')).toHaveLength(0);
        expect(doc.querySelector('[onerror]')).toBeNull();
        expect(doc.querySelectorAll('.label img')).toHaveLength(2);
        expect(doc.querySelector('h1')?.textContent).toBe(`QR Labels — Plant ${PAYLOAD}`);
    });
});
