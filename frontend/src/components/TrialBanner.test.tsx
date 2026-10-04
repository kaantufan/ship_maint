import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import TrialBanner from './TrialBanner';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
    Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

describe('TrialBanner copy contract', () => {
    it('describes the evaluation period without falsely naming the Pro plan', () => {
        expect(en.trial.daysLeft).not.toMatch(/\bPro\b/i);
        expect(tr.trial.daysLeft).not.toMatch(/\bPro\b/i);
        expect(en.trial.daysLeft).toContain('{{count}}');
        expect(tr.trial.daysLeft).toContain('{{count}}');
    });

    it('routes plan changes to the dedicated subscription management page', async () => {
        render(
            <MemoryRouter>
                <TrialBanner trialEndsAt="2099-01-01T00:00:00.000Z" status="trial" />
            </MemoryRouter>,
        );

        expect(await screen.findByRole('link')).toHaveAttribute('href', '/settings/subscription/unavailable');
    });
});
