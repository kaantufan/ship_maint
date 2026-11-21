import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DatePicker, DatePickerCalendar } from './datepicker';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

describe('DatePickerCalendar accessibility', () => {
    it('navigates months through named controls', () => {
        render(
            <DatePicker defaultMonth={new Date(2026, 5, 15)}>
                <DatePickerCalendar />
            </DatePicker>,
        );
        expect(screen.getByText('June 2026')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.nextMonth' }));
        expect(screen.getByText('July 2026')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'common.previousMonth' }));
        fireEvent.click(screen.getByRole('button', { name: 'common.previousMonth' }));
        expect(screen.getByText('May 2026')).toBeInTheDocument();
    });

    it('exposes each day as a labelled toggle and reports the selected date', () => {
        const onSelect = vi.fn();
        const selected = new Date(2026, 5, 10);
        render(
            <DatePicker defaultMonth={new Date(2026, 5, 1)} selected={selected} onSelect={onSelect}>
                <DatePickerCalendar />
            </DatePicker>,
        );

        const day10 = screen.getByRole('button', { name: new Date(2026, 5, 10).toLocaleDateString() });
        const day11 = screen.getByRole('button', { name: new Date(2026, 5, 11).toLocaleDateString() });
        expect(day10).toHaveAttribute('aria-pressed', 'true');
        expect(day11).toHaveAttribute('aria-pressed', 'false');

        fireEvent.click(day11);

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect.mock.calls[0][0]).toEqual(new Date(2026, 5, 11));
    });
});
