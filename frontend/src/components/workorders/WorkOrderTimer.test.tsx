import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimeEntry } from '../../types/timeEntry';
import { WorkOrderTimer } from './WorkOrderTimer';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const Motion = React.forwardRef<HTMLDivElement, Record<string, unknown>>(
        ({ children, initial: _initial, animate: _animate, ...props }, ref) => (
            <div ref={ref} {...props}>{children as React.ReactNode}</div>
        ),
    );
    Motion.displayName = 'Motion';
    return { motion: { div: Motion } };
});

function entry(overrides: Partial<TimeEntry> = {}): TimeEntry {
    return {
        id: 'entry-1',
        workOrderId: 'wo-1',
        technicianId: 'tech-1',
        technicianName: 'Ada',
        startTime: '2026-07-30T08:00:00.000Z',
        endTime: '2026-07-30T09:30:00.000Z',
        duration: 90,
        hourlyRate: 100,
        cost: 150,
        notes: 'Inspection complete',
        ...overrides,
    };
}

function baseProps() {
    return {
        workOrderId: 'wo-1',
        currentTechnicianId: 'tech-1',
        currentTechnicianName: 'Ada',
        hourlyRate: 120,
        onStart: vi.fn(),
        onStop: vi.fn(),
        onDelete: vi.fn(),
    };
}

describe('WorkOrderTimer', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('starts an empty timer and reflects loading safely', () => {
        const props = baseProps();
        const { rerender } = render(<WorkOrderTimer {...props} timeEntries={[]} />);

        expect(screen.getByText('workOrders.timerStopped')).toBeTruthy();
        expect(screen.queryByText('workOrders.timeHistory')).toBeNull();
        fireEvent.click(screen.getByText('workOrders.startTimer'));
        expect(props.onStart).toHaveBeenCalledOnce();

        rerender(<WorkOrderTimer {...props} timeEntries={[]} loading className="custom-timer" />);
        expect(screen.getByText('workOrders.startTimer').closest('button')?.disabled).toBe(true);
        expect(document.querySelector('.custom-timer')).toBeTruthy();
    });

    it('ticks an active timer and stops it with notes', () => {
        const props = baseProps();
        const active = entry({
            id: 'active',
            startTime: '2026-07-30T09:00:00.000Z',
            endTime: null,
            duration: 0,
            cost: 0,
            notes: undefined,
        });
        render(<WorkOrderTimer {...props} timeEntries={[active]} />);

        expect(screen.getByText('workOrders.timerRunning')).toBeTruthy();
        expect(screen.getByText('01:00')).toBeTruthy();
        expect(screen.getByText('$120.00')).toBeTruthy();
        fireEvent.change(screen.getByPlaceholderText('workOrders.stopNotesPlaceholder'), {
            target: { value: 'Paused for parts' },
        });
        act(() => {
            vi.advanceTimersByTime(60_000);
        });
        expect(screen.getByText('01:01')).toBeTruthy();
        fireEvent.click(screen.getByText('workOrders.stopTimer'));
        expect(props.onStop).toHaveBeenCalledWith('active', 'Paused for parts');
        expect(screen.getByPlaceholderText('workOrders.stopNotesPlaceholder')).toHaveValue('');
    });

    it('sorts history, edits durations, cancels edits, and confirms deletion', () => {
        const props = baseProps();
        const onUpdate = vi.fn();
        const older = entry({ id: 'older', technicianName: 'Older Tech', cost: 100, duration: 75 });
        const newer = entry({
            id: 'newer',
            technicianName: 'Newer Tech',
            startTime: '2026-07-30T09:00:00.000Z',
            endTime: '2026-07-30T09:30:00.000Z',
            notes: undefined,
            cost: 50,
            duration: 30,
        });
        const confirm = vi.fn()
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(true);
        vi.stubGlobal('confirm', confirm);
        render(
            <WorkOrderTimer
                {...props}
                timeEntries={[older, newer]}
                onUpdate={onUpdate}
            />,
        );

        expect(screen.getByText('workOrders.timeHistory')).toBeTruthy();
        expect(screen.getByText('workOrders.totalTime: 01:45')).toBeTruthy();
        expect(screen.getAllByText('$150.00').length).toBeGreaterThan(0);
        const names = screen.getAllByText(/Tech$/).map(node => node.textContent);
        expect(names).toEqual(['Newer Tech', 'Older Tech']);

        let buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[1]);
        const durationInput = screen.getByPlaceholderText('HH:MM');
        expect(durationInput).toHaveValue('00:30');
        fireEvent.change(durationInput, { target: { value: '02:15' } });
        const editControls = within(
            durationInput.parentElement?.parentElement as HTMLElement,
        ).getAllByRole('button');
        fireEvent.click(editControls[0]);
        expect(onUpdate).toHaveBeenCalledWith('newer', { duration: 135 });

        buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[1]);
        const secondInput = screen.getByPlaceholderText('HH:MM');
        fireEvent.change(secondInput, { target: { value: ':15' } });
        const cancelControls = within(
            secondInput.parentElement?.parentElement as HTMLElement,
        ).getAllByRole('button');
        fireEvent.click(cancelControls[1]);
        expect(screen.queryByPlaceholderText('HH:MM')).toBeNull();

        buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[2]);
        expect(props.onDelete).not.toHaveBeenCalled();
        fireEvent.click(buttons[2]);
        expect(props.onDelete).toHaveBeenCalledWith('newer');
        expect(confirm).toHaveBeenCalledWith('workOrders.confirmDeleteTimeEntry');
    });

    it('supports deletion without edit permission and parses sparse edit values', () => {
        const props = baseProps();
        const confirm = vi.fn().mockReturnValue(true);
        vi.stubGlobal('confirm', confirm);
        const { rerender } = render(
            <WorkOrderTimer {...props} timeEntries={[entry({ notes: undefined })]} />,
        );
        const buttons = screen.getAllByRole('button');
        expect(buttons).toHaveLength(2);
        fireEvent.click(buttons[1]);
        expect(props.onDelete).toHaveBeenCalledWith('entry-1');

        const onUpdate = vi.fn();
        rerender(
            <WorkOrderTimer
                {...props}
                timeEntries={[entry()]}
                onUpdate={onUpdate}
            />,
        );
        fireEvent.click(screen.getAllByRole('button')[1]);
        const input = screen.getByPlaceholderText('HH:MM');
        fireEvent.change(input, { target: { value: 'bad:' } });
        fireEvent.click(within(
            input.parentElement?.parentElement as HTMLElement,
        ).getAllByRole('button')[0]);
        expect(onUpdate).toHaveBeenCalledWith('entry-1', { duration: 0 });
    });
});
