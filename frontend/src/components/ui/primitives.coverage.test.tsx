import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CircularProgress,
    Progress,
    Stepper,
} from './progress';
import {
    DateInput,
    DatePicker,
    DatePickerCalendar,
} from './datepicker';
import { Switch } from './switch';
import {
    ToastProvider,
    toast,
    useToast,
} from './toast';

describe('progress primitives', () => {
    it('renders clamped, indeterminate, labelled, and styled linear progress', () => {
        const { rerender } = render(
            <Progress
                value={150}
                max={100}
                label="Upload"
                showValue
                size="sm"
                variant="success"
                data-testid="progress"
            />,
        );
        expect(screen.getByText('Upload')).toBeTruthy();
        expect(screen.getByText('100%')).toBeTruthy();

        rerender(
            <Progress
                value={-20}
                max={100}
                indeterminate
                size="lg"
                variant="warning"
            />,
        );
        expect(screen.queryByText('0%')).toBeNull();

        rerender(
            <Progress
                value={25}
                variant="error"
                size="md"
                showValue
            />,
        );
        expect(screen.getByText('25%')).toBeTruthy();

        rerender(<Progress data-testid="progress" />);
        expect(screen.getByTestId('progress')).toBeTruthy();
    });

    it('renders every circular state and clamps visible values', () => {
        const { rerender, container } = render(
            <CircularProgress
                value={150}
                max={100}
                variant="success"
                showValue
                size={48}
                strokeWidth={6}
            />,
        );
        expect(screen.getByText('100%')).toBeTruthy();

        rerender(
            <CircularProgress
                value={-10}
                variant="warning"
                indeterminate
            />,
        );
        expect(container.querySelector('circle')?.getAttribute('r')).toBeTruthy();

        rerender(<CircularProgress value={50} variant="error" showValue />);
        expect(screen.getByText('50%')).toBeTruthy();

        rerender(<CircularProgress />);
        expect(container.querySelector('svg')).toBeTruthy();
    });

    it('renders horizontal and vertical stepper branches', () => {
        const steps = [
            { label: 'Started', description: 'Open' },
            { label: 'Working' },
            { label: 'Done', description: 'Closed' },
        ];
        const { rerender } = render(
            <Stepper steps={steps} currentStep={1} />,
        );
        expect(screen.getByText('Started')).toBeTruthy();
        expect(screen.getByText('Working')).toBeTruthy();
        expect(screen.getByText('Done')).toBeTruthy();

        rerender(
            <Stepper
                steps={steps}
                currentStep={0}
                orientation="vertical"
            />,
        );
        expect(screen.getByText('Open')).toBeTruthy();
        expect(screen.getByText('Closed')).toBeTruthy();
    });
});

describe('switch primitive', () => {
    it('supports uncontrolled click and keyboard toggles', () => {
        const onCheckedChange = vi.fn();
        render(
            <Switch
                defaultChecked
                onCheckedChange={onCheckedChange}
                label="Alerts"
                description="Send notifications"
                size="sm"
                id="alerts"
            />,
        );
        const control = screen.getByRole('switch', { name: 'Alerts' });
        expect(control.getAttribute('aria-checked')).toBe('true');
        fireEvent.click(control);
        expect(control.getAttribute('aria-checked')).toBe('false');
        fireEvent.keyDown(control, { key: 'Enter' });
        fireEvent.keyDown(control, { key: ' ' });
        fireEvent.keyDown(control, { key: 'ArrowRight' });
        expect(onCheckedChange).toHaveBeenCalledTimes(3);
    });

    it('supports controlled, bare, disabled, and every size branch', () => {
        const onCheckedChange = vi.fn();
        const { rerender } = render(
            <Switch
                checked={false}
                onCheckedChange={onCheckedChange}
                size="lg"
            />,
        );
        const control = screen.getByRole('switch');
        fireEvent.click(control);
        expect(onCheckedChange).toHaveBeenCalledWith(true);
        expect(control.getAttribute('aria-checked')).toBe('false');

        rerender(
            <Switch
                checked
                disabled
                onCheckedChange={onCheckedChange}
                size="md"
                description="Read only"
            />,
        );
        fireEvent.click(screen.getByRole('switch'));
        fireEvent.keyDown(screen.getByRole('switch'), { key: 'Enter' });
        expect(onCheckedChange).toHaveBeenCalledTimes(1);
        expect(screen.getByText('Read only')).toBeTruthy();
    });
});

