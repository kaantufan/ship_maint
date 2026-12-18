/**
 * useSocket.test.tsx — Tier 2 socket hook suite
 *
 * Verifies:
 *  (1) Initial state: isConnected=false, error=null, socket=null
 *  (2) connect() sets isConnected=true on 'connect' event
 *  (3) disconnect() sets isConnected=false
 *  (4) connect_error event sets error string
 *  (5) 'io server disconnect' sets specific error message
 *  (6) Cleanup disconnects socket on unmount
 *  (7) Does not connect when not authenticated
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor, cleanup } from '@testing-library/react';
import { useSocket } from './useSocket';
import { useAuthStore } from '../store/authStore';
import { _resetSessionRefreshForTesting, _setSessionRefreshAdapterForTesting } from '../services/sessionRefresh';
import { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';

// ─── Mock socket.io-client ────────────────────────────────────────────────────

type SocketEventMap = Record<string, ((...args: any[]) => void)[]>;

function createMockSocket() {
    const listeners: SocketEventMap = {};
    const socket = {
        connected: false,
        on: vi.fn((event: string, cb: (...args: any[]) => void) => {
            if (!listeners[event]) listeners[event] = [];
            listeners[event].push(cb);
        }),
        disconnect: vi.fn(() => {
            socket.connected = false;
            listeners['disconnect']?.forEach((cb) => cb('transport close'));
        }),
        emit: vi.fn(),
        connect: vi.fn(),
        _listeners: listeners,
        // Test helper: simulate an event
        _trigger(event: string, ...args: any[]) {
            listeners[event]?.forEach((cb) => cb(...args));
        },
    };
    return socket;
}

let mockSocketInstance = createMockSocket();
const mockIo = vi.fn((_url?: any, _opts?: any) => mockSocketInstance as any);

vi.mock('socket.io-client', () => ({
    io: (url: any, opts: any) => mockIo(url, opts),
}));

// ─── Reset ────────────────────────────────────────────────────────────────────

beforeEach(() => {
    mockSocketInstance = createMockSocket();
    mockIo.mockReturnValue(mockSocketInstance as any);
    // Set authenticated state
    useAuthStore.setState({
        token: 'test-token',
        refreshToken: null,
        user: null,
        isAuthenticated: true,
    });
    vi.clearAllMocks();
    mockIo.mockReturnValue(mockSocketInstance as any);
});

afterEach(() => {
    cleanup();
    useAuthStore.setState({
        token: null,
        refreshToken: null,
        user: null,
        isAuthenticated: false,
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Initial state when not authenticated
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — not authenticated', () => {
    beforeEach(() => {
        useAuthStore.setState({ token: null, refreshToken: null, user: null, isAuthenticated: false });
    });

    it('starts with isConnected=false', () => {
        const { result } = renderHook(() => useSocket());
        expect(result.current.isConnected).toBe(false);
    });

    it('does not call io() when not authenticated', () => {
        renderHook(() => useSocket());
        // io() should not have been called since auto-connect requires auth
        expect(mockIo).not.toHaveBeenCalled();
    });

    it('calling connect() when not authenticated sets error', () => {
        const { result } = renderHook(() => useSocket());
        act(() => { result.current.connect(); });
        expect(result.current.error).toBe('Not authenticated');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Authenticated — auto-connect
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — authenticated', () => {
    it('calls io() on mount when authenticated', () => {
        renderHook(() => useSocket());
        expect(mockIo).toHaveBeenCalled();
    });

    it('registers connect, disconnect, connect_error handlers', () => {
        renderHook(() => useSocket());
        const calls = mockSocketInstance.on.mock.calls.map((c) => c[0]);
        expect(calls).toContain('connect');
        expect(calls).toContain('disconnect');
        expect(calls).toContain('connect_error');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 'connect' event
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — connect event', () => {
    it('sets isConnected=true when socket emits connect', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger('connect');
        });

        await waitFor(() => {
            expect(result.current.isConnected).toBe(true);
        });
    });

    it('clears error when connected', async () => {
        const { result } = renderHook(() => useSocket());

        // First trigger an error
        act(() => {
            mockSocketInstance._trigger('connect_error', new Error('Timeout'));
        });

        // Then connect
        act(() => {
            mockSocketInstance._trigger('connect');
        });

        await waitFor(() => {
            expect(result.current.error).toBeNull();
        });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 'disconnect' event
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — disconnect event', () => {
    it('sets isConnected=false when socket emits disconnect', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => { mockSocketInstance._trigger('connect'); });
        await waitFor(() => { expect(result.current.isConnected).toBe(true); });

        act(() => { mockSocketInstance._trigger('disconnect', 'transport close'); });

        await waitFor(() => {
            expect(result.current.isConnected).toBe(false);
        });
    });

    it('sets "Disconnected by server" error for io server disconnect', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => { mockSocketInstance._trigger('disconnect', 'io server disconnect'); });

        await waitFor(() => {
            expect(result.current.error).toBe('Disconnected by server');
        });
    });

    it('does not set error for transport-close disconnect', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => { mockSocketInstance._trigger('connect'); });
        act(() => { mockSocketInstance._trigger('disconnect', 'transport close'); });

        await waitFor(() => {
            expect(result.current.isConnected).toBe(false);
        });
        // No 'Disconnected by server' for transport close
        expect(result.current.error).not.toBe('Disconnected by server');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// 'connect_error' event
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — connect_error event', () => {
    it('sets error message from event', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger('connect_error', new Error('ECONNREFUSED'));
        });

        await waitFor(() => {
            expect(result.current.error).toBe('ECONNREFUSED');
        });
        expect(result.current.isConnected).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// disconnect() manual call
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — disconnect()', () => {
    it('calls socket.disconnect()', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => { result.current.disconnect(); });

        expect(mockSocketInstance.disconnect).toHaveBeenCalled();
    });

    it('sets isConnected=false', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => { mockSocketInstance._trigger('connect'); });
        await waitFor(() => { expect(result.current.isConnected).toBe(true); });

        act(() => { result.current.disconnect(); });

        await waitFor(() => {
            expect(result.current.isConnected).toBe(false);
        });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Cleanup on unmount
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — unmount cleanup', () => {
    it('disconnects socket on unmount', () => {
        const { unmount } = renderHook(() => useSocket());
        unmount();
        expect(mockSocketInstance.disconnect).toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Expired token: the shared refresh code decides, the socket never logs out
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — expired token while the link is poor', () => {
    const realLocation = window.location;
    let restoreAdapter: () => void = () => undefined;

    /** The real refresh code answers /auth/refresh with `refresh`; the server refused the socket's token. */
    const expireToken = (refresh: (config: InternalAxiosRequestConfig) => never) => {
        vi.useFakeTimers();
        Object.defineProperty(window, 'location', {
            value: { pathname: '/work-orders/wo-1', search: '', hash: '', href: 'http://localhost/work-orders/wo-1', origin: 'http://localhost' },
            configurable: true,
            writable: true,
        });
        document.cookie = 'csrf-token=t; path=/';
        restoreAdapter = _setSessionRefreshAdapterForTesting(async (config) => refresh(config));
        _resetSessionRefreshForTesting();
        useAuthStore.getState().login('test-token', 'r', { id: 'u1', email: 'u@example.com', name: 'U', role: 'TECHNICIAN', companyId: 'c1', companyName: 'C' });
        renderHook(() => useSocket());
        act(() => { mockSocketInstance._trigger('connect_error', new Error('Authentication error: Invalid token')); });
    };

    afterEach(() => {
        _resetSessionRefreshForTesting();
        restoreAdapter();
        vi.useRealTimers();
        Object.defineProperty(window, 'location', { value: realLocation, configurable: true, writable: true });
        document.cookie = 'csrf-token=; Max-Age=0; path=/';
    });

    it('a refresh timeout keeps the session and reconnects later, backing off', async () => {
        expireToken((config) => { throw new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED, config); });
        // The refresh fails a few ms in (cross-tab coordination), then the socket waits 5 s.
        await act(async () => { await vi.advanceTimersByTimeAsync(4_900); });

        expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, token: 'test-token' });
        expect(mockSocketInstance.connect).not.toHaveBeenCalled();

        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(mockSocketInstance.connect).toHaveBeenCalledTimes(1);

        // Refused again: the next try waits twice as long.
        act(() => { mockSocketInstance._trigger('connect_error', new Error('Authentication error: Invalid token')); });
        await act(async () => { await vi.advanceTimersByTimeAsync(9_800); });
        expect(mockSocketInstance.connect).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(mockSocketInstance.connect).toHaveBeenCalledTimes(2);
        expect(useAuthStore.getState().isAuthenticated).toBe(true);
    });

    it('a 401 ends the session through the shared refresh code, with the notice, and stops reconnecting', async () => {
        expireToken((config) => {
            throw new AxiosError('Unauthorized', AxiosError.ERR_BAD_REQUEST, config, undefined, {
                config, data: { error: { code: 'REFRESH_TOKEN_INVALID' } }, headers: {}, status: 401, statusText: 'Unauthorized',
            });
        });
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

        expect(useAuthStore.getState().isAuthenticated).toBe(false);
        expect(window.location.href).toBe('/login?reason=expired&next=%2Fwork-orders%2Fwo-1');
        expect(mockSocketInstance.connect).not.toHaveBeenCalled();
    });
});

describe('useSocket — realtime temporarily unavailable', () => {
    afterEach(() => { vi.useRealTimers(); });

    it.each([
        ['reconnects the same socket after 10 s', false, 1],
        ['never reconnects a socket whose page is gone', true, 0],
    ])('%s', async (_label, unmountFirst, connects) => {
        vi.useFakeTimers();
        const { unmount } = renderHook(() => useSocket());
        act(() => { mockSocketInstance._trigger('auth:revoked', { reason: 'realtime-unavailable' }); });
        if (unmountFirst) unmount();

        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });

        expect(mockSocketInstance.connect).toHaveBeenCalledTimes(connects);
    });
});
