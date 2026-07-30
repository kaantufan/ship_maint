import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePullToRefresh } from './usePullToRefresh';

function touch(type: string, clientY: number) {
    const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
        touches: Array<{ clientY: number }>;
    };
    Object.defineProperty(event, 'touches', {
        value: [{ clientY }],
    });
    return event;
}

function attachHook(
    onRefresh = vi.fn().mockResolvedValue(undefined),
    options: { threshold?: number; maxPull?: number; disabled?: boolean } = {},
) {
    const element = document.createElement('div');
    document.body.appendChild(element);
    const hook = renderHook(
        ({ disabled }) => usePullToRefresh({ onRefresh, ...options, disabled }),
        { initialProps: { disabled: true } },
    );
    act(() => hook.result.current.pullRef(element));
    hook.rerender({ disabled: options.disabled ?? false });
    return { ...hook, element, onRefresh };
}

describe('usePullToRefresh', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        document.body.innerHTML = '';
    });

    it('refreshes after a threshold pull and resets its visual state', async () => {
        let finishRefresh: (() => void) | undefined;
        const onRefresh = vi.fn(() => new Promise<void>((resolve) => {
            finishRefresh = resolve;
        }));
        const { element, result } = attachHook(onRefresh, { threshold: 40 });

        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 210));
        });

        expect(result.current.isPulling).toBe(true);
        expect(result.current.pullDistance).toBe(44);
        expect(result.current.pullProgress).toBe(1);

        act(() => {
            element.dispatchEvent(touch('touchend', 210));
        });
        await waitFor(() => expect(result.current.isRefreshing).toBe(true));
        expect(result.current.pullDistance).toBe(20);
        expect(onRefresh).toHaveBeenCalledOnce();

        await act(async () => finishRefresh?.());
        await waitFor(() => {
            expect(result.current.isRefreshing).toBe(false);
            expect(result.current.isPulling).toBe(false);
            expect(result.current.pullDistance).toBe(0);
        });
    });

    it('does not refresh below threshold and caps visible pull distance', async () => {
        const { element, result, onRefresh } = attachHook(undefined, {
            threshold: 80,
            maxPull: 30,
        });

        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 140));
        });
        expect(result.current.pullDistance).toBe(16);

        act(() => element.dispatchEvent(touch('touchend', 140)));
        await waitFor(() => expect(result.current.isPulling).toBe(false));
        expect(onRefresh).not.toHaveBeenCalled();

        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 500));
        });
        expect(result.current.pullDistance).toBe(30);
    });

    it('ignores gestures away from the scroll top and cancels when scrolling starts', () => {
        const { element, result } = attachHook();
        element.scrollTop = 10;

        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 220));
        });
        expect(result.current.isPulling).toBe(false);

        element.scrollTop = 0;
        act(() => element.dispatchEvent(touch('touchstart', 100)));
        element.scrollTop = 20;
        act(() => element.dispatchEvent(touch('touchmove', 220)));
        expect(result.current.isPulling).toBe(false);
    });

    it('captures refresh errors, resets, and does not leak listeners after unmount', async () => {
        const error = new Error('network failed');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { element, result, unmount } = attachHook(vi.fn().mockRejectedValue(error), {
            threshold: 20,
        });

        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 170));
            element.dispatchEvent(touch('touchend', 170));
        });
        await waitFor(() => expect(result.current.isRefreshing).toBe(false));
        expect(consoleError).toHaveBeenCalledWith('[PullToRefresh] Refresh failed:', error);

        unmount();
        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 170));
        });
        expect(result.current.isPulling).toBe(false);
    });

    it('keeps the feature inert while disabled', () => {
        const { element, result, onRefresh } = attachHook(undefined, { disabled: true });

        act(() => {
            element.dispatchEvent(touch('touchstart', 100));
            element.dispatchEvent(touch('touchmove', 400));
            element.dispatchEvent(touch('touchend', 400));
        });

        expect(result.current.isPulling).toBe(false);
        expect(result.current.pullDistance).toBe(0);
        expect(onRefresh).not.toHaveBeenCalled();
    });
});