describe('date picker primitives', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-15T12:00:00.000Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('requires calendar context', () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(() => render(<DatePickerCalendar />)).toThrow(
            'DatePickerCalendar must be used within DatePicker',
        );
        consoleError.mockRestore();
    });

    it('navigates months and selects selected, today, and ordinary dates', () => {
        const onSelect = vi.fn();
        const { rerender } = render(
            <DatePicker
                selected={new Date(2026, 3, 10)}
                defaultMonth={new Date(2026, 3, 1)}
                onSelect={onSelect}
            >
                <DatePickerCalendar data-testid="calendar" />
            </DatePicker>,
        );
        expect(screen.getByText('April 2026')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: '10' }));
        expect(onSelect).toHaveBeenCalledWith(new Date(2026, 3, 10));

        const headerButtons = screen.getAllByRole('button').filter((button) => (
            button.textContent === ''
        ));
        fireEvent.click(headerButtons[0]);
        expect(screen.getByText('March 2026')).toBeTruthy();
        fireEvent.click(headerButtons[1]);
        expect(screen.getByText('April 2026')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: '15' }));
        fireEvent.click(screen.getByRole('button', { name: '20' }));
        expect(onSelect).toHaveBeenCalledTimes(3);

        // November 2026 starts on Sunday and covers the alternate offset branch.
        rerender(
            <DatePicker key="november" defaultMonth={new Date(2026, 10, 1)}>
                <DatePickerCalendar />
            </DatePicker>,
        );
        expect(screen.getByText('November 2026')).toBeTruthy();
    });

    it('opens, formats, selects, toggles, and outside-closes date input', () => {
        const onChange = vi.fn();
        const { rerender } = render(
            <DateInput
                value={new Date(2026, 3, 15)}
                onChange={onChange}
                placeholder="Pick"
            />,
        );
        let input = screen.getByRole('textbox') as HTMLInputElement;
        expect(input.value).toContain('2026');

        fireEvent.click(input);
        fireEvent.click(screen.getByRole('button', { name: '20' }));
        expect(onChange).toHaveBeenCalledWith(new Date(2026, 3, 20));

        rerender(<DateInput value={null} onChange={onChange} placeholder="Pick" />);
        input = screen.getByRole('textbox') as HTMLInputElement;
        expect(input.value).toBe('');
        fireEvent.click(input);
        fireEvent.click(input);
        fireEvent.click(input);
        fireEvent.mouseDown(document.body);
        expect(screen.queryByText(/2026/)).toBeNull();
    });
});

function ToastHarness() {
    const { addToast, removeToast, updateToast, toasts } = useToast();
    return (
        <div>
            <button onClick={() => {
                const id = addToast({
                    title: 'Default title',
                    description: 'Default body',
                    duration: 50,
                    action: { label: 'Undo', onClick: vi.fn() },
                });
                updateToast(id, { description: 'Updated body' });
            }}>
                Add default
            </button>
            <button onClick={() => addToast({ title: 'Success', variant: 'success' })}>
                Add success
            </button>
            <button onClick={() => addToast({ title: 'Warning', variant: 'warning' })}>
                Add warning
            </button>
            <button onClick={() => addToast({ title: 'Error', variant: 'error' })}>
                Add error
            </button>
            <button onClick={() => {
                if (toasts[0]) removeToast(toasts[0].id);
            }}>
                Remove first
            </button>
        </div>
    );
}

describe('toast primitives', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('crypto', {
            randomUUID: vi.fn()
                .mockReturnValueOnce('default-111111111')
                .mockReturnValueOnce('success-222222222')
                .mockReturnValueOnce('warning-333333333')
                .mockReturnValueOnce('error-444444444'),
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('requires a provider', () => {
        function InvalidConsumer() {
            useToast();
            return null;
        }
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(() => render(<InvalidConsumer />)).toThrow(
            'useToast must be used within ToastProvider',
        );
        consoleError.mockRestore();
    });

    it('adds, updates, acts on, closes, and expires every variant', () => {
        render(
            <ToastProvider>
                <ToastHarness />
            </ToastProvider>,
        );
        fireEvent.click(screen.getByText('Add default'));
        expect(screen.getByText('Updated body')).toBeTruthy();
        fireEvent.click(screen.getByText('Undo'));

        fireEvent.click(screen.getByText('Add success'));
        fireEvent.click(screen.getByText('Add warning'));
        fireEvent.click(screen.getByText('Add error'));
        expect(screen.getByText('Success')).toBeTruthy();
        expect(screen.getByText('Warning')).toBeTruthy();
        expect(screen.getByText('Error')).toBeTruthy();

        fireEvent.click(screen.getAllByLabelText('notifications.close')[0]);
        fireEvent.click(screen.getByText('Remove first'));

        act(() => {
            vi.runAllTimers();
        });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('dispatches the external toast event', () => {
        const listener = vi.fn();
        window.addEventListener('neryth-toast', listener);
        toast({ title: 'External', variant: 'success' });
        expect(listener).toHaveBeenCalledTimes(1);
        window.removeEventListener('neryth-toast', listener);
    });
});
