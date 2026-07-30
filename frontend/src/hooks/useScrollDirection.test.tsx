import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScrollDirection } from './useScrollDirection';

describe('useScrollDirection', () => {
    beforeEach(() => {
        Object.defineProperty(window, 'scrollY', {
            configurable: true,
            value: 0,
            writable: true,
        });
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            callback(0);
            return 1;
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('reports down and up only after the window threshold is reached', () => {
        const { result } = renderHook(() => useScrollDirection({ threshold: 10 }));

        act(() => {
            window.scrollY = 5;
            window.dispatchEvent(new Event('scroll'));
        });
        expect(result.current).toBeNull();

        act(() => {
            window.scrollY = 20;
            window.dispatchEvent(new Event('scroll'));
        });
        expect(result.current).toBe('down');

        act(() => {
            window.scrollY = 4;
            window.dispatchEvent(new Event('scroll'));
        });
        expect(result.current).toBe('up');
    });

    it('tracks an element target and removes its scroll listener on unmount', () => {
        const element = document.createElement('div');
        element.scrollTop = 30;
        const remove = vi.spyOn(element, 'removeEventListener');
        const { result, unmount } = renderHook(() => useScrollDirection({
            target: element,
            threshold: 5,
        }));

        act(() => {
            element.scrollTop = 42;
            element.dispatchEvent(new Event('scroll'));
        });
        expect(result.current).toBe('down');

        unmount();
        expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
    });

    it('coalesces scroll events while an animation frame is pending', () => {
        const callbacks: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            callbacks.push(callback);
            return callbacks.length;
        });
        const { result } = renderHook(() => useScrollDirection({ threshold: 1 }));

        act(() => {
            window.scrollY = 10;
            window.dispatchEvent(new Event('scroll'));
            window.scrollY = 20;
            window.dispatchEvent(new Event('scroll'));
        });
        expect(callbacks).toHaveLength(1);
        expect(result.current).toBeNull();

        act(() => callbacks[0](0));
        expect(result.current).toBe('down');
    });
});
