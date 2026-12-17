import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from './button';

describe('Button loading', () => {
    it('keeps the label and icons in place (width unchanged) and overlays a spinner', () => {
        render(<Button loading leftIcon={<i data-testid="icon" />}>Save</Button>);
        const button = screen.getByRole('button', { name: 'Save' });
        expect(button).toHaveAttribute('aria-busy', 'true');
        expect(button).toBeDisabled();
        expect(button).toHaveClass('is-loading');
        expect(screen.getByTestId('icon')).toBeInTheDocument();
        expect(button.querySelector('.btn-spinner')).not.toBeNull();
    });

    it('is not marked busy when idle', () => {
        render(<Button>Save</Button>);
        const button = screen.getByRole('button', { name: 'Save' });
        expect(button).not.toHaveAttribute('aria-busy');
        expect(button).not.toHaveClass('is-loading');
        expect(button.querySelector('.btn-spinner')).toBeNull();
    });
});
