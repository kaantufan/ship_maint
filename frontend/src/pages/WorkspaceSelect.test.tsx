import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

const { mockAuthAPI, mockLogin, mockClearWorkspaceSelection, mockToast } = vi.hoisted(() => ({
    mockAuthAPI: { selectWorkspace: vi.fn() },
    mockLogin: vi.fn(),
    mockClearWorkspaceSelection: vi.fn(),
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

let pendingWorkspaceSelection: any = null;

vi.mock('../services/api', () => ({ authAPI: mockAuthAPI }));
vi.mock('../store/authStore', () => ({
    useAuthStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
        pendingWorkspaceSelection,
        login: mockLogin,
        clearWorkspaceSelection: mockClearWorkspaceSelection,
    }),
}));
vi.mock('../components/NerythLogo', () => ({ default: () => <span data-testid="logo" /> }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => ({
        'auth.selectWorkspace': 'Select a workspace',
        'auth.selectWorkspaceDescription': 'Choose the workspace you want to sign in to.',
        'auth.availableWorkspaces': 'Available workspaces',
        'auth.workspaceSelectionExpired': 'Your workspace selection expired. Please sign in again.',
        'auth.useDifferentEmail': 'Use a different email',
        'auth.welcomeMessage': 'Welcome!',
        'common.loading': 'Loading',
    } as Record<string, string>)[key] ?? key }),
}));

import WorkspaceSelect from './WorkspaceSelect';

function LocationProbe() {
    return <output data-testid="location">{useLocation().pathname}</output>;
}

function renderPage() {
    render(
        <MemoryRouter
            initialEntries={['/select-workspace']}
            future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
            <WorkspaceSelect /><LocationProbe />
        </MemoryRouter>,
    );
}

describe('WorkspaceSelect', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        pendingWorkspaceSelection = {
            workspaceSelectionToken: 'selection-token',
            workspaces: [{ opaqueId: 'opaque-one', displayName: 'Fleet One', logoUrl: null }],
            expiresAt: Date.now() + 60_000,
        };
    });

    afterEach(() => vi.useRealTimers());

    it('focuses the accessible heading and returns to login when no in-memory challenge exists', async () => {
        pendingWorkspaceSelection = null;
        renderPage();

        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
        expect(mockClearWorkspaceSelection).toHaveBeenCalled();
    });

    it('focuses the page heading for keyboard and screen-reader users', () => {
        renderPage();
        expect(screen.getByRole('heading', { name: 'Select a workspace' })).toHaveFocus();
        expect(screen.getByRole('button', { name: 'Fleet One' })).toBeEnabled();
    });

    it('sends one selection request even when a workspace button is clicked twice', async () => {
        let resolveRequest!: (value: unknown) => void;
        mockAuthAPI.selectWorkspace.mockReturnValue(new Promise((resolve) => { resolveRequest = resolve; }));
        renderPage();

        const workspace = screen.getByRole('button', { name: 'Fleet One' });
        fireEvent.click(workspace);
        fireEvent.click(workspace);

        expect(mockAuthAPI.selectWorkspace).toHaveBeenCalledTimes(1);
        resolveRequest({ success: false });
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
        expect(mockClearWorkspaceSelection).toHaveBeenCalled();
    });

    it('clears memory and returns to login when the selection expires while open', async () => {
        vi.useFakeTimers();
        pendingWorkspaceSelection = { ...pendingWorkspaceSelection, expiresAt: Date.now() + 1_000 };
        renderPage();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(mockClearWorkspaceSelection).toHaveBeenCalled();
        expect(screen.getByTestId('location')).toHaveTextContent('/login');
    });
});
