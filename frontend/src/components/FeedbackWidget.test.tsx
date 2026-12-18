import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('../services/api/feedback', () => ({ feedbackAPI: { create: vi.fn() } }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import FeedbackWidget, { OPEN_FEEDBACK_EVENT } from './FeedbackWidget';

describe('FeedbackWidget support entry point', () => {
    it('links every tenant user to the Neryth support page and closes the panel', async () => {
        render(
            <MemoryRouter initialEntries={['/dashboard']}>
                <Routes>
                    <Route path="/dashboard" element={<FeedbackWidget hideTrigger />} />
                    <Route path="/support" element={<p>support page</p>} />
                </Routes>
            </MemoryRouter>,
        );
        act(() => { window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT)); });

        const link = await screen.findByRole('link', { name: 'feedback.contactSupport' });
        expect(link).toHaveAttribute('href', '/support');
        fireEvent.click(link);
        expect(await screen.findByText('support page')).toBeInTheDocument();
    });
});
