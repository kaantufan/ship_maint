import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { apiKeysAPI, webhooksAPI, toast } = vi.hoisted(() => ({
    apiKeysAPI: {
        list: vi.fn(),
        create: vi.fn(),
        revoke: vi.fn(),
    },
    webhooksAPI: {
        list: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        test: vi.fn(),
    },
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock('../services/api', () => ({ apiKeysAPI, webhooksAPI }));
vi.mock('react-hot-toast', () => ({ default: toast }));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
            if (!options) return key;
            const detail = Object.entries(options).map(([name, value]) => `${name}=${String(value)}`).join(',');
            return `${key}:${detail}`;
        },
    }),
}));
vi.mock('./Modal', () => ({
    default: ({
        isOpen,
        title,
        children,
        onClose,
    }: {
        isOpen: boolean;
        title: string;
        children: React.ReactNode;
        onClose: () => void;
    }) => isOpen ? (
        <section role="dialog" aria-label={title}>
            {children}
            <button type="button" onClick={onClose}>modal-close</button>
        </section>
    ) : null,
}));
vi.mock('./ConfirmDialog', () => ({
    default: ({
        isOpen,
        onClose,
        onConfirm,
        title,
    }: {
        isOpen: boolean;
        onClose: () => void;
        onConfirm: () => void;
        title: string;
    }) => isOpen ? (
        <section role="alertdialog" aria-label={title}>
            <button type="button" onClick={onConfirm}>confirm-action</button>
            <button type="button" onClick={onClose}>cancel-action</button>
        </section>
    ) : null,
}));

import ApiIntegrationsSettings from './ApiIntegrationsSettings';

const writeText = vi.fn();

function renderPanel() {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });

    return render(
        <QueryClientProvider client={queryClient}>
            <ApiIntegrationsSettings />
        </QueryClientProvider>,
    );
}

async function openWebhooks() {
    fireEvent.click(screen.getByRole('button', { name: 'settings.webhooks' }));
    await screen.findByText(/settings\.webhook\.subCount/);
}

