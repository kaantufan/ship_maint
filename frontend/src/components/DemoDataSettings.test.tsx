import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
    clearDemoData: vi.fn(),
    seedDemoData: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    clearCurrentFacility: vi.fn(),
}));

vi.mock('../services/api/demo', () => ({
    demoAPI: {
        clearDemoData: mocks.clearDemoData,
        seedDemoData: mocks.seedDemoData,
    },
}));

vi.mock('../store/facilityStore', () => ({
    useFacilityStore: { getState: () => ({ clearCurrentFacility: mocks.clearCurrentFacility }) },
}));

vi.mock('react-hot-toast', () => ({
    default: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

import DemoDataSettings from './DemoDataSettings';

function renderPanel() {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <DemoDataSettings />
        </QueryClientProvider>,
    );
}

function openClearDialog() {
    fireEvent.click(screen.getByRole('button', { name: 'settings.demo.clear' }));
    return screen.getByLabelText('account.currentPassword') as HTMLInputElement;
}

function confirmButton() {
    const dialog = screen.getByRole('dialog');
    const buttons = Array.from(dialog.querySelectorAll('button[type="submit"]'));
    expect(buttons).toHaveLength(1);
    return buttons[0] as HTMLButtonElement;
}

describe('DemoDataSettings clear (N-7 step-up)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        cleanup();
    });

    it('requires the current password before calling the API', async () => {
        renderPanel();
        openClearDialog();

        fireEvent.click(confirmButton());

        expect(await screen.findByRole('alert')).toHaveTextContent('account.currentPasswordRequired');
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });

    it('sends the current password and closes the dialog on success', async () => {
        mocks.clearDemoData.mockResolvedValue({ success: true });
        renderPanel();
        const input = openClearDialog();
        expect(input).toHaveAttribute('type', 'password');
        expect(input).toHaveAttribute('autocomplete', 'current-password');

        fireEvent.change(input, { target: { value: 'StrongPass123' } });
        fireEvent.click(confirmButton());

        await waitFor(() => expect(mocks.clearDemoData).toHaveBeenCalledWith('StrongPass123'));
        await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith('settings.demo.clearSuccess'));
        expect(mocks.clearCurrentFacility).toHaveBeenCalled();
        await waitFor(() => expect(screen.queryByLabelText('account.currentPassword')).not.toBeInTheDocument());
    });

    it('keeps the dialog open and wipes the password field when re-authentication fails', async () => {
        mocks.clearDemoData.mockRejectedValue({
            response: { status: 403, data: { error: 'Current password is incorrect', errorCode: 'CURRENT_PASSWORD_INVALID' } },
        });
        renderPanel();
        const input = openClearDialog();

        fireEvent.change(input, { target: { value: 'WrongPass123' } });
        fireEvent.click(confirmButton());

        await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Current password is incorrect'));
        const retryInput = screen.getByLabelText('account.currentPassword') as HTMLInputElement;
        expect(retryInput.value).toBe('');
        expect(mocks.toastSuccess).not.toHaveBeenCalled();
    });

    it('clears the typed password when the dialog is cancelled', async () => {
        renderPanel();
        const input = openClearDialog();
        fireEvent.change(input, { target: { value: 'StrongPass123' } });

        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        const reopened = openClearDialog();

        expect(reopened.value).toBe('');
        expect(mocks.clearDemoData).not.toHaveBeenCalled();
    });
});

describe('demoAPI.clearDemoData request contract', () => {
    it('sends the password in the DELETE body, never in the URL', async () => {
        const del = vi.fn().mockResolvedValue({ data: { success: true } });
        vi.resetModules();
        vi.doMock('../services/client', () => ({ default: { delete: del } }));
        const { demoAPI } = await vi.importActual<typeof import('../services/api/demo')>('../services/api/demo');

        await demoAPI.clearDemoData('StrongPass123');

        expect(del).toHaveBeenCalledWith('/demo/clear', { data: { currentPassword: 'StrongPass123' } });
        vi.doUnmock('../services/client');
    });
});
