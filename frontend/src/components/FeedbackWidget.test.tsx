import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createFeedback, toastError } = vi.hoisted(() => ({
    createFeedback: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('../services/api/feedback', () => ({
    feedbackAPI: { create: createFeedback },
}));
vi.mock('react-hot-toast', () => ({
    default: { error: toastError },
}));
vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('framer-motion', async () => {
    const React = await vi.importActual<typeof import('react')>('react');
    const make = (tag: 'div' | 'button') => React.forwardRef<
        HTMLElement,
        Record<string, unknown>
    >(({ children, initial: _initial, animate: _animate, exit: _exit,
        transition: _transition, whileTap: _whileTap, ...props }, ref) => (
        React.createElement(tag, { ...props, ref }, children as React.ReactNode)
    ));
    return {
        motion: { div: make('div'), button: make('button') },
        AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    };
});

import FeedbackWidget, { OPEN_FEEDBACK_EVENT } from './FeedbackWidget';

function openFromTrigger() {
    fireEvent.click(screen.getByTitle('feedback.title'));
    expect(screen.getByPlaceholderText('feedback.titlePlaceholder')).toBeTruthy();
}

function fillValidForm() {
    fireEvent.change(screen.getByPlaceholderText('feedback.titlePlaceholder'), {
        target: { value: 'Improve alerts' },
    });
    fireEvent.change(screen.getByPlaceholderText('feedback.descriptionPlaceholder'), {
        target: { value: 'Please make alert routing easier.' },
    });
}

describe('FeedbackWidget', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        createFeedback.mockResolvedValue({});
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('opens from its trigger, validates fields and submits the selected feedback type', async () => {
        render(<FeedbackWidget />);
        openFromTrigger();

        const submit = screen.getByText('feedback.submit').closest('button');
        expect(submit?.disabled).toBe(true);
        fireEvent.click(screen.getByText('feedback.type.BUG'));
        expect(submit?.disabled).toBe(false);
        fireEvent.click(submit as HTMLButtonElement);
        expect(await screen.findByText('feedback.validation.titleRequired')).toBeTruthy();
        expect(screen.getByText('feedback.validation.descRequired')).toBeTruthy();

        fireEvent.change(screen.getByPlaceholderText('feedback.titlePlaceholder'), {
            target: { value: 'No' },
        });
        fireEvent.change(screen.getByPlaceholderText('feedback.descriptionPlaceholder'), {
            target: { value: 'short' },
        });
        fireEvent.click(submit as HTMLButtonElement);
        expect(await screen.findByText('feedback.validation.titleMin')).toBeTruthy();
        expect(screen.getByText('feedback.validation.descMin')).toBeTruthy();

        fillValidForm();
        fireEvent.click(screen.getByText('feedback.type.FEATURE_REQUEST'));
        fireEvent.click(screen.getByText('feedback.type.IMPROVEMENT'));
        fireEvent.click(screen.getByText('feedback.type.OTHER'));
        fireEvent.click(submit as HTMLButtonElement);
        await waitFor(() => expect(createFeedback).toHaveBeenCalledWith({
            title: 'Improve alerts',
            description: 'Please make alert routing easier.',
            type: 'OTHER',
        }));
        expect(screen.getByText('feedback.thankYou')).toBeTruthy();
        expect(screen.getByText('feedback.submitted')).toBeTruthy();
    });

    it('auto-closes a successful submission and resets the form', async () => {
        vi.useFakeTimers();
        render(<FeedbackWidget />);
        openFromTrigger();
        fireEvent.click(screen.getByText('feedback.type.BUG'));
        fillValidForm();
        fireEvent.click(screen.getByText('feedback.submit'));
        await act(async () => {
            await Promise.resolve();
        });
        expect(screen.getByText('feedback.thankYou')).toBeTruthy();

        act(() => {
            vi.advanceTimersByTime(2000);
        });
        expect(screen.queryByText('feedback.thankYou')).toBeNull();
        openFromTrigger();
        expect(screen.getByPlaceholderText('feedback.titlePlaceholder')).toHaveValue('');
        expect(screen.getByText('feedback.submit').closest('button')?.disabled).toBe(true);
    });

    it('reports canonical and fallback API errors and permits retry', async () => {
        createFeedback
            .mockRejectedValueOnce({ response: { data: { error: 'Feedback blocked' } } })
            .mockRejectedValueOnce(new Error('offline'));
        render(<FeedbackWidget />);
        openFromTrigger();
        fireEvent.click(screen.getByText('feedback.type.BUG'));
        fillValidForm();
        fireEvent.click(screen.getByText('feedback.submit'));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('Feedback blocked'));

        fireEvent.click(screen.getByText('feedback.submit'));
        await waitFor(() => expect(toastError).toHaveBeenCalledWith('feedback.submitError'));
        expect(screen.getByPlaceholderText('feedback.titlePlaceholder')).toBeTruthy();
    });

    it('opens through the assistant event, hides its trigger and closes from button and backdrop', () => {
        const { rerender } = render(<FeedbackWidget hideTrigger />);
        expect(screen.queryByTitle('feedback.title')).toBeNull();
        act(() => {
            window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT));
        });
        expect(screen.getByPlaceholderText('feedback.titlePlaceholder')).toBeTruthy();
        fireEvent.click(screen.getAllByRole('button')[0]);
        expect(screen.queryByPlaceholderText('feedback.titlePlaceholder')).toBeNull();

        rerender(<FeedbackWidget />);
        openFromTrigger();
        const backdrop = document.querySelector('.fixed.inset-0.z-50.bg-black\\/50');
        fireEvent.click(backdrop as HTMLElement);
        expect(screen.queryByPlaceholderText('feedback.titlePlaceholder')).toBeNull();
    });
});
