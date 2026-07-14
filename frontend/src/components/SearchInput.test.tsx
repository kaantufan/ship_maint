import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SearchInput from './SearchInput';

describe('SearchInput', () => {
    it('uses the caller-provided translated label exactly', () => {
        render(<SearchInput value="" onChange={vi.fn()} placeholder="inventory.searchPlaceholder" />);

        const input = screen.getByRole('textbox', { name: 'inventory.searchPlaceholder' });
        expect(input).toHaveAttribute('placeholder', 'inventory.searchPlaceholder');
        expect(input).not.toHaveAttribute('aria-label', 'Search');
    });
});
