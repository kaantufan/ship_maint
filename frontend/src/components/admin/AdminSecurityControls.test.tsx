import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAdminStore } from '../../store/adminStore';

const mocks = vi.hoisted(() => ({
    startTotpSetup: vi.fn(),
    enableTotp: vi.fn(),
    regenerateTotpRecoveryCodes: vi.fn(),
    revokeTrustedDevice: vi.fn(),
    onEnabled: vi.fn(),
    onCodesChanged: vi.fn(),
    onRevoked: vi.fn(),
    t: (key: string, values?: Record<string, unknown>) => {
        let result = key;
        for (const [name, value] of Object.entries(values || {})) result = result.replace(`{{${name}}}`, String(value));
        return result;
    },
}));

vi.mock('../../services/adminApi', () => ({
    adminSecurityAPI: {
        startTotpSetup: mocks.startTotpSetup,
        enableTotp: mocks.enableTotp,
        regenerateTotpRecoveryCodes: mocks.regenerateTotpRecoveryCodes,
        revokeTrustedDevice: mocks.revokeTrustedDevice,
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: mocks.t }),
    initReactI18next: { type: '3rdParty', init: () => undefined },
}));

import AdminRecoveryCodes from './AdminRecoveryCodes';
import AdminTotpEnrollment from './AdminTotpEnrollment';
import AdminTrustedDevices from './AdminTrustedDevices';

function renderWithQuery(ui: React.ReactElement) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
    vi.clearAllMocks();
    useAdminStore.setState({
        adminToken: 'previous-token',
        adminAuthLevel: 'PASSWORD',
        isRecoveryRestricted: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    mocks.startTotpSetup.mockResolvedValue({ secret: 'JBSWY3DPEHPK3PXP', qrDataUrl: 'data:image/png;base64,qr' });
    mocks.enableTotp.mockResolvedValue({ accessToken: 'totp-token', recoveryCodes: ['R-ONE', 'R-TWO'] });
    mocks.regenerateTotpRecoveryCodes.mockResolvedValue({ codes: ['NEW-ONE', 'NEW-TWO'] });
    mocks.revokeTrustedDevice.mockResolvedValue({ revoked: true });
});

