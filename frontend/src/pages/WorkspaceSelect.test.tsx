import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { PendingWorkspaceSelection } from '../store/authStore';

const { mockAuthAPI, mockLogin, mockClearWorkspaceSelection, mockToast } = vi.hoisted(() => ({
    mockAuthAPI: { selectWorkspace: vi.fn() },
    mockLogin: vi.fn(),
    mockClearWorkspaceSelection: vi.fn(),
    mockToast: { success: vi.fn(), error: vi.fn() },
}));

let pendingWorkspaceSelection: PendingWorkspaceSelection | null = null;

function pendingSelection(): PendingWorkspaceSelection {
    if (!pendingWorkspaceSelection) throw new Error('Expected a pending workspace selection fixture');
    return pendingWorkspaceSelection;
}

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

function renderPage(returnTo?: string) {
    render(
        <MemoryRouter
            initialEntries={[{ pathname: '/select-workspace', state: returnTo === undefined ? null : { returnTo } }]}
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
        pendingWorkspaceSelection = { ...pendingSelection(), expiresAt: Date.now() + 1_000 };
        renderPage();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(1_000);
        });
        expect(mockClearWorkspaceSelection).toHaveBeenCalled();
        expect(screen.getByTestId('location')).toHaveTextContent('/login');
    });

    it('completes an authenticated workspace selection and renders a supplied logo', async () => {
        pendingSelection().workspaces[0].logoUrl = '/fleet-one.svg';
        mockAuthAPI.selectWorkspace.mockResolvedValue({
            success: true,
            data: {
                status: 'authenticated',
                accessToken: 'access-token',
                user: { id: 'user-1' },
            },
        });
        renderPage();

        expect(document.querySelector('img[src="/fleet-one.svg"]')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Fleet One' }));

        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/'));
        expect(mockLogin).toHaveBeenCalledWith('access-token', { id: 'user-1' });
        expect(mockToast.success).toHaveBeenCalledWith('Welcome!');
    });

    it.each([
        ['the page Login was asked to return to', '/work-orders/wo-1?tab=checklist', '/work-orders/wo-1'],
        ['the dashboard instead of an address on another site', '//evil.example/phish', '/'],
    ])('after choosing a workspace goes to %s', async (_label, returnTo, expectedPath) => {
        mockAuthAPI.selectWorkspace.mockResolvedValue({
            success: true,
            data: { status: 'authenticated', accessToken: 'access-token', user: { id: 'user-1' } },
        });
        renderPage(returnTo);
        fireEvent.click(screen.getByRole('button', { name: 'Fleet One' }));

        await waitFor(() => expect(mockLogin).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(expectedPath));
    });

    it('explains a device-limit rejection instead of calling it an expired selection', async () => {
        mockAuthAPI.selectWorkspace.mockRejectedValue({
            response: { status: 409, data: { error: 'limit', errorCode: 'DEVICE_LIMIT_REACHED' } },
        });
        renderPage();

        fireEvent.click(screen.getByRole('button', { name: 'Fleet One' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('errors.DEVICE_LIMIT_REACHED'));
        expect(screen.getByTestId('location')).toHaveTextContent('/login');
    });

    it('clears the challenge when the user chooses a different email', async () => {
        renderPage();
        fireEvent.click(screen.getByRole('button', { name: 'Use a different email' }));

        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
        expect(mockClearWorkspaceSelection).toHaveBeenCalled();
    });
});
