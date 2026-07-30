import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTheme } from './useTheme';

type MediaListener = () => void;

function installMatchMedia(initialDark = false) {
    let dark = initialDark;
    const listeners = new Set<MediaListener>();
    const mediaQuery = {
        get matches() {
            return dark;
        },
        media: '(prefers-color-scheme: dark)',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn((_type: string, listener: MediaListener) => listeners.add(listener)),
        removeEventListener: vi.fn((_type: string, listener: MediaListener) => listeners.delete(listener)),
        dispatchEvent: vi.fn(() => true),
    };

    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => mediaQuery),
    });

    return {
        mediaQuery,
        setDark(value: boolean) {
            dark = value;
            listeners.forEach((listener) => listener());
        },
    };
}

describe('useTheme', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        document.documentElement.className = '';
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
            callback(0);
            return 1;
        });
    });

    afterEach(() => {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        localStorage.clear();
        document.documentElement.className = '';
    });

    it('defaults new users to light without introducing a redundant transition', () => {
        installMatchMedia(true);

        const { result } = renderHook(() => useTheme());

        expect(result.current.theme).toBe('light');
        expect(result.current.resolvedTheme).toBe('light');
        expect(document.documentElement.classList.contains('dark')).toBe(false);
        expect(document.documentElement.classList.contains('theme-switching')).toBe(false);
    });

    it('restores a stored dark preference and removes the transition guard', () => {
        localStorage.setItem('theme-preference', 'dark');
        installMatchMedia(false);

        const { result } = renderHook(() => useTheme());

        expect(result.current.theme).toBe('dark');
        expect(result.current.resolvedTheme).toBe('dark');
        expect(document.documentElement.classList.contains('dark')).toBe(true);
        expect(document.documentElement.classList.contains('theme-switching')).toBe(true);

        act(() => vi.advanceTimersByTime(150));
        expect(document.documentElement.classList.contains('theme-switching')).toBe(false);
    });

    it('persists explicit choices and toggles from the resolved theme', () => {
        installMatchMedia(false);
        const { result } = renderHook(() => useTheme());

        act(() => result.current.setTheme('dark'));
        expect(result.current.theme).toBe('dark');
        expect(result.current.resolvedTheme).toBe('dark');
        expect(localStorage.getItem('theme-preference')).toBe('dark');
        expect(document.documentElement.classList.contains('dark')).toBe(true);

        act(() => result.current.toggleTheme());
        expect(result.current.theme).toBe('light');
        expect(result.current.resolvedTheme).toBe('light');
        expect(localStorage.getItem('theme-preference')).toBe('light');
        expect(document.documentElement.classList.contains('dark')).toBe(false);
    });

    it('tracks system theme changes and removes its media listener on unmount', () => {
        localStorage.setItem('theme-preference', 'system');
        const media = installMatchMedia(false);
        const { result, unmount } = renderHook(() => useTheme());

        expect(result.current.theme).toBe('system');
        expect(result.current.resolvedTheme).toBe('light');
        expect(media.mediaQuery.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));

        act(() => media.setDark(true));
        expect(result.current.resolvedTheme).toBe('dark');
        expect(document.documentElement.classList.contains('dark')).toBe(true);

        unmount();
        expect(media.mediaQuery.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    });
});
