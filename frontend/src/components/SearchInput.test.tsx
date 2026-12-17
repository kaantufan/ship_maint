import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SearchInput from './SearchInput';

describe('SearchInput', () => {
    it('uses the caller-provided translated label exactly', () => {
        render(<SearchInput value="" onChange={vi.fn()} placeholder="inventory.searchPlaceholder" />);

        const input = screen.getByRole('textbox', { name: 'inventory.searchPlaceholder' });
        expect(input).toHaveAttribute('placeholder', 'inventory.searchPlaceholder');
        expect(input).not.toHaveAttribute('aria-label', 'Search');
    });

    it('reports a burst of keystrokes once, after typing pauses', () => {
        vi.useFakeTimers();
        try {
            const onChange = vi.fn();
            render(<SearchInput value="" onChange={onChange} placeholder="search" debounceMs={300} />);
            const input = screen.getByRole('textbox', { name: 'search' });

            for (const text of ['T', 'TE', 'TES', 'TEST']) fireEvent.change(input, { target: { value: text } });
            expect(input).toHaveValue('TEST');
            expect(onChange).not.toHaveBeenCalled();

            act(() => { vi.advanceTimersByTime(300); });
            expect(onChange).toHaveBeenCalledTimes(1);
            expect(onChange).toHaveBeenCalledWith('TEST');
        } finally {
            vi.useRealTimers();
        }
    });

    it('follows the value when the page changes it (for example a reset)', () => {
        const { rerender } = render(<SearchInput value="pump" onChange={vi.fn()} placeholder="search" />);
        rerender(<SearchInput value="" onChange={vi.fn()} placeholder="search" />);
        expect(screen.getByRole('textbox', { name: 'search' })).toHaveValue('');
    });
});
