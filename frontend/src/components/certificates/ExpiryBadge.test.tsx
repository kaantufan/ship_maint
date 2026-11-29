import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => `t:${key}` }) }));

import { CertificateStatusBadge } from './ExpiryBadge';

describe('CertificateStatusBadge', () => {
    it.each([
        ['ACTIVE', 'certificates.active'],
        ['EXPIRING_SOON', 'certificates.expiringSoon'],
        ['EXPIRED', 'certificates.expired'],
        ['RENEWED', 'certificates.renewed'],
        ['SUSPENDED', 'certificates.suspended'],
    ])('labels %s through i18n', (status, key) => {
        render(<CertificateStatusBadge status={status} />);
        expect(screen.getByText(`t:${key}`)).toBeInTheDocument();
    });
});
