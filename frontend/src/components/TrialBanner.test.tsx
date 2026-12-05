import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import TrialBanner from './TrialBanner';
import { useAuthStore, type User } from '../store/authStore';

const asRole = (role: User['role']) => useAuthStore.setState({ user: { id: 'u', email: 'u@example.com', name: 'U', role, companyId: 'c', companyName: 'C' } });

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
        asRole('ADMIN');
        render(
            <MemoryRouter>
                <TrialBanner trialEndsAt="2099-01-01T00:00:00.000Z" status="trial" />
            </MemoryRouter>,
        );

        expect(await screen.findByRole('link')).toHaveAttribute('href', '/settings/subscription/unavailable');
    });

    it('hides the ADMIN-only subscription link from other roles', () => {
        asRole('MANAGER');
        render(
            <MemoryRouter>
                <TrialBanner trialEndsAt="2099-01-01T00:00:00.000Z" status="trial" />
            </MemoryRouter>,
        );

        expect(screen.getByText('trial.daysLeft')).toBeInTheDocument();
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('is never shown for the Free plan, even if the company still carries a trial status', () => {
        asRole('ADMIN');
        const { container } = render(
            <MemoryRouter>
                <TrialBanner trialEndsAt="2099-01-01T00:00:00.000Z" plan="free" status="trial" />
            </MemoryRouter>,
        );

        expect(container).toBeEmptyDOMElement();
    });

    it('counts down the Fleet Pilot (evaluation plan) in its own words', () => {
        asRole('ADMIN');
        render(
            <MemoryRouter>
                <TrialBanner trialEndsAt="2099-01-01T00:00:00.000Z" plan="evaluation" status="trial" />
            </MemoryRouter>,
        );

        expect(screen.getByText('trial.pilotDaysLeft')).toBeInTheDocument();
        expect(en.trial.pilotDaysLeft).toContain('Fleet Pilot');
        expect(tr.trial.pilotDaysLeft).toContain('Filo pilotu');
        expect(tr.trial.pilotDaysLeft).toContain('{{count}}');
    });

    it('names the Fleet Pilot when it has ended', () => {
        asRole('ADMIN');
        render(
            <MemoryRouter>
                <TrialBanner trialEndsAt="2000-01-01T00:00:00.000Z" plan="evaluation" status="trial" />
            </MemoryRouter>,
        );

        expect(screen.getByText('trial.pilotExpired')).toBeInTheDocument();
    });
});
