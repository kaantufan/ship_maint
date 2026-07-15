import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RequireCapability from './RequireCapability';
import { CAPABILITY_KEYS } from '../config/capabilityRegistry';

const { mockCapabilities } = vi.hoisted(() => ({
    mockCapabilities: {
        capabilities: {} as Record<string, boolean>,
        facilityId: 'facility-a' as string | null,
        isLoading: false,
        isFetching: false,
        hasAuthoritativeSnapshot: true,
    },
}));

vi.mock('../hooks/useCapabilities', () => ({
    useCapabilities: () => mockCapabilities,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

describe('RequireCapability', () => {
    beforeEach(() => {
        mockCapabilities.capabilities = {};
        mockCapabilities.facilityId = 'facility-a';
        mockCapabilities.isLoading = false;
        mockCapabilities.isFetching = false;
        mockCapabilities.hasAuthoritativeSnapshot = true;
    });

    it('renders children only for an explicit server capability', () => {
        mockCapabilities.capabilities = { [CAPABILITY_KEYS.WORK_ORDERS_READ]: true };
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <RequireCapability capability={CAPABILITY_KEYS.WORK_ORDERS_READ} facilityContext="required">
                    <p>protected content</p>
                </RequireCapability>
            </MemoryRouter>,
        );
        expect(screen.getByText('protected content')).toBeInTheDocument();
    });

    it('renders an accessible denial without redirecting when capability is missing', () => {
        render(
            <MemoryRouter initialEntries={['/work-orders']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <RequireCapability capability={CAPABILITY_KEYS.WORK_ORDERS_READ} facilityContext="required">
                    <p>protected content</p>
                </RequireCapability>
            </MemoryRouter>,
        );
        expect(screen.queryByText('protected content')).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.getByRole('link')).toHaveAttribute('href', '/');
    });

    it('does not render stale protected content while loading', () => {
        mockCapabilities.isLoading = true;
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <RequireCapability capability={CAPABILITY_KEYS.WORK_ORDERS_READ}>
                    <p>protected content</p>
                </RequireCapability>
            </MemoryRouter>,
        );
        expect(screen.queryByText('protected content')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});
