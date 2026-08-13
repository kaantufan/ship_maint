import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./components/Layout', () => ({ default: () => null }));
vi.mock('react-i18next', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-i18next')>()),
    useTranslation: () => ({ t: (key: string) => key }),
}));

import { PageLoader } from './App';

describe('PageLoader', () => {
    it('keeps one named main landmark and page heading while a lazy route suspends', () => {
        render(<PageLoader />);

        const heading = screen.getByRole('heading', { level: 1 });
        expect(heading).toHaveClass('sr-only');
        expect(heading).toHaveAccessibleName();

        const main = screen.getByRole('main');
        expect(main).toHaveAttribute('aria-busy', 'true');
        expect(main).toHaveAttribute('aria-labelledby', heading.id);
        expect(screen.getByRole('status')).toHaveAccessibleName(heading.textContent ?? '');
    });
});
