import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import RouteLoadingState from './RouteLoadingState';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

describe('RouteLoadingState', () => {
    it('preserves the page heading while exposing a named busy status', () => {
        render(<RouteLoadingState />);

        const heading = screen.getByRole('heading', { level: 1 });
        expect(heading).toHaveClass('sr-only');
        expect(heading).toHaveAccessibleName('common.loading');

        const status = screen.getByRole('status');
        expect(status).toHaveAttribute('aria-busy', 'true');
        expect(status).toHaveAttribute('aria-labelledby', heading.id);
        expect(status).toHaveAccessibleName('common.loading');
        expect(screen.queryByRole('main')).not.toBeInTheDocument();
    });
});
