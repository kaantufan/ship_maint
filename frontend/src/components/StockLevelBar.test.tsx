import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import StockLevelBar from './StockLevelBar';

describe('StockLevelBar', () => {
    it.each([
        ['below minimum', '1', '2', 'bg-n-crit', 'text-n-crit'],
        ['between minimum and warning threshold', '2.5', '2', 'bg-n-warn', 'text-n-warn'],
        ['above warning threshold', '4', '2', 'bg-n-ok', 'text-n-ok'],
    ])('%s uses the matching semantic colour', (_label, current, min, barClass, labelClass) => {
        render(<StockLevelBar current={current} min={min} max="8" />);

        const progress = screen.getByRole('progressbar');
        expect(progress).toHaveClass(barClass);
        expect(progress.parentElement?.nextElementSibling).toHaveClass(labelClass);
        expect(progress).toHaveAttribute('aria-valuenow', current);
        expect(progress).toHaveAttribute('aria-valuemax', '8');
    });

    it('derives a safe ceiling and caps the percentage when max is omitted', () => {
        render(<StockLevelBar current="50" min="2" />);

        const progress = screen.getByRole('progressbar');
        // max defaults to max(min * 4, current * 1.5, 10) = 75.
        expect(progress).toHaveAttribute('aria-valuemax', '75');
        expect(progress).toHaveStyle({ width: '67%' });
        expect(screen.getByText('50')).toBeInTheDocument();
    });

    it('honours a caller-provided max below the current stock without invalid aria values', () => {
        render(<StockLevelBar current="12.345" min="1" max="10" />);

        const progress = screen.getByRole('progressbar');
        expect(progress).toHaveAttribute('aria-valuemax', '10');
        expect(progress).toHaveStyle({ width: '100%' });
        expect(screen.getByText('12.345')).toBeInTheDocument();
    });
});
