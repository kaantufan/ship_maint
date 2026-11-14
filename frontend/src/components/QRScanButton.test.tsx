import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockToast } = vi.hoisted(() => ({ mockToast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, options?: { msg?: string }) => (options?.msg ? `${key}:${options.msg}` : key) }),
}));

import QRScanButton from './QRScanButton';

describe('QRScanButton failure reporting', () => {
    const nativeAlert = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('alert', nativeAlert);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
    });

    it('reports an unsupported browser through a toast, not a native alert, and re-enables the control', async () => {
        const onScan = vi.fn();
        render(<QRScanButton onScan={onScan} />);

        const button = screen.getByRole('button', { name: 'scan.label' });
        fireEvent.click(button);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('scan.unsupported'));
        expect(nativeAlert).not.toHaveBeenCalled();
        expect(button).toBeEnabled();
        expect(onScan).not.toHaveBeenCalled();
    });

    it('reports a camera failure with the underlying message through a toast', async () => {
        (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = class {};
        Object.defineProperty(navigator, 'mediaDevices', {
            configurable: true,
            value: { getUserMedia: vi.fn().mockRejectedValue(new Error('Permission denied')) },
        });
        render(<QRScanButton onScan={vi.fn()} label="Scan code" />);

        const button = screen.getByRole('button', { name: 'Scan code' });
        fireEvent.click(button);

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('scan.error:Permission denied'));
        expect(nativeAlert).not.toHaveBeenCalled();
        expect(button).toBeEnabled();
    });
});
