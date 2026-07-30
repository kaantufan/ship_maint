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

const refreshHarness = vi.hoisted(() => ({
    refresh: vi.fn(),
}));

vi.mock('../services/sessionRefresh', () => {
    class SessionSupersededError extends Error {
        constructor() {
            super('Session changed while refresh was in progress');
            this.name = 'SessionSupersededError';
        }
    }
    return {
        refreshAndHydrateSession: refreshHarness.refresh,
        SessionSupersededError,
    };
});

import { useSocket } from './useSocket';
import { useAuthStore } from '../store/authStore';
import { useAdminStore } from '../store/adminStore';
import { SessionSupersededError } from '../services/sessionRefresh';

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
        connect: vi.fn(() => {
            socket.connected = true;
        }),
        emit: vi.fn(),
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
    useAdminStore.setState({
        impersonation: {
            isImpersonating: false,
            originalAdminToken: null,
            impersonatedCompanyName: null,
        },
    });
    refreshHarness.refresh.mockReset().mockResolvedValue('fresh-token');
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
    useAdminStore.setState({
        impersonation: {
            isImpersonating: false,
            originalAdminToken: null,
            impersonatedCompanyName: null,
        },
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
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

describe('useSocket — guarded recovery paths', () => {
    it('does not connect while an admin impersonation session is active', () => {
        useAdminStore.setState({
            impersonation: {
                isImpersonating: true,
                originalAdminToken: 'admin-token',
                impersonatedCompanyName: 'Tenant',
            },
        });
        const { result } = renderHook(() => useSocket());

        expect(mockIo).not.toHaveBeenCalled();
        act(() => result.current.connect());
        expect(mockIo).not.toHaveBeenCalled();
    });

    it('does not duplicate a connected socket and replaces a disconnected instance', () => {
        const { result } = renderHook(() => useSocket());
        expect(mockIo).toHaveBeenCalledOnce();

        mockSocketInstance.connected = true;
        act(() => result.current.connect());
        expect(mockIo).toHaveBeenCalledOnce();

        mockSocketInstance.connected = false;
        act(() => result.current.connect());
        expect(mockSocketInstance.disconnect).toHaveBeenCalledOnce();
        expect(mockIo).toHaveBeenCalledTimes(2);
    });

    it('uses fallback socket and connection error messages', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => mockSocketInstance._trigger('connect_error', { message: '' }));
        await waitFor(() => expect(result.current.error).toBe('Connection error'));

        act(() => mockSocketInstance._trigger('error', 'Transport failed'));
        expect(result.current.error).toBe('Transport failed');

        act(() => mockSocketInstance._trigger('error', { message: '' }));
        expect(result.current.error).toBe('Socket error');
    });

    it('does not rotate auth while realtime infrastructure is unavailable', async () => {
        const { result } = renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger(
                'connect_error',
                new Error('REALTIME_UNAVAILABLE: revocation authority unavailable'),
            );
        });
        await waitFor(() => {
            expect(result.current.error).toContain('REALTIME_UNAVAILABLE');
        });
        expect(refreshHarness.refresh).not.toHaveBeenCalled();
    });

    it('deduplicates invalid-token recovery and logs out when refresh cannot recover', async () => {
        let finishRefresh: ((value: string | null) => void) | undefined;
        refreshHarness.refresh.mockReturnValue(new Promise((resolve) => {
            finishRefresh = resolve;
        }));
        const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockImplementation(() => undefined);
        renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger('connect_error', new Error('Authentication error: invalid token'));
            mockSocketInstance._trigger('connect_error', new Error('Authentication error: invalid token'));
        });
        expect(refreshHarness.refresh).toHaveBeenCalledOnce();

        finishRefresh?.(null);
        await waitFor(() => expect(logout).toHaveBeenCalledOnce());
    });

    it('preserves a newer session when socket refresh is superseded', async () => {
        const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockImplementation(() => undefined);
        refreshHarness.refresh.mockRejectedValue(new SessionSupersededError());
        useAuthStore.setState({ token: 'newer-token', isAuthenticated: true });
        renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger('connect_error', new Error('Authentication error: invalid token'));
        });
        await waitFor(() => expect(refreshHarness.refresh).toHaveBeenCalledOnce());
        await Promise.resolve();
        expect(logout).not.toHaveBeenCalled();
    });

    it('reconnects after a realtime revocation outage while the principal remains valid', () => {
        vi.useFakeTimers();
        const { result } = renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger('auth:revoked', { reason: 'realtime-unavailable' });
        });
        expect(result.current.error).toBe('Realtime temporarily unavailable');
        expect(refreshHarness.refresh).not.toHaveBeenCalled();

        act(() => vi.advanceTimersByTime(10_000));
        expect(mockSocketInstance.connect).toHaveBeenCalledOnce();
    });

    it('recovers ordinary auth revocation once and logs out on terminal failure', async () => {
        refreshHarness.refresh.mockResolvedValue(null);
        const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockImplementation(() => undefined);
        renderHook(() => useSocket());

        act(() => {
            mockSocketInstance._trigger('auth:revoked', { reason: 'role-changed' });
            mockSocketInstance._trigger('auth:revoked', { reason: 'role-changed' });
        });

        await waitFor(() => expect(refreshHarness.refresh).toHaveBeenCalledOnce());
        await waitFor(() => expect(logout).toHaveBeenCalledOnce());
    });
});
