import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n';
import AdminSecurity from './AdminSecurity';
import { useAdminStore } from '../../store/adminStore';

const mocks = vi.hoisted(() => ({
    getSecurity: vi.fn(),
    listSessions: vi.fn(),
    startTotpSetup: vi.fn(),
    enableTotp: vi.fn(),
    regenerateTotpRecoveryCodes: vi.fn(),
}));

vi.mock('../../services/adminApi', async () => {
    const actual = await vi.importActual<typeof import('../../services/adminApi')>('../../services/adminApi');
    return {
        ...actual,
        adminSecurityAPI: {
            ...actual.adminSecurityAPI,
            getSecurity: mocks.getSecurity,
            listSessions: mocks.listSessions,
            startTotpSetup: mocks.startTotpSetup,
            enableTotp: mocks.enableTotp,
            regenerateTotpRecoveryCodes: mocks.regenerateTotpRecoveryCodes,
        },
    };
});

vi.mock('@simplewebauthn/browser', () => ({
    startRegistration: vi.fn(),
    startAuthentication: vi.fn(),
    browserSupportsWebAuthn: () => true,
}));

function renderPage() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return render(<QueryClientProvider client={queryClient}><MemoryRouter><AdminSecurity /></MemoryRouter></QueryClientProvider>);
}

describe('AdminSecurity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useAdminStore.setState({
            adminToken: 'access-token',
            adminUser: { id: 'admin-1', email: 'admin@neryth.test', name: 'Admin', role: 'SUPER_ADMIN' },
            adminAuthLevel: 'PASSWORD_WEBAUTHN',
            adminSessionId: 'session-current',
            isRecoveryRestricted: false,
            isAdminAuthenticated: true,
        });
        mocks.getSecurity.mockResolvedValue({
            authenticator: { enabled: true, setupPending: false, periodSeconds: 30, digits: 6 },
            recovery: { hasCodes: true, remainingCodes: 16, totalCodes: 16, requiredCodes: 16 },
            trustedDevices: [],
            enrollmentRequired: false,
        });
        mocks.listSessions.mockResolvedValue({ sessions: [{ id: 'session-current', authLevel: 'PASSWORD_WEBAUTHN', current: true, userAgent: 'Chrome', createdAt: '2026-07-01T10:00:00.000Z' }] });
    });

    it('renders password-authenticated active sessions without passkey enrollment', async () => {
        useAdminStore.setState({ adminAuthLevel: 'PASSWORD' });
        mocks.listSessions.mockResolvedValue({ sessions: [{ id: 'session-current', authLevel: 'PASSWORD', current: true, userAgent: 'Chrome', createdAt: '2026-07-01T10:00:00.000Z' }] });
        renderPage();
        expect(await screen.findByRole('heading', { name: 'Admin security' })).toBeInTheDocument();
        expect(screen.getByText('Chrome')).toBeInTheDocument();
        expect(screen.getByText('Authenticator app')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Revoke current' })).toBeDisabled();
        expect(mocks.getSecurity).toHaveBeenCalledTimes(1);
    });

    it.each(['security', 'sessions'])('keeps a failed %s inventory visible and refreshes both inventories on retry', async (failedQuery) => {
        const failedApi = failedQuery === 'security' ? mocks.getSecurity : mocks.listSessions;
        failedApi.mockRejectedValueOnce(new Error('offline'));
        renderPage();

        expect(await screen.findByRole('alert')).toHaveTextContent('Security data could not be loaded.');
        expect(screen.queryByRole('heading', { name: 'Admin security' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

        expect(await screen.findByRole('heading', { name: 'Admin security' })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(mocks.getSecurity).toHaveBeenCalledTimes(2);
        expect(mocks.listSessions).toHaveBeenCalledTimes(2);
    });

    it('reveals new recovery codes and refreshes both inventories after enabling a replacement authenticator', async () => {
        mocks.startTotpSetup.mockResolvedValueOnce({ secret: 'TESTONLYSETUPSECRET', qrDataUrl: 'data:image/png;base64,AA==' });
        mocks.enableTotp.mockResolvedValueOnce({ accessToken: 'test-only-replacement-token', recoveryCodes: ['test-only-recovery-01', 'test-only-recovery-02'] });
        renderPage();
        await screen.findByRole('heading', { name: 'Admin security' });
        fireEvent.click(screen.getByRole('button', { name: 'Replace authenticator' }));
        const code = await screen.findByLabelText('6-digit code', { exact: false });
        expect(screen.getByRole('button', { name: 'Enable authenticator' })).toBeDisabled();
        fireEvent.change(code, { target: { value: '123456' } });
        fireEvent.click(screen.getByRole('button', { name: 'Enable authenticator' }));

        expect(await screen.findByText('test-only-recovery-01')).toBeInTheDocument();
        expect(screen.getByText('test-only-recovery-02')).toBeInTheDocument();
        expect(mocks.enableTotp).toHaveBeenCalledWith('123456');
        await waitFor(() => expect(mocks.getSecurity).toHaveBeenCalledTimes(2));
        expect(mocks.listSessions).toHaveBeenCalledTimes(2);
        expect(useAdminStore.getState().adminAuthLevel).toBe('PASSWORD_TOTP');
        expect(screen.queryByLabelText('6-digit code', { exact: false })).not.toBeInTheDocument();
    });

    it('replaces revealed recovery codes only after a fresh code and refreshes the security inventory', async () => {
        mocks.regenerateTotpRecoveryCodes.mockResolvedValueOnce({ codes: ['test-only-regenerated-01', 'test-only-regenerated-02'] });
        renderPage();
        await screen.findByRole('heading', { name: 'Admin security' });
        expect(screen.getByRole('button', { name: 'Regenerate codes' })).toBeDisabled();
        const input = screen.getByLabelText('Enter a fresh authenticator code to replace all recovery codes.');
        fireEvent.change(input, { target: { value: '123' } });
        expect(screen.getByRole('button', { name: 'Regenerate codes' })).toBeDisabled();
        expect(mocks.regenerateTotpRecoveryCodes).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: '987654' } });
        fireEvent.click(screen.getByRole('button', { name: 'Regenerate codes' }));

        expect(await screen.findByText('test-only-regenerated-01')).toBeInTheDocument();
        expect(screen.getByText('test-only-regenerated-02')).toBeInTheDocument();
        expect(mocks.regenerateTotpRecoveryCodes).toHaveBeenCalledWith('987654');
        await waitFor(() => expect(mocks.getSecurity).toHaveBeenCalledTimes(2));
        expect(mocks.listSessions).toHaveBeenCalledTimes(1);
        expect(input).toHaveValue('');
    });
});
