import { describe, expect, it, vi } from 'vitest';
import type { HTMLAttributes, ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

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
    it('shows only the invite-only path and never renders a self-registration form', () => {
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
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
});
