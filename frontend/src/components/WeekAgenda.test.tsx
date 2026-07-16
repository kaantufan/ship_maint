import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-router-dom')>()),
    useNavigate: () => navigate,
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('../lib/dateLocale', () => ({ getDateLocale: () => undefined }));

import WeekAgenda from './WeekAgenda';

const overdue = [
    { id: 'overdue-1', title: 'Overdue inspection', date: '2026-07-14T10:00:00', type: 'overdue' as const, daysOverdue: 2, facility: 'Dock' },
];
const upcoming = [
    { id: 'upcoming-1', title: 'Planned service', date: '2026-07-15T11:00:00', type: 'upcoming' as const, daysRemaining: 3, system: 'Engine' },
    { id: 'outside', title: 'Outside week', date: '2026-08-20T11:00:00', type: 'upcoming' as const, daysRemaining: 10 },
];

function renderAgenda(items = { overdue, upcoming }) {
    return render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <WeekAgenda {...items} />
        </MemoryRouter>,
    );
}

describe('WeekAgenda', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-15T09:00:00'));
        navigate.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders only the current week, prioritises overdue items, and opens maintenance on item click', () => {
        renderAgenda();

        expect(screen.getByText('Overdue inspection')).toBeInTheDocument();
        expect(screen.getByText('Planned service')).toBeInTheDocument();
        expect(screen.queryByText('Outside week')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Overdue inspection/ }));
        expect(navigate).toHaveBeenCalledWith('/maintenance');
    });

    it('switches to a selected day and returns to the week view', () => {
        renderAgenda();

        const dayButton = screen.getAllByRole('button').find((button) => button.getAttribute('title')?.includes('14'));
        expect(dayButton).toBeDefined();
        fireEvent.click(dayButton!);

        expect(screen.getByText(/14 July/)).toBeInTheDocument();
        expect(screen.getByText('calendar.week')).toBeInTheDocument();
        expect(screen.getByText('Overdue inspection')).toBeInTheDocument();
        expect(screen.queryByText('Planned service')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'calendar.week' }));
        expect(screen.queryByText(/14 July/)).not.toBeInTheDocument();
        expect(screen.getByText('Planned service')).toBeInTheDocument();
    });

    it('moves between weeks and can return to today', () => {
        renderAgenda();
        const next = screen.getByRole('button', { name: 'calendar.nextWeek' });
        fireEvent.click(next);

        expect(screen.queryByText('Overdue inspection')).not.toBeInTheDocument();
        expect(screen.queryByText('Planned service')).not.toBeInTheDocument();
        expect(screen.getByText('dashboard.noEventsThisWeek')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'calendar.today' }));
        expect(screen.getByText('Overdue inspection')).toBeInTheDocument();
    });

    it('shows the selected-day empty state when a day has no records', () => {
        renderAgenda({ overdue: [], upcoming: [] });
        const dayButton = screen.getAllByRole('button').find((button) => button.getAttribute('title')?.includes('14'));
        fireEvent.click(dayButton!);
        expect(screen.getByText('calendar.noPlanned')).toBeInTheDocument();
    });
});
