import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
    read: vi.fn(),
    write: vi.fn(),
}));
const onboarding = vi.hoisted(() => ({
    isOnboardingComplete: true,
}));

vi.mock('framer-motion', () => ({
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: { div: 'div' },
}));
vi.mock('../lib/principalStorage', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/principalStorage')>()),
    readPrincipalValue: storage.read,
    writePrincipalValue: storage.write,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { name?: string }) => options?.name ? `${key}:${options.name}` : key,
    }),
}));
vi.mock('../hooks/useOnboarding', () => ({
    isOnboardingSkipped: () => onboarding.isOnboardingComplete,
}));

import PersonalAssistant from './PersonalAssistant';
import { useAuthStore, type User } from '../store/authStore';

const user: User = {
    id: 'user-1',
    email: 'user@example.test',
    name: 'Ada',
    role: 'TECHNICIAN',
    companyId: 'company-1',
    companyName: 'Neryth',
};

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{location.pathname}</output>;
}

function renderAssistant() {
    document.getElementById('root')?.remove();
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    return render(
        <MemoryRouter
            initialEntries={['/']}
        >
            <Routes>
                <Route path="*" element={<><PersonalAssistant /><LocationProbe /></>} />
            </Routes>
        </MemoryRouter>,
        { container: root },
    );
}

describe('PersonalAssistant principal-scoped greeting', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        onboarding.isOnboardingComplete = true;
        useAuthStore.setState({ user, isAuthenticated: true });
        storage.read.mockImplementation((_namespace: string, _principal: unknown, area?: string) => area === 'session' ? null : null);
        storage.write.mockReturnValue(true);
    });

    afterEach(() => {
        document.getElementById('personal-assistant-portal-root')?.remove();
        document.getElementById('root')?.remove();
    });

    it('shows once per principal session and navigates through quick actions', async () => {
        renderAssistant();

        expect(await screen.findByText(/welcome\.greeting:Ada/)).toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: /welcome\.greeting:Ada/ })).toHaveAttribute('aria-modal', 'true');
        expect(screen.getByTestId('personal-assistant-continue')).toBeInTheDocument();
        expect(document.getElementById('root')).toHaveAttribute('inert');
        expect(document.getElementById('root')).toHaveAttribute('aria-hidden', 'true');
        expect(storage.write).toHaveBeenCalledWith('assistant-greeting:shown', { companyId: 'company-1', userId: 'user-1' }, true, 'session');
        // First show also persists the opt-out, so the welcome never returns in a later session.
        expect(storage.write).toHaveBeenCalledWith('assistant-greeting:skip', { companyId: 'company-1', userId: 'user-1' }, true);

        fireEvent.click(screen.getByRole('button', { name: 'welcome.actions.reviewTasks' }));
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/work-orders'));
        expect(document.getElementById('root')).not.toHaveAttribute('inert');
        expect(document.getElementById('root')).not.toHaveAttribute('aria-hidden');
    });

    it('persists the opt-out before returning to the dashboard', async () => {
        renderAssistant();
        await screen.findByText(/welcome\.greeting:Ada/);

        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'welcome.goToDashboard' }));

        expect(storage.write).toHaveBeenCalledWith('assistant-greeting:skip', { companyId: 'company-1', userId: 'user-1' }, true);
        await waitFor(() => expect(screen.queryByText(/welcome\.greeting:Ada/)).not.toBeInTheDocument());
    });

    it('fails closed when the principal has opted out or has already been greeted in this session', () => {
        storage.read.mockImplementation((_namespace: string, _principal: unknown, area?: string) => area === 'session' ? true : true);
        renderAssistant();
        expect(screen.queryByText(/welcome\.greeting:Ada/)).not.toBeInTheDocument();
        expect(storage.write).not.toHaveBeenCalled();
    });

    it('does not render an ownerless greeting before authentication', () => {
        useAuthStore.setState({ user: null, isAuthenticated: false });
        renderAssistant();
        expect(screen.queryByText(/welcome\.greeting/)).not.toBeInTheDocument();
        expect(storage.read).not.toHaveBeenCalled();
    });

    it('does not stack the greeting dialog behind an incomplete onboarding tour', () => {
        onboarding.isOnboardingComplete = false;

        renderAssistant();

        expect(screen.queryByText(/welcome\.greeting/)).not.toBeInTheDocument();
        expect(storage.write).not.toHaveBeenCalled();
    });
});
