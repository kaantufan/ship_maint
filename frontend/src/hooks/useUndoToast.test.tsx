import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, render, screen, fireEvent } from '@testing-library/react';

const { mockToast } = vi.hoisted(() => ({
    mockToast: Object.assign(vi.fn(), { custom: vi.fn((_render: unknown, _options: unknown) => 'toast-1'), dismiss: vi.fn() }),
}));

vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('i18next', () => ({ default: { t: (key: string) => key } }));

import { useUndoToast } from './useUndoToast';

describe('useUndoToast', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        mockToast.custom.mockClear();
        mockToast.dismiss.mockClear();
    });
    afterEach(() => vi.useRealTimers());

    it('keeps the toast open (no own timeout) and dismisses then confirms once at the deadline', () => {
        const { result } = renderHook(() => useUndoToast());
        const onConfirm = vi.fn();
        result.current.showUndo({ message: 'Deleted', onUndo: vi.fn(), onConfirm, duration: 5000 });

        expect(mockToast.custom.mock.calls[0][1]).toMatchObject({ duration: Infinity });
        vi.advanceTimersByTime(4999);
        expect(onConfirm).not.toHaveBeenCalled();
        expect(mockToast.dismiss).not.toHaveBeenCalled();

        vi.advanceTimersByTime(1);
        expect(mockToast.dismiss).toHaveBeenCalledWith('toast-1');
        expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it('a late Undo click (just before the deadline) cancels the confirm', () => {
        const { result } = renderHook(() => useUndoToast());
        const onUndo = vi.fn();
        const onConfirm = vi.fn();
        result.current.showUndo({ message: 'Deleted', onUndo, onConfirm, duration: 5000 });

        vi.advanceTimersByTime(4900);
        const renderToast = mockToast.custom.mock.calls[0][0] as (t: { id: string; visible: boolean }) => JSX.Element;
        render(renderToast({ id: 'toast-1', visible: true }));
        fireEvent.click(screen.getByRole('button', { name: 'undo.undo' }));
        vi.advanceTimersByTime(10_000);

        expect(onUndo).toHaveBeenCalledTimes(1);
        expect(onConfirm).not.toHaveBeenCalled();
    });
});
