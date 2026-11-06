import { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ exchangeImpersonation: vi.fn() }));

vi.mock('../services/api', () => ({ authAPI: { exchangeImpersonation: mocks.exchangeImpersonation } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import ImpersonationHandoff from './ImpersonationHandoff';
import { useAuthStore } from '../store/authStore';
import { useAdminStore } from '../store/adminStore';

function LocationProbe() {
    const location = useLocation();
    return <div data-testid="location">{location.pathname + location.hash}</div>;
}

function renderAt(entry: string) {
    return render(
        <StrictMode>
            <MemoryRouter initialEntries={[entry]}>
                <Routes>
                    <Route path="/impersonate" element={<ImpersonationHandoff />} />
                    <Route path="/" element={<div>tenant home</div>} />
                </Routes>
                <LocationProbe />
            </MemoryRouter>
        </StrictMode>,
    );
}

beforeEach(() => {
    mocks.exchangeImpersonation.mockReset();
    useAuthStore.setState({ token: null, user: null, isAuthenticated: false });
    useAdminStore.getState().stopImpersonation();
});

describe('ImpersonationHandoff', () => {
    it('spends the one-time code once, strips it from the URL and opens the impersonation session', async () => {
        const user = { id: 'user-1', email: 'admin@acme.test', name: 'Acme Admin', role: 'ADMIN', companyId: 'company-1' };
        mocks.exchangeImpersonation.mockResolvedValue({ token: 'impersonation-token', user, companyName: 'Acme' });

        renderAt('/impersonate#code=one-time-code');

        expect(await screen.findByText('tenant home')).toBeInTheDocument();
        expect(mocks.exchangeImpersonation).toHaveBeenCalledTimes(1);
        expect(mocks.exchangeImpersonation).toHaveBeenCalledWith('one-time-code');
        expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
        expect(useAuthStore.getState().token).toBe('impersonation-token');
        expect(useAdminStore.getState().impersonation).toMatchObject({ isImpersonating: true, impersonatedCompanyName: 'Acme' });
    });

    it('shows a failure for a spent or expired code without leaving the code in the URL', async () => {
        mocks.exchangeImpersonation.mockRejectedValue(new Error('IMPERSONATION_HANDOFF_INVALID'));

        renderAt('/impersonate#code=spent-code');

        expect(await screen.findByRole('alert')).toHaveTextContent('impersonation.handoffFailed');
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/impersonate$/));
        expect(useAuthStore.getState().token).toBeNull();
    });

    it('refuses to call the server without a code', async () => {
        renderAt('/impersonate');

        expect(await screen.findByRole('alert')).toBeInTheDocument();
        expect(mocks.exchangeImpersonation).not.toHaveBeenCalled();
    });
});