describe('ApiIntegrationsSettings', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        apiKeysAPI.list.mockResolvedValue([]);
        apiKeysAPI.create.mockResolvedValue({ data: { key: 'neryth_live_secret' } });
        apiKeysAPI.revoke.mockResolvedValue({ success: true });
        webhooksAPI.list.mockResolvedValue({ data: [] });
        webhooksAPI.create.mockResolvedValue({ data: { secret: 'whsec_created' } });
        webhooksAPI.update.mockResolvedValue({ data: { isActive: false } });
        webhooksAPI.delete.mockResolvedValue({ success: true });
        webhooksAPI.test.mockResolvedValue({
            success: true,
            data: { statusCode: 204, duration: 18 },
        });
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
    });

    it('shows API key lifecycle details, copies prefixes, and revokes an active key', async () => {
        apiKeysAPI.list.mockResolvedValue([
            {
                id: 'active-key',
                name: 'Bridge integration',
                prefix: 'neryth_live',
                isActive: true,
                expiresAt: '2000-01-01T00:00:00.000Z',
                lastUsedAt: '2026-07-29T10:00:00.000Z',
                permissions: [
                    'read:facilities',
                    'write:facilities',
                    'read:systems',
                    'write:systems',
                    'read:parts',
                    'write:parts',
                    'read:maintenance',
                ],
            },
            {
                id: 'revoked-key',
                name: 'Old client',
                prefix: 'neryth_old',
                isActive: false,
                permissions: [],
            },
        ]);

        renderPanel();

        expect(await screen.findByText('Bridge integration')).toBeInTheDocument();
        expect(screen.getByText('Old client')).toBeInTheDocument();
        expect(screen.getByText('settings.api.revoked')).toBeInTheDocument();
        expect(screen.getByText('certificates.expired')).toBeInTheDocument();
        expect(screen.getByText(/settings\.api\.lastUsed/)).toBeInTheDocument();
        expect(screen.getByText('settings.api.neverUsed')).toBeInTheDocument();
        expect(screen.getByText('common.plusMore:count=1')).toBeInTheDocument();

        const prefix = screen.getByText('neryth_live•••');
        fireEvent.click(within(prefix.parentElement as HTMLElement).getByRole('button'));
        await waitFor(() => {
            expect(writeText).toHaveBeenCalledWith('neryth_live');
            expect(toast.success).toHaveBeenCalledWith('common.copied');
        });

        fireEvent.click(screen.getByTitle('settings.api.revoke'));
        fireEvent.click(screen.getByRole('button', { name: 'confirm-action' }));

        await waitFor(() => {
            expect(apiKeysAPI.revoke).toHaveBeenCalledWith('active-key');
            expect(toast.success).toHaveBeenCalledWith('settings.api.revokedToast');
        });
    });

    it('surfaces revoke failures and lets the user cancel confirmation', async () => {
        apiKeysAPI.list.mockResolvedValue([{
            id: 'active-key',
            name: 'Active key',
            prefix: 'prefix',
            isActive: true,
            permissions: ['read:parts'],
        }]);
        apiKeysAPI.revoke.mockRejectedValue(new Error('network'));

        renderPanel();
        await screen.findByText('Active key');

        fireEvent.click(screen.getByTitle('settings.api.revoke'));
        fireEvent.click(screen.getByRole('button', { name: 'cancel-action' }));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

        fireEvent.click(screen.getByTitle('settings.api.revoke'));
        fireEvent.click(screen.getByRole('button', { name: 'confirm-action' }));
        await waitFor(() => {
            expect(toast.error).toHaveBeenCalledWith('settings.api.couldNotRevoke');
        });
    });

    it('creates an API key with trimmed input and selected permissions, then protects the one-time secret', async () => {
        renderPanel();
        expect(await screen.findByText('settings.noApiKeysYet')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'settings.newKey' }));
        const dialog = screen.getByRole('dialog', { name: 'settings.api.newKeyTitle' });
        const nameInput = within(dialog).getByPlaceholderText('settings.api.keyNamePlaceholder');
        const rateInput = within(dialog).getByRole('spinbutton');

        fireEvent.change(nameInput, { target: { value: '  Dry dock exporter  ' } });
        fireEvent.change(rateInput, { target: { value: '0' } });

        const checkboxes = within(dialog).getAllByRole('checkbox');
        fireEvent.click(checkboxes[0]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }));
        expect(within(dialog).getByRole('button', { name: 'common.create' })).toBeDisabled();
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.selectAll' }));

        fireEvent.click(within(dialog).getByRole('button', { name: 'common.create' }));

        await waitFor(() => {
            expect(apiKeysAPI.create).toHaveBeenCalledWith({
                name: 'Dry dock exporter',
                permissions: expect.arrayContaining(['read:facilities', 'read:fleet']),
                rateLimit: 1,
            });
        });
        expect(await screen.findByText('neryth_live_secret')).toBeInTheDocument();
        expect(toast.success).toHaveBeenCalledWith('settings.api.keyCreated');

        fireEvent.click(within(screen.getByText('neryth_live_secret').parentElement as HTMLElement).getByRole('button'));
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('neryth_live_secret'));
        fireEvent.click(screen.getByRole('button', { name: 'settings.api.gotItClose' }));
        expect(screen.queryByText('neryth_live_secret')).not.toBeInTheDocument();
    });

    it('reports API key creation errors and closes the modal without mutating data', async () => {
        apiKeysAPI.create.mockRejectedValue(new Error('rejected'));
        renderPanel();
        await screen.findByText('settings.noApiKeysYet');

        fireEvent.click(screen.getByRole('button', { name: 'settings.newKey' }));
        const dialog = screen.getByRole('dialog', { name: 'settings.api.newKeyTitle' });
        fireEvent.change(within(dialog).getByPlaceholderText('settings.api.keyNamePlaceholder'), {
            target: { value: 'Failing client' },
        });
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.create' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('common.couldNotCreate'));
        expect(screen.getByRole('dialog', { name: 'settings.api.newKeyTitle' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'modal-close' }));
        expect(screen.queryByRole('dialog', { name: 'settings.api.newKeyTitle' })).not.toBeInTheDocument();
    });

    it('handles webhook state changes, successful and failed delivery probes, deletion, and clipboard use', async () => {
        webhooksAPI.list.mockResolvedValue({
            data: [
                {
                    id: 'hook-on',
                    url: 'https://example.test/active',
                    isActive: true,
                    events: ['maintenance.created'],
                    failCount: 0,
                },
                {
                    id: 'hook-off',
                    url: 'https://example.test/disabled',
                    isActive: false,
                    events: [],
                    failCount: 3,
                    lastError: 'HTTP 500',
                },
            ],
        });

        renderPanel();
        await screen.findByText('settings.noApiKeysYet');
        await openWebhooks();

        expect(screen.getByText('settings.webhook.disabled')).toBeInTheDocument();
        expect(screen.getByText('settings.webhook.errorCount:count=3')).toBeInTheDocument();
        expect(screen.getByText('HTTP 500')).toBeInTheDocument();
        fireEvent.click(screen.getByTitle('common.disable'));
        await waitFor(() => {
            expect(webhooksAPI.update).toHaveBeenCalledWith('hook-on', { isActive: false });
        });

        const testButtons = screen.getAllByTitle('settings.webhook.sendTest');
        fireEvent.click(testButtons[0]);
        await waitFor(() => {
            expect(toast.success).toHaveBeenCalledWith('settings.webhook.testOk:code=204,ms=18');
        });

        webhooksAPI.test.mockResolvedValueOnce({
            success: false,
            data: { statusCode: 503, error: 'upstream unavailable' },
        });
        fireEvent.click(testButtons[1]);
        await waitFor(() => {
            expect(toast.error).toHaveBeenCalledWith('settings.webhook.testFail:error=upstream unavailable');
        });

        webhooksAPI.test.mockRejectedValueOnce(new Error('timeout'));
        fireEvent.click(testButtons[0]);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not send test'));

        fireEvent.click(screen.getAllByTitle('common.delete')[0]);
        fireEvent.click(screen.getByRole('button', { name: 'confirm-action' }));
        await waitFor(() => {
            expect(webhooksAPI.delete).toHaveBeenCalledWith('hook-on');
            expect(toast.success).toHaveBeenCalledWith('Webhook deleted');
        });
    });

    it('reports webhook deletion failures', async () => {
        webhooksAPI.list.mockResolvedValue({
            data: [{ id: 'hook', url: 'https://example.test/hook', isActive: true, events: [] }],
        });
        webhooksAPI.delete.mockRejectedValue(new Error('network'));

        renderPanel();
        await screen.findByText('settings.noApiKeysYet');
        await openWebhooks();
        fireEvent.click(screen.getByTitle('common.delete'));
        fireEvent.click(screen.getByRole('button', { name: 'confirm-action' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not delete'));
    });

    it('creates a webhook from individual and group event selections, then reveals its one-time secret', async () => {
        renderPanel();
        await screen.findByText('settings.noApiKeysYet');
        await openWebhooks();
        expect(screen.getByText('settings.webhook.empty')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'settings.webhook.newTitle' }));
        const dialog = screen.getByRole('dialog', { name: 'settings.webhook.newTitle' });
        const urlInput = within(dialog).getByPlaceholderText('https://your-system.com/webhook');
        const checkboxes = within(dialog).getAllByRole('checkbox');

        fireEvent.change(urlInput, { target: { value: '  https://receiver.test/events  ' } });
        fireEvent.click(checkboxes[1]);
        fireEvent.click(checkboxes[0]);
        fireEvent.click(checkboxes[0]);
        fireEvent.click(checkboxes[1]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.create' }));

        await waitFor(() => {
            expect(webhooksAPI.create).toHaveBeenCalledWith({
                url: 'https://receiver.test/events',
                events: expect.arrayContaining(['maintenance.created']),
                skipVerification: false,
            });
        });
        expect(await screen.findByText('whsec_created')).toBeInTheDocument();
        expect(toast.success).toHaveBeenCalledWith('Webhook created');

        fireEvent.click(within(screen.getByText('whsec_created').parentElement as HTMLElement).getByRole('button'));
        await waitFor(() => expect(writeText).toHaveBeenCalledWith('whsec_created'));
        fireEvent.click(screen.getByRole('button', { name: 'settings.api.gotItClose' }));
        expect(screen.queryByText('whsec_created')).not.toBeInTheDocument();
    });

    it('keeps the webhook editor open and reports create failures', async () => {
        webhooksAPI.create.mockRejectedValue(new Error('verification failed'));
        renderPanel();
        await screen.findByText('settings.noApiKeysYet');
        await openWebhooks();

        fireEvent.click(screen.getByRole('button', { name: 'settings.webhook.newTitle' }));
        const dialog = screen.getByRole('dialog', { name: 'settings.webhook.newTitle' });
        fireEvent.change(within(dialog).getByPlaceholderText('https://your-system.com/webhook'), {
            target: { value: 'https://receiver.test/fail' },
        });
        fireEvent.click(within(dialog).getAllByRole('checkbox')[1]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'common.create' }));

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not create'));
        expect(screen.getByRole('dialog', { name: 'settings.webhook.newTitle' })).toBeInTheDocument();
    });
});
