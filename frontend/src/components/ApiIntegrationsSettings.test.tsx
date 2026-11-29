import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { isModuleHidden } from '../config/capabilityRegistry';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('../services/api', () => ({
    apiKeysAPI: { list: vi.fn().mockResolvedValue([]), revoke: vi.fn(), create: vi.fn() },
    webhooksAPI: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));

import ApiIntegrationsSettings from './ApiIntegrationsSettings';

describe('ApiIntegrationsSettings', () => {
    it('offers the webhook section only while the webhooks module is not hidden', async () => {
        render(
            <QueryClientProvider client={new QueryClient()}>
                <ApiIntegrationsSettings />
            </QueryClientProvider>,
        );

        expect(await screen.findByText('settings.newKey')).toBeInTheDocument();
        const hidden = isModuleHidden('webhooks');
        expect(screen.queryByRole('button', { name: 'settings.webhooks' }) !== null).toBe(!hidden);
        expect(screen.getByText(hidden ? 'settings.apiKeysOnlySubtitle' : 'settings.apiSubtitle')).toBeInTheDocument();
    });
});
