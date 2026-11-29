import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, options?: { count?: number }) => options?.count !== undefined ? `${key}:${options.count}` : key,
    }),
}));

import CertificatesExpiring from './CertificatesExpiring';

describe('CertificatesExpiring', () => {
    it('shows already expired certificates instead of the empty state', () => {
        render(<CertificatesExpiring count={0} expiredCount={2} />);

        expect(screen.getByText('dashboard.expiredCerts:2')).toBeInTheDocument();
        expect(screen.queryByText('dashboard.noUpcomingExpirations')).not.toBeInTheDocument();
    });

    it('keeps the empty state when nothing is expiring or expired', () => {
        render(<CertificatesExpiring count={0} />);

        expect(screen.getByText('dashboard.noUpcomingExpirations')).toBeInTheDocument();
        expect(screen.queryByText(/dashboard\.expiredCerts/)).not.toBeInTheDocument();
    });
});
