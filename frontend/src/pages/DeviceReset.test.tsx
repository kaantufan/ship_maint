import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const { legacy } = vi.hoisted(() => ({ legacy: {
    createPreAuthDeviceResetController: vi.fn(),
} }));

vi.mock('../db/offlineDatabase', () => legacy);
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { count?: number }) => ({
            'offline.deviceResetTitle': 'Clear legacy device data',
            'offline.deviceResetBody': 'Pre-login reset',
            'offline.deviceResetInspect': 'Check device',
            'offline.deviceResetClear': 'Clear legacy data',
            'offline.deviceResetCount': `${options?.count ?? 0} records`,
            'offline.deviceResetComplete': 'Cleared',
            'offline.deviceResetUnavailable': 'Unavailable while signed in',
        }[key] ?? key),
    }),
}));

import DeviceReset from './DeviceReset';
import { useAuthStore } from '../store/authStore';

beforeEach(() => {
    vi.clearAllMocks();
    legacy.createPreAuthDeviceResetController.mockReturnValue({
        getSummary: vi.fn().mockResolvedValue({
            LEGACY_ACTION_UNSUPPORTED: 1,
            LEGACY_OWNER_UNKNOWN: 2,
        }),
        clear: vi.fn().mockResolvedValue(undefined),
    });
    useAuthStore.setState({ token: null, refreshToken: null, user: null, isAuthenticated: false, sessionEpoch: 0 });
});

describe('DeviceReset', () => {
    it('exposes only redacted aggregate data before authentication', async () => {
        render(<DeviceReset />);
        fireEvent.click(screen.getByRole('button', { name: 'Check device' }));
        expect(await screen.findByTestId('device-reset-summary')).toHaveTextContent('3 records');
        expect(screen.queryByText(/tenant|facility|payload|secret/i)).not.toBeInTheDocument();
    });

    it('never inspects or clears the device summary for an authenticated principal', () => {
        useAuthStore.setState({ isAuthenticated: true });
        render(<DeviceReset />);
        expect(screen.getByRole('alert')).toHaveTextContent('Unavailable while signed in');
        expect(legacy.createPreAuthDeviceResetController).not.toHaveBeenCalled();
    });

    it('reports inspection and clear failures without exposing local payloads', async () => {
        legacy.createPreAuthDeviceResetController.mockReturnValueOnce({
            getSummary: vi.fn().mockRejectedValue(new Error('indexeddb unavailable')),
            clear: vi.fn(),
        });
        render(<DeviceReset />);
        fireEvent.click(screen.getByRole('button', { name: 'Check device' }));
        expect(await screen.findByText('Unavailable while signed in')).toBeInTheDocument();

        const controller = legacy.createPreAuthDeviceResetController.mock.results[0]?.value;
        controller.clear.mockRejectedValueOnce(new Error('clear failed'));
        fireEvent.click(screen.getByRole('button', { name: 'Clear legacy data' }));
        expect(await screen.findAllByText('Unavailable while signed in')).toHaveLength(1);
    });

    it('clears the aggregate summary and confirms completion', async () => {
        render(<DeviceReset />);
        const controller = legacy.createPreAuthDeviceResetController.mock.results[0]?.value;
        fireEvent.click(screen.getByRole('button', { name: 'Check device' }));
        expect(await screen.findByTestId('device-reset-summary')).toHaveTextContent('3 records');
        fireEvent.click(screen.getByRole('button', { name: 'Clear legacy data' }));
        expect(await screen.findByText('Cleared')).toBeInTheDocument();
        expect(screen.queryByTestId('device-reset-summary')).not.toBeInTheDocument();
        expect(controller.clear).toHaveBeenCalledTimes(1);
    });
});