describe('AdminRecoveryCodes', () => {
    const status = { hasCodes: true, remainingCodes: 8, totalCodes: 16, requiredCodes: 16 };

    it('copies and downloads one-time codes without exposing them when none were supplied', async () => {
        const createObjectURL = vi.fn(() => 'blob:neryth');
        const revokeObjectURL = vi.fn();
        const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });

        const { rerender } = renderWithQuery(<AdminRecoveryCodes status={status} revealedCodes={[]} onCodesChanged={mocks.onCodesChanged} />);
        expect(screen.queryByRole('button', { name: 'admin.security.recovery.copy' })).not.toBeInTheDocument();

        rerender(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}><AdminRecoveryCodes status={status} revealedCodes={['CODE-A', 'CODE-B']} onCodesChanged={mocks.onCodesChanged} /></QueryClientProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.recovery.copy' }));
        await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('CODE-A\nCODE-B'));
        expect(screen.getByRole('button', { name: 'admin.security.recovery.copied' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'admin.security.recovery.download' }));
        expect(createObjectURL).toHaveBeenCalled();
        expect(linkClick).toHaveBeenCalled();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:neryth');
    });

    it('shows clipboard and regeneration failures, while accepting only a six-digit authenticator code', async () => {
        (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('clipboard denied'));
        mocks.regenerateTotpRecoveryCodes.mockRejectedValueOnce(new Error('invalid code'));
        renderWithQuery(<AdminRecoveryCodes status={status} revealedCodes={['CODE-A']} onCodesChanged={mocks.onCodesChanged} />);

        fireEvent.click(screen.getByRole('button', { name: 'admin.security.recovery.copy' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('admin.security.recovery.copyFailed');

        const input = screen.getByLabelText('admin.security.recovery.regenerateHint');
        fireEvent.change(input, { target: { value: 'a12x34567' } });
        expect(input).toHaveValue('123456');
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.recovery.regenerate' }));
        await waitFor(() => expect(mocks.regenerateTotpRecoveryCodes).toHaveBeenCalledWith('123456'));
        expect(await screen.findByText('admin.security.recovery.regenerateFailed')).toBeInTheDocument();
    });

    it('regenerates codes and clears the entered authenticator value on success', async () => {
        useAdminStore.getState().adminSyncSession({ isRecoveryRestricted: true });
        renderWithQuery(<AdminRecoveryCodes status={status} revealedCodes={[]} onCodesChanged={mocks.onCodesChanged} />);
        const input = screen.getByLabelText('admin.security.recovery.regenerateHint');
        fireEvent.change(input, { target: { value: '123456' } });
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.recovery.regenerate' }));
        await waitFor(() => expect(mocks.onCodesChanged).toHaveBeenCalledWith(['NEW-ONE', 'NEW-TWO']));
        expect(input).toHaveValue('');
        expect(useAdminStore.getState().isRecoveryRestricted).toBe(false);
    });
});

describe('AdminTotpEnrollment', () => {
    it('starts setup, sanitizes the code, syncs the admin session and publishes recovery codes', async () => {
        renderWithQuery(<AdminTotpEnrollment status={{ enabled: false, setupPending: false, periodSeconds: 30, digits: 6 }} onEnabled={mocks.onEnabled} />);
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.authenticator.startSetup' }));
        expect(await screen.findByRole('img', { name: 'admin.security.authenticator.qrAlt' })).toHaveAttribute('src', 'data:image/png;base64,qr');
        expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();

        const input = screen.getByLabelText(/admin\.login\.authenticatorCode/);
        fireEvent.change(input, { target: { value: 'x12-34567' } });
        expect(input).toHaveValue('123456');
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.authenticator.enable' }));

        await waitFor(() => expect(mocks.enableTotp).toHaveBeenCalledWith('123456'));
        await waitFor(() => expect(mocks.onEnabled).toHaveBeenCalledWith(['R-ONE', 'R-TWO']));
        expect(useAdminStore.getState().adminToken).toBe('totp-token');
        expect(useAdminStore.getState().adminAuthLevel).toBe('PASSWORD_TOTP');
        expect(screen.queryByRole('img', { name: 'admin.security.authenticator.qrAlt' })).not.toBeInTheDocument();
    });

    it('shows setup and verification errors and lets an enabled administrator replace or cancel setup', async () => {
        mocks.startTotpSetup.mockRejectedValueOnce(new Error('setup failed'));
        renderWithQuery(<AdminTotpEnrollment status={{ enabled: true, setupPending: false, periodSeconds: 30, digits: 6 }} onEnabled={mocks.onEnabled} />);
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.authenticator.replace' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('admin.security.authenticator.setupFailed');

        mocks.startTotpSetup.mockResolvedValueOnce({ secret: 'SECOND-SECRET', qrDataUrl: 'data:image/png;base64,second' });
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.authenticator.replace' }));
        expect(await screen.findByText('SECOND-SECRET')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/admin\.login\.authenticatorCode/), { target: { value: '123456' } });
        mocks.enableTotp.mockRejectedValueOnce(new Error('invalid code'));
        fireEvent.click(screen.getByRole('button', { name: 'admin.security.authenticator.enable' }));
        expect(await screen.findByText('admin.security.authenticator.verifyFailed')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        expect(screen.queryByText('SECOND-SECRET')).not.toBeInTheDocument();
    });
});

describe('AdminTrustedDevices', () => {
    it('renders an empty state and revokes a selected device before requesting a refresh', async () => {
        const { rerender } = renderWithQuery(<AdminTrustedDevices devices={[]} onRevoked={mocks.onRevoked} />);
        expect(screen.getByText('admin.security.trustedDevices.empty')).toBeInTheDocument();

        rerender(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}><AdminTrustedDevices devices={[
            { id: 'device-1', userAgent: 'Safari', createdAt: '2026-08-01T10:00:00.000Z', lastUsedAt: '2026-08-20T10:00:00.000Z', expiresAt: '2026-09-20T10:00:00.000Z' },
            { id: 'device-2', userAgent: '', createdAt: '2026-08-01T10:00:00.000Z', lastUsedAt: 'invalid-date', expiresAt: 'invalid-date' },
        ]} onRevoked={mocks.onRevoked} /></QueryClientProvider>);
        expect(screen.getByText('Safari')).toBeInTheDocument();
        expect(screen.getByText('admin.security.trustedDevices.unknown')).toBeInTheDocument();
        expect(screen.getAllByText('admin.security.trustedDevices.lastUsed')).toHaveLength(2);

        fireEvent.click(screen.getAllByRole('button', { name: 'admin.security.trustedDevices.revoke' })[0]);
        await waitFor(() => expect(mocks.revokeTrustedDevice).toHaveBeenCalledWith('device-1'));
        await waitFor(() => expect(mocks.onRevoked).toHaveBeenCalledTimes(1));
    });
});
