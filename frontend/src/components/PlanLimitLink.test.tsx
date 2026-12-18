import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PlanLimitLink from './PlanLimitLink';
import { useAuthStore, type User } from '../store/authStore';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

const asRole = (role: User['role']) => useAuthStore.setState({ user: { id: 'u', email: 'u@example.com', name: 'U', role, companyId: 'c', companyName: 'C' } });
// The shape the API client leaves on a rejected request (services/client.ts sets errorCode).
const apiError = (code: string) => ({ response: { status: 403, data: { error: `localized ${code}`, errorCode: code } } });

const renderLink = (error: unknown, withReason = false) => render(<MemoryRouter><PlanLimitLink error={error} withReason={withReason} /></MemoryRouter>);

describe('PlanLimitLink', () => {
    it.each(['FACILITY_LIMIT_REACHED', 'USER_LIMIT_REACHED', 'EQUIPMENT_LIMIT_REACHED', 'SUBSCRIPTION_LIMIT_REACHED'])(
        'leads an admin from %s to the packages',
        (code) => {
            asRole('ADMIN');
            renderLink(apiError(code));
            expect(screen.getByRole('link', { name: 'subscription.contactUpgrade' })).toHaveAttribute('href', '/settings/subscription');
        },
    );

    it('shows nothing to roles that cannot open the subscription page', () => {
        asRole('MANAGER');
        const { container } = renderLink(apiError('FACILITY_LIMIT_REACHED'));
        expect(container).toBeEmptyDOMElement();
    });

    it.each([
        ['the per-user device limit', apiError('DEVICE_LIMIT_REACHED')],
        ['other refusals', apiError('FORBIDDEN')],
        ['no error', null],
    ])('shows nothing for %s', (_label, error) => {
        asRole('ADMIN');
        const { container } = renderLink(error);
        expect(container).toBeEmptyDOMElement();
    });

    it('inside a dialog announces the limit beside the link, since the toast is outside the modal', () => {
        asRole('ADMIN');
        renderLink(apiError('EQUIPMENT_LIMIT_REACHED'), true);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('localized EQUIPMENT_LIMIT_REACHED');
        expect(within(alert).getByRole('link', { name: 'subscription.contactUpgrade' })).toBeInTheDocument();
    });

    it('still gives the reason to roles without the packages page, just without the link', () => {
        asRole('MANAGER');
        renderLink(apiError('EQUIPMENT_LIMIT_REACHED'), true);
        expect(screen.getByRole('alert')).toHaveTextContent('localized EQUIPMENT_LIMIT_REACHED');
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
    });

    it('adds nothing to a dialog for errors that are not package limits', () => {
        asRole('ADMIN');
        const { container } = renderLink(apiError('FORBIDDEN'), true);
        expect(container).toBeEmptyDOMElement();
    });
});
