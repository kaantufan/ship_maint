import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWakeLock } from './useWakeLock';

type ReleaseListener = () => void;

function createSentinel(releaseImpl?: () => Promise<void>) {
    let listener: ReleaseListener | undefined;
    return {
        released: false,
        type: 'screen' as const,
        release: vi.fn(releaseImpl ?? (async () => undefined)),
        addEventListener: vi.fn((_type: string, callback: ReleaseListener) => {
            listener = callback;
        }),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
        onrelease: null,
        fireRelease() {
            listener?.();
        },
    };
}

function installWakeLock(request: ReturnType<typeof vi.fn>) {
    Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: { request },
    });
}

describe('useWakeLock', () => {
    beforeEach(() => {
        delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    });

    afterEach(() => {
        delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
        vi.restoreAllMocks();
    });

    it('reports unsupported browsers and refuses acquisition', async () => {
        const { result } = renderHook(() => useWakeLock());

        expect(result.current.isSupported).toBe(false);
        await expect(result.current.request()).resolves.toBe(false);
        expect(result.current.isLocked).toBe(false);
    });

    it('acquires, tracks a browser release event, and reacquires on demand', async () => {
        const first = createSentinel();
        const second = createSentinel();
        const request = vi.fn()
            .mockResolvedValueOnce(first)
            .mockResolvedValueOnce(second);
        installWakeLock(request);
        const { result } = renderHook(() => useWakeLock());

        await act(async () => {
            await expect(result.current.request()).resolves.toBe(true);
        });
        expect(request).toHaveBeenCalledWith('screen');
        expect(result.current.isLocked).toBe(true);
        expect(first.addEventListener).toHaveBeenCalledWith('release', expect.any(Function));

        act(() => first.fireRelease());
        expect(result.current.isLocked).toBe(false);

        await act(async () => {
            await expect(result.current.request()).resolves.toBe(true);
        });
        expect(request).toHaveBeenCalledTimes(2);
        expect(result.current.isLocked).toBe(true);
    });

    it('releases an existing sentinel before replacing it', async () => {
        const first = createSentinel();
        const second = createSentinel();
        installWakeLock(vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second));
        const { result } = renderHook(() => useWakeLock());

        await act(async () => void await result.current.request());
        await act(async () => void await result.current.request());

        expect(first.release).toHaveBeenCalledOnce();
        expect(result.current.isLocked).toBe(true);
    });

    it('returns false and warns when the browser rejects acquisition', async () => {
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        installWakeLock(vi.fn().mockRejectedValue(new Error('permission denied')));
        const { result } = renderHook(() => useWakeLock());

        await act(async () => {
            await expect(result.current.request()).resolves.toBe(false);
        });

        expect(result.current.isLocked).toBe(false);
        expect(warning).toHaveBeenCalledWith(
            '[WakeLock] Failed to acquire:',
            expect.objectContaining({ message: 'permission denied' }),
        );
    });

    it('clears state even when release rejects', async () => {
        const sentinel = createSentinel(async () => {
            throw new Error('already released');
        });
        installWakeLock(vi.fn().mockResolvedValue(sentinel));
        const { result } = renderHook(() => useWakeLock());
        await act(async () => void await result.current.request());

        await act(async () => void await result.current.release());

        expect(sentinel.release).toHaveBeenCalledOnce();
        expect(result.current.isLocked).toBe(false);
    });

    it('auto-acquires and releases during mount lifecycle', async () => {
        const sentinel = createSentinel();
        const request = vi.fn().mockResolvedValue(sentinel);
        installWakeLock(request);
        const { result, unmount } = renderHook(() => useWakeLock({ autoAcquire: true }));

        await waitFor(() => expect(result.current.isLocked).toBe(true));
        unmount();
        await waitFor(() => expect(sentinel.release).toHaveBeenCalledOnce());
    });

    it('skips visibility listeners when reacquisition is disabled', () => {
        installWakeLock(vi.fn());
        const addSpy = vi.spyOn(document, 'addEventListener');
        const { unmount } = renderHook(() => useWakeLock({ reacquireOnVisibility: false }));

        expect(addSpy).not.toHaveBeenCalledWith('visibilitychange', expect.any(Function));
        unmount();
    });
});
