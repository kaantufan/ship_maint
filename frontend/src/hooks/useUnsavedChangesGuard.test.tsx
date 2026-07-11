import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import FormErrorSummary from '../components/FormErrorSummary';

describe('useUnsavedChangesGuard', () => {
    it('defers dirty in-app navigation until discard is confirmed', () => {
        const action = vi.fn();
        const { result } = renderHook(() => useUnsavedChangesGuard(true));

        act(() => result.current.requestNavigation(action));
        expect(result.current.isConfirmOpen).toBe(true);
        expect(action).not.toHaveBeenCalled();

        act(() => result.current.confirmDiscard());
        expect(result.current.isConfirmOpen).toBe(false);
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('keeps editing when the discard dialog is cancelled', () => {
        const action = vi.fn();
        const { result } = renderHook(() => useUnsavedChangesGuard(true));

        act(() => result.current.requestNavigation(action));
        act(() => result.current.cancelDiscard());

        expect(result.current.isConfirmOpen).toBe(false);
        expect(action).not.toHaveBeenCalled();
    });

    it('prevents browser unload while dirty and releases it after save', () => {
        const { result } = renderHook(() => useUnsavedChangesGuard(true));
        const dirtyEvent = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(dirtyEvent);
        expect(dirtyEvent.defaultPrevented).toBe(true);

        act(() => result.current.markSaved());
        const savedEvent = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(savedEvent);
        expect(savedEvent.defaultPrevented).toBe(false);
    });
});

describe('FormErrorSummary', () => {
    it('announces submit errors and moves focus to the summary', async () => {
        render(<FormErrorSummary title="Review errors" errors={['Facility is required']} />);

        const summary = screen.getByRole('alert');
        expect(summary).toHaveTextContent('Facility is required');
        await waitFor(() => expect(summary).toHaveFocus());
    });
});
