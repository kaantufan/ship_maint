import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({ supportAPI: { list: vi.fn(), get: vi.fn(), create: vi.fn(), reply: vi.fn() } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('i18next', () => ({ default: { exists: (key: string) => key === 'errors.SUPPORT_THREAD_RATE_LIMITED' || key === 'errors.generic', t: (key: string) => `translated:${key}`, language: 'tr', resolvedLanguage: 'tr' } }));
vi.mock('../services/api', () => ({ supportAPI: mocks.supportAPI }));

import Support from './Support';

const renderPage = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><Support /></QueryClientProvider>);

describe('Support page', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.supportAPI.list.mockResolvedValue([]);
    });

    it('says the message goes to Neryth support', async () => {
        render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Support /></QueryClientProvider>);

        expect(screen.getByRole('heading', { level: 1, name: 'feedback.support.title' })).toBeInTheDocument();
        expect(screen.getByText('feedback.support.intro')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 2, name: 'feedback.support.newThread' })).toBeInTheDocument();
        expect(await screen.findByText('feedback.support.empty')).toBeInTheDocument();
    });

    it('shows the translated rate-limit error and keeps what the user wrote', async () => {
        mocks.supportAPI.create.mockRejectedValue({ response: { status: 429, data: { error: { code: 'SUPPORT_THREAD_RATE_LIMITED', message: 'Too many support requests. Please try again later.' } } } });
        renderPage();

        fireEvent.change(screen.getByLabelText('feedback.support.subject'), { target: { value: 'Pump alarm' } });
        fireEvent.change(screen.getByLabelText('feedback.support.message'), { target: { value: 'It beeps every hour.' } });
        fireEvent.click(screen.getByRole('button', { name: 'feedback.support.send' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('translated:errors.SUPPORT_THREAD_RATE_LIMITED');
        expect(screen.getByLabelText('feedback.support.subject')).toHaveValue('Pump alarm');
        expect(screen.getByLabelText('feedback.support.message')).toHaveValue('It beeps every hour.');
    });

    it('names the action when the failure has no known code', async () => {
        mocks.supportAPI.create.mockRejectedValue(new Error('offline'));
        renderPage();

        fireEvent.change(screen.getByLabelText('feedback.support.subject'), { target: { value: 'Pump alarm' } });
        fireEvent.change(screen.getByLabelText('feedback.support.message'), { target: { value: 'It beeps.' } });
        fireEvent.click(screen.getByRole('button', { name: 'feedback.support.send' }));

        expect(await screen.findByRole('alert')).toHaveTextContent('feedback.support.sendFailed');
    });
});
