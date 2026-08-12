import { describe, expect, it, vi, afterEach } from 'vitest';
import type { HTMLAttributes, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockAuthAPI } = vi.hoisted(() => ({ mockAuthAPI: { register: vi.fn() } }));

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));

vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('../components/AuthTip', () => ({ default: () => <div data-testid="auth-tip" /> }));
vi.mock('../components/LanguageSelector', () => ({ default: () => <div data-testid="language-selector" /> }));
type MotionDivProps = HTMLAttributes<HTMLDivElement> & {
    children?: ReactNode;
    initial?: unknown;
    animate?: unknown;
    transition?: unknown;
};
vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: MotionDivProps) => (
            <div {...props}>{children}</div>
        ),
    },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, fallback: string) => fallback || key,
    }),
}));

import Register from './Register';

describe('Register invite-only surface', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('shows only the invite-only path and never renders a self-registration form', () => {
        render(
            <MemoryRouter>
                <Register />
            </MemoryRouter>,
        );

        expect(screen.getByRole('heading', { name: 'Registration is invite-only' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Request beta access/ })).toHaveAttribute(
            'href',
            expect.stringMatching(/^mailto:sales@neryth\.com/),
        );
        expect(screen.getByRole('link', { name: /I already have an account/ })).toHaveAttribute('href', '/login');
        expect(document.querySelector('form')).not.toBeInTheDocument();
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('exposes only the guarded beta form when the client flag is enabled', async () => {
        vi.stubEnv('VITE_ENABLE_SELF_REGISTRATION', 'true');
        vi.mocked(mockAuthAPI.register).mockResolvedValue({ success: true });
        render(
            <MemoryRouter>
                <Register />
            </MemoryRouter>,
        );
        expect(screen.getByRole('heading', { name: 'register.title' })).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('register.companyName'), { target: { value: 'Pilot Co' } });
        fireEvent.change(screen.getByLabelText('register.subdomain'), { target: { value: 'pilot-co' } });
        fireEvent.change(screen.getByLabelText('register.fullName'), { target: { value: 'Pilot Admin' } });
        fireEvent.change(screen.getByLabelText('register.email'), { target: { value: 'pilot@example.com' } });
        fireEvent.change(screen.getByLabelText('register.password'), { target: { value: 'StrongPass123' } });
        fireEvent.change(screen.getByLabelText('register.confirmPassword'), { target: { value: 'StrongPass123' } });
        fireEvent.submit(screen.getByRole('button', { name: 'register.createAccount' }));
        await waitFor(() => expect(mockAuthAPI.register).toHaveBeenCalledWith(expect.objectContaining({ email: 'pilot@example.com' })));
    });
});
