import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { bootstrapSession, refreshSession } = vi.hoisted(() => ({
    bootstrapSession: vi.fn(),
    refreshSession: vi.fn(),
}));

vi.mock('./components/Layout', () => ({ default: () => null }));
vi.mock('react-i18next', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-i18next')>()),
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./services/sessionRefresh', () => ({
    bootstrapSessionFromCookies: bootstrapSession,
    refreshAndHydrateSession: refreshSession,
}));

import { PageLoader, ProtectedRoute } from './App';
import { useAuthStore } from './store/authStore';

describe('PageLoader', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        bootstrapSession.mockRejectedValue(new Error('no server session'));
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
            sessionEpoch: 0,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('keeps one named main landmark and page heading while a lazy route suspends', () => {
        render(<PageLoader />);

        const heading = screen.getByRole('heading', { level: 1 });
        expect(heading).toHaveClass('sr-only');
        expect(heading).toHaveAccessibleName();

        const main = screen.getByRole('main');
        expect(main).toHaveAttribute('aria-busy', 'true');
        expect(main).toHaveAttribute('aria-labelledby', heading.id);
        expect(screen.getByRole('status')).toHaveAccessibleName(heading.textContent ?? '');
    });

    it('rehydrates a persisted authenticated session before revealing protected content', async () => {
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: {
                id: 'user-1',
                name: 'Reloaded User',
                role: 'ADMIN',
                companyId: 'company-1',
            } as any,
            isAuthenticated: true,
            sessionEpoch: 7,
        });
        let finishRefresh!: () => void;
        refreshSession.mockReturnValue(new Promise<string>((resolve) => {
            finishRefresh = () => {
                useAuthStore.setState({ token: 'fresh-access-token' });
                resolve('fresh-access-token');
            };
        }));

        render(
            <MemoryRouter>
                <ProtectedRoute><div>Protected content</div></ProtectedRoute>
            </MemoryRouter>,
        );

        expect(screen.getByRole('status')).toBeInTheDocument();
        await act(async () => finishRefresh());
        await waitFor(() => expect(screen.getByText('Protected content')).toBeInTheDocument());
        expect(refreshSession).toHaveBeenCalledTimes(1);
    });

    it('does not redirect before the persisted auth store finishes hydrating', async () => {
        let finishHydration: ((state: ReturnType<typeof useAuthStore.getState>) => void) | undefined;
        const hasHydrated = vi.spyOn(useAuthStore.persist, 'hasHydrated').mockReturnValue(false);
        vi.spyOn(useAuthStore.persist, 'onHydrate').mockReturnValue(() => undefined);
        vi.spyOn(useAuthStore.persist, 'onFinishHydration').mockImplementation((listener) => {
            finishHydration = listener;
            return () => undefined;
        });

        render(
            <MemoryRouter initialEntries={['/protected']}>
                <Routes>
                    <Route path="/login" element={<div>Login page</div>} />
                    <Route
                        path="/protected"
                        element={<ProtectedRoute><div>Protected content</div></ProtectedRoute>}
                    />
                </Routes>
            </MemoryRouter>,
        );

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.queryByText('Login page')).not.toBeInTheDocument();

        act(() => {
            useAuthStore.setState({
                token: 'persisted-session-access-token',
                refreshToken: null,
                user: {
                    id: 'user-1',
                    name: 'Reloaded User',
                    role: 'ADMIN',
                    companyId: 'company-1',
                } as any,
                isAuthenticated: true,
                sessionEpoch: 9,
            });
            hasHydrated.mockReturnValue(true);
            finishHydration?.(useAuthStore.getState());
        });

        await waitFor(() => expect(screen.getByText('Protected content')).toBeInTheDocument());
        expect(screen.queryByText('Login page')).not.toBeInTheDocument();
    });

    it('recovers a protected route from the server cookie without a persisted identity', async () => {
        let finishBootstrap!: () => void;
        bootstrapSession.mockReturnValue(new Promise<string>((resolve) => {
            finishBootstrap = () => {
                useAuthStore.getState().login('cookie-access-token', {
                    id: 'user-1',
                    name: 'Cookie User',
                    role: 'ADMIN',
                    companyId: 'company-1',
                } as any);
                resolve('cookie-access-token');
            };
        }));

        render(
            <MemoryRouter initialEntries={['/protected']}>
                <Routes>
                    <Route path="/login" element={<div>Login page</div>} />
                    <Route
                        path="/protected"
                        element={<ProtectedRoute><div>Protected content</div></ProtectedRoute>}
                    />
                </Routes>
            </MemoryRouter>,
        );

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.queryByText('Login page')).not.toBeInTheDocument();

        await act(async () => finishBootstrap());

        await waitFor(() => expect(screen.getByText('Protected content')).toBeInTheDocument());
        expect(bootstrapSession).toHaveBeenCalledTimes(1);
    });

    it('redirects after the only anonymous cookie bootstrap rejects under StrictMode', async () => {
        render(
            <StrictMode>
                <MemoryRouter initialEntries={['/protected']}>
                    <Routes>
                        <Route path="/login" element={<div>Login page</div>} />
                        <Route
                            path="/protected"
                            element={<ProtectedRoute><div>Protected content</div></ProtectedRoute>}
                        />
                    </Routes>
                </MemoryRouter>
            </StrictMode>,
        );

        await waitFor(() => expect(screen.getByText('Login page')).toBeInTheDocument());
        expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
        expect(bootstrapSession).toHaveBeenCalledTimes(1);
    });

    it('fails closed when a persisted identity cannot recover a server session', async () => {
        useAuthStore.setState({
            token: null,
            refreshToken: null,
            user: {
                id: 'user-1',
                name: 'Stale User',
                role: 'ADMIN',
                companyId: 'company-1',
            } as any,
            isAuthenticated: true,
            sessionEpoch: 8,
        });
        refreshSession.mockRejectedValue(new Error('refresh rejected'));

        render(
            <MemoryRouter>
                <ProtectedRoute><div>Protected content</div></ProtectedRoute>
            </MemoryRouter>,
        );

        await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
        expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
    });
});
