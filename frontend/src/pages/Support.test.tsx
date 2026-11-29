import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('../services/api', () => ({ supportAPI: { list: vi.fn().mockResolvedValue([]), get: vi.fn(), create: vi.fn(), reply: vi.fn() } }));

import Support from './Support';

describe('Support page', () => {
    it('says the message goes to Neryth support', async () => {
        render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Support /></QueryClientProvider>);

        expect(screen.getByRole('heading', { level: 1, name: 'feedback.support.title' })).toBeInTheDocument();
        expect(screen.getByText('feedback.support.intro')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'feedback.support.newThread' })).toBeInTheDocument();
        expect(await screen.findByText('feedback.support.empty')).toBeInTheDocument();
    });
});
