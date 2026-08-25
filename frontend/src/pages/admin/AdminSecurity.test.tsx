import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AdminSecurity from './AdminSecurity';
import { useAdminStore } from '../../store/adminStore';

const mocks = vi.hoisted(() => ({
    getSecurity: vi.fn(),
    listSessions: vi.fn(),
}));

vi.mock('../../services/adminApi', async () => {
    const actual = await vi.importActual<typeof import('../../services/adminApi')>('../../services/adminApi');
    return {
        ...actual,
        adminSecurityAPI: {
            ...actual.adminSecurityAPI,
            getSecurity: mocks.getSecurity,
            listSessions: mocks.listSessions,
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
        expect(mocks.getSecurity).toHaveBeenCalledTimes(1);
    });
});
