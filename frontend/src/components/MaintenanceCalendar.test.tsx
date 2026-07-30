import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const translation = vi.hoisted(() => ({
    useFallbackArrays: false,
}));

vi.mock('react-i18next', () => ({
    initReactI18next: {
        type: '3rdParty',
        init: () => undefined,
    },
    useTranslation: () => ({
        t: (key: string, options?: Record<string, unknown>) => {
            if (key === 'calendar.weekdays') {
                return translation.useFallbackArrays
                    ? undefined
                    : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
            }
            if (key === 'calendar.months') {
                return translation.useFallbackArrays
                    ? undefined
                    : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            }
            if (options?.count !== undefined) return `${key}:${options.count}`;
            return key;
        },
    }),
}));

import MaintenanceCalendar from './MaintenanceCalendar';

function dayButton(day: string) {
    const candidates = screen.getAllByRole('button', { name: day });
    return candidates.find((button) => !button.className.includes('opacity-20'))
        ?? candidates[0];
}

describe('MaintenanceCalendar', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-15T12:00:00.000Z'));
        translation.useFallbackArrays = false;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders all event severities and selected-day details', () => {
        render(
            <MaintenanceCalendar
                overdue={[
                    {
                        id: 'overdue-today',
                        title: 'Overdue today',
                        date: '2026-04-15T08:00:00.000Z',
                        facility: 'Vessel',
                        system: 'Engine',
                        type: 'overdue',
                        daysOverdue: 2,
                    },
                    {
                        id: 'overdue-only',
                        title: '',
                        date: '2026-04-12T08:00:00.000Z',
                        facility: 'Vessel',
                        type: 'overdue',
                    },
                    {
                        id: 'ignored-overdue',
                        title: 'No date',
                        date: '',
                        type: 'overdue',
                    },
                ]}
                upcoming={[
                    {
                        id: 'urgent',
                        title: 'Urgent',
                        date: '2026-04-15T09:00:00.000Z',
                        type: 'upcoming',
                        daysRemaining: 3,
                    },
                    {
                        id: 'warning',
                        title: 'Warning',
                        date: '2026-04-20T09:00:00.000Z',
                        type: 'upcoming',
                        daysRemaining: 7,
                    },
                    {
                        id: 'normal',
                        title: 'Normal',
                        date: '2026-04-25T09:00:00.000Z',
                        type: 'upcoming',
                        daysRemaining: 12,
                    },
                    {
                        id: 'ignored-upcoming',
                        title: 'No date',
                        date: '',
                        type: 'upcoming',
                    },
                ]}
            />,
        );
        expect(screen.getByText('calendar.overdue')).toBeTruthy();
        expect(screen.getByText('calendar.upcoming')).toBeTruthy();

        fireEvent.click(dayButton('15'));
        expect(screen.getByText('Overdue today')).toBeTruthy();
        expect(screen.getByText('Urgent')).toBeTruthy();
        expect(screen.getByText('calendar.daysOverdue:2')).toBeTruthy();
        expect(screen.getByText('calendar.daysRemaining:3')).toBeTruthy();

        // Clicking the selected day toggles its details off.
        fireEvent.click(dayButton('15'));
        expect(screen.queryByText('Overdue today')).toBeNull();

        fireEvent.click(dayButton('12'));
        expect(screen.getByText('overdue-only')).toBeTruthy();
        fireEvent.click(dayButton('20'));
        expect(screen.getByText('calendar.daysRemaining:7')).toBeTruthy();
        fireEvent.click(dayButton('25'));
        expect(screen.getByText('calendar.daysRemaining:12')).toBeTruthy();
    });

    it('navigates month/year, selects an empty day, and returns to today', () => {
        render(<MaintenanceCalendar upcoming={[]} overdue={[]} />);
        const selects = screen.getAllByRole('combobox');
        fireEvent.change(selects[0], { target: { value: '5' } });
        expect((selects[0] as HTMLSelectElement).value).toBe('5');
        fireEvent.change(selects[1], { target: { value: '2027' } });
        expect((selects[1] as HTMLSelectElement).value).toBe('2027');

        const buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[1]);
        fireEvent.click(buttons[2]);
        fireEvent.click(screen.getByRole('button', { name: 'calendar.today' }));
        fireEvent.click(dayButton('10'));
        expect(screen.getByText('calendar.noPlanned')).toBeTruthy();
    });

    it('uses built-in weekday/month fallbacks and tolerates absent event arrays', () => {
        translation.useFallbackArrays = true;
        render(
            <MaintenanceCalendar
                upcoming={undefined as any}
                overdue={undefined as any}
            />,
        );
        expect(screen.getByText('April', { exact: false })).toBeTruthy();
        expect(screen.getByText('Mon')).toBeTruthy();
    });
});
