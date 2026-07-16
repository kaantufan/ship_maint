import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    useQuery: vi.fn(),
    toDataURL: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({ useQuery: mocks.useQuery }));
vi.mock('qrcode', () => ({ default: { toDataURL: mocks.toDataURL } }));
vi.mock('../services/api', () => ({
    facilitiesAPI: { getAll: vi.fn() },
    qrAPI: { getLabels: vi.fn(), batchGenerate: vi.fn() },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: { count?: number }) => values?.count === undefined
            ? key
            : `${key}:${values.count}`,
    }),
}));

import QRPrintSheet from './QRPrintSheet';

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';

describe('QRPrintSheet secure popup flow', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        mocks.useQuery.mockReset().mockImplementation(({ queryKey }: { queryKey: readonly unknown[] }) => {
            if (queryKey[0] === 'facilities') return { data: undefined };
            if (queryKey[0] !== 'qr-labels') throw new Error(`Unexpected query key: ${String(queryKey[0])}`);
            return {
                data: {
                    facility: { name: '<svg onload=alert(1)>Plant</svg>' },
                    labels: [{
                        id: '11111111-1111-4111-8111-111111111111',
                        name: '<img src=x onerror=alert(2)>Pump',
                        subtitle: '</div><script>alert(3)</script>',
                        type: 'system',
                        scanUrl: 'https://app.example.test/scan/system/11111111-1111-4111-8111-111111111111',
                    }],
                },
                isLoading: false,
            };
        });
    });

    it('opens synchronously, renders hostile values as text, and prints after the image settles', async () => {
        let resolveQr!: (value: string) => void;
        mocks.toDataURL.mockReturnValue(new Promise<string>((resolve) => {
            resolveQr = resolve;
        }));
        const printDocument = document.implementation.createHTMLDocument('');
        const print = vi.fn();
        const printWindow = {
            document: printDocument,
            focus: vi.fn(),
            print,
            close: vi.fn(),
            opener: window,
        } as unknown as Window;
        const open = vi.spyOn(window, 'open').mockReturnValue(printWindow);

        render(<QRPrintSheet facilityId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" />);
        fireEvent.click(screen.getByRole('button', { name: 'qrPrint.printCount:1' }));

        expect(open).toHaveBeenCalledTimes(1);
        expect(printDocument.body.childElementCount).toBe(0);
        await waitFor(() => expect(mocks.toDataURL).toHaveBeenCalledTimes(1));

        resolveQr(PNG_DATA_URL);
        await waitFor(() => expect(printDocument.querySelector('.label-name')).not.toBeNull());

        expect(printDocument.querySelector('script')).toBeNull();
        expect(printDocument.querySelector('svg')).toBeNull();
        expect(printDocument.querySelector('.label-name')?.textContent)
            .toBe('<img src=x onerror=alert(2)>Pump');
        expect(printDocument.querySelector('.label-subtitle')?.textContent)
            .toBe('</div><script>alert(3)</script>');

        const image = printDocument.querySelector('img');
        image?.dispatchEvent(new Event('load'));
        await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
        expect(printWindow.opener).toBeNull();
    });
});
