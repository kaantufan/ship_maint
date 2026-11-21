import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
    }),
}));

import SubscriptionManage from './SubscriptionManage';

describe('Subscription management page', () => {
    it('explains that paid subscriptions are unavailable without exposing prices or actionable checkout links', () => {
        render(<MemoryRouter><SubscriptionManage /></MemoryRouter>);

        expect(screen.getByRole('heading', { name: 'subscription.manage.title' })).toBeVisible();
        expect(screen.getByText('subscription.manage.unavailableTitle')).toBeVisible();
        expect(screen.getByText('subscription.manage.unavailableBody')).toBeVisible();
        expect(screen.getByRole('link', { name: 'subscription.manage.back' })).toHaveAttribute('href', '/settings/subscription');
        expect(screen.queryByRole('link', { name: 'subscription.manage.requestUpgrade' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'subscription.manage.requestCancellation' })).not.toBeInTheDocument();
        expect(document.body).not.toHaveTextContent(/\$|€|£|checkout|payment/i);
    });
});
