import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastHarness = vi.hoisted(() => ({
    custom: vi.fn(),
    dismiss: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
    toast: toastHarness,
}));

import { useUndoToast } from './useUndoToast';

describe('useUndoToast', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        toastHarness.custom.mockImplementation((_renderer, _options) => 'toast-1');
    });

    afterEach(() => {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('renders an undo action, dismisses the toast, and runs synchronous undo', () => {
        const onUndo = vi.fn();
        const { result } = renderHook(() => useUndoToast());

        let toastId: string | undefined;
        act(() => {
            toastId = result.current.showUndo({
                message: 'Work order deleted',
                onUndo,
                duration: 2500,
            });
        });
        expect(toastId).toBe('toast-1');
        expect(toastHarness.custom).toHaveBeenCalledWith(expect.any(Function), {
            duration: 2500,
            position: 'bottom-center',
        });

        const renderer = toastHarness.custom.mock.calls[0][0];
        const view = render(renderer({ id: 'toast-1', visible: true }));
        expect(screen.getByText('Work order deleted')).toBeInTheDocument();
        expect(screen.getByText('Undo available for 3s')).toBeInTheDocument();
        expect(view.container.firstElementChild).toHaveClass('animate-enter');

        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        expect(toastHarness.dismiss).toHaveBeenCalledWith('toast-1');
        expect(onUndo).toHaveBeenCalledOnce();
    });

    it('renders the leave state and reports asynchronous undo failures', async () => {
        const failure = new Error('undo failed');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { result } = renderHook(() => useUndoToast());
        act(() => {
            result.current.showUndo({
                message: 'Deleted',
                onUndo: () => Promise.reject(failure),
            });
        });
        const renderer = toastHarness.custom.mock.calls[0][0];
        const view = render(renderer({ id: 'toast-1', visible: false }));
        expect(view.container.firstElementChild).toHaveClass('animate-leave');

        fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
        await act(async () => void await Promise.resolve());
        expect(consoleError).toHaveBeenCalledWith(failure);
    });

    it('confirms after the undo window and handles both sync and async callbacks', async () => {
        const syncConfirm = vi.fn();
        const asyncFailure = new Error('confirm failed');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { result } = renderHook(() => useUndoToast());

        act(() => {
            result.current.showUndo({
                message: 'First',
                onUndo: vi.fn(),
                onConfirm: syncConfirm,
                duration: 1000,
            });
            result.current.showUndo({
                message: 'Second',
                onUndo: vi.fn(),
                onConfirm: () => Promise.reject(asyncFailure),
                duration: 2000,
            });
        });

        act(() => vi.advanceTimersByTime(1000));
        expect(syncConfirm).toHaveBeenCalledOnce();
        act(() => vi.advanceTimersByTime(1000));
        await act(async () => void await Promise.resolve());
        expect(consoleError).toHaveBeenCalledWith(asyncFailure);
    });
});
