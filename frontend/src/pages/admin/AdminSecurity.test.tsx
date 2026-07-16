import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AdminSecurity from './AdminSecurity';
import { useAdminStore } from '../../store/adminStore';

const mocks = vi.hoisted(() => ({
    listPasskeys: vi.fn(),
    listSessions: vi.fn(),
    regenerateRecoveryCodes: vi.fn(),
}));

vi.mock('../../services/adminApi', async () => {
    const actual = await vi.importActual<typeof import('../../services/adminApi')>('../../services/adminApi');
    return {
        ...actual,
        adminSecurityAPI: {
            ...actual.adminSecurityAPI,
            listPasskeys: mocks.listPasskeys,
            listSessions: mocks.listSessions,
            regenerateRecoveryCodes: mocks.regenerateRecoveryCodes,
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
        mocks.listPasskeys.mockResolvedValue({
            passkeys: [{ credentialId: 'credential-1', name: 'MacBook', backedUp: true, createdAt: '2026-07-01T10:00:00.000Z' }],
            recovery: { hasCodes: true, remainingCodes: 8, totalCodes: 10, status: 'ready' },
            enforcementMode: 'observe',
        });
        mocks.listSessions.mockResolvedValue({ sessions: [{ id: 'session-current', authLevel: 'PASSWORD_WEBAUTHN', current: true, userAgent: 'Chrome', createdAt: '2026-07-01T10:00:00.000Z' }] });
        mocks.regenerateRecoveryCodes.mockResolvedValue({ codes: ['ABCD1234', 'EFGH5678'] });
    });

    it('renders readiness, passkey inventory and active sessions', async () => {
        renderPage();
        expect(await screen.findByRole('heading', { name: 'Admin security' })).toBeInTheDocument();
        expect(screen.getByText('MacBook')).toBeInTheDocument();
        expect(screen.getByText('Chrome')).toBeInTheDocument();
        expect(screen.getByText('More setup required')).toBeInTheDocument();
    });

    it('shows newly generated recovery codes only after an explicit action', async () => {
        renderPage();
        await screen.findByText('MacBook');
        expect(screen.queryByText('ABCD1234')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Regenerate codes' }));
        await waitFor(() => expect(mocks.regenerateRecoveryCodes).toHaveBeenCalledTimes(1));
        expect(await screen.findByText('ABCD1234')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Copy codes' })).toBeInTheDocument();
    });
});
