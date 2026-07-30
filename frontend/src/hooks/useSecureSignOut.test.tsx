import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    navigate: vi.fn(),
    serverLogout: vi.fn(),
    localLogout: vi.fn(),
    authState: {
        isAuthenticated: true,
    },
    networkState: {
        isOnline: true,
    },
}));

vi.mock('react-router', () => ({
    useNavigate: () => harness.navigate,
}));

vi.mock('../services/api', () => ({
    authAPI: {
        logout: harness.serverLogout,
    },
}));

vi.mock('../store/authStore', () => ({
    useAuthStore: {
        getState: () => ({
            ...harness.authState,
            logout: harness.localLogout,
        }),
    },
}));

vi.mock('../store/networkStore', () => ({
    useNetworkStore: {
        getState: () => harness.networkState,
    },
}));

import { terminateUserSession, useSecureSignOut } from './useSecureSignOut';

describe('secure sign-out boundary', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        harness.authState.isAuthenticated = true;
        harness.networkState.isOnline = true;
        harness.serverLogout.mockResolvedValue(undefined);
        localStorage.clear();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('revokes an online authenticated session before clearing local state', async () => {
        localStorage.setItem('auth-storage', 'persisted');

        await terminateUserSession();

        expect(harness.serverLogout).toHaveBeenCalledOnce();
        const signal = harness.serverLogout.mock.calls[0][0].signal as AbortSignal;
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal.aborted).toBe(true);
        expect(harness.localLogout).toHaveBeenCalledOnce();
        expect(localStorage.getItem('auth-storage')).toBeNull();
    });

    it.each([
        [false, true],
        [true, false],
        [false, false],
    ])('skips server revocation for authenticated=%s online=%s', async (authenticated, online) => {
        harness.authState.isAuthenticated = authenticated;
        harness.networkState.isOnline = online;

        await terminateUserSession();

        expect(harness.serverLogout).not.toHaveBeenCalled();
        expect(harness.localLogout).toHaveBeenCalledOnce();
    });

    it('deduplicates concurrent calls and clears state after server failure', async () => {
        let rejectLogout: ((error: Error) => void) | undefined;
        harness.serverLogout.mockReturnValue(new Promise<void>((_resolve, reject) => {
            rejectLogout = reject;
        }));

        const first = terminateUserSession();
        const second = terminateUserSession();
        expect(second).toBe(first);
        expect(harness.serverLogout).toHaveBeenCalledOnce();

        rejectLogout?.(new Error('server unavailable'));
        await expect(first).resolves.toBeUndefined();
        expect(harness.localLogout).toHaveBeenCalledOnce();
    });

    it('aborts a hung server logout after the bounded timeout', async () => {
        vi.useFakeTimers();
        harness.serverLogout.mockReturnValue(new Promise<void>(() => undefined));

        const task = terminateUserSession();
        const signal = harness.serverLogout.mock.calls[0][0].signal as AbortSignal;
        expect(signal.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(5_000);
        await expect(task).resolves.toBeUndefined();
        expect(signal.aborted).toBe(true);
        expect(harness.localLogout).toHaveBeenCalledOnce();
    });

    it('remains fail closed when persisted storage cannot be removed', async () => {
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
            throw new Error('storage unavailable');
        });

        await expect(terminateUserSession()).resolves.toBeUndefined();
        expect(harness.localLogout).toHaveBeenCalledOnce();
    });

    it('exposes a deduplicated hook action and navigates after completion', async () => {
        let finishLogout: (() => void) | undefined;
        harness.serverLogout.mockReturnValue(new Promise<void>((resolve) => {
            finishLogout = resolve;
        }));
        const { result } = renderHook(() => useSecureSignOut());

        let first: Promise<void>;
        let second: Promise<void>;
        act(() => {
            first = result.current.signOut();
            second = result.current.signOut();
        });
        expect(first!).toBe(second!);
        expect(result.current.isSigningOut).toBe(true);

        await act(async () => finishLogout?.());
        await expect(first!).resolves.toBeUndefined();
        expect(harness.navigate).toHaveBeenCalledWith('/login', { replace: true });
        expect(result.current.isSigningOut).toBe(false);
    });

    it('does not update hook state after unmount but still completes navigation', async () => {
        let finishLogout: (() => void) | undefined;
        harness.serverLogout.mockReturnValue(new Promise<void>((resolve) => {
            finishLogout = resolve;
        }));
        const { result, unmount } = renderHook(() => useSecureSignOut());
        const task = result.current.signOut();
        unmount();

        finishLogout?.();
        await task;

        expect(harness.navigate).toHaveBeenCalledWith('/login', { replace: true });
        expect(harness.localLogout).toHaveBeenCalledOnce();
    });
});
