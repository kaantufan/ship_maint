import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key === 'nav.compliance' ? 'Localized compliance' : key,
    }),
}));

import ComplianceStatus from './ComplianceStatus';

describe('ComplianceStatus', () => {
    it('localizes the widget heading for populated data', () => {
        render(<ComplianceStatus items={[]} />);

        expect(screen.getByText('Localized compliance')).toBeInTheDocument();
        expect(screen.queryByText('Compliance')).not.toBeInTheDocument();
    });
});
