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
        user: {
            id: 'user-1', email: 'user@example.test', name: 'User',
            role: 'ADMIN', companyId: 'company-1', companyName: 'Company',
            sessionType: 'user',
        },
        isAuthenticated: true,
    });
    vi.clearAllMocks();
    mockIo.mockReturnValue(mockSocketInstance as any);
});

afterEach(() => {
    cleanup();
    useAuthStore.setState({
                        user: null,
        isAuthenticated: false,
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Initial state when not authenticated
// ─────────────────────────────────────────────────────────────────────────────

describe('useSocket — not authenticated', () => {
    beforeEach(() => {
        useAuthStore.setState({ user: null, isAuthenticated: false });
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
    it('does not establish realtime for an impersonation session', () => {
        useAuthStore.setState((state) => ({
            user: state.user ? { ...state.user, sessionType: 'impersonation' } : null,
        }));
        renderHook(() => useSocket());
        expect(mockIo).not.toHaveBeenCalled();
    });

    it('connects with cookies and does not expose a bearer in the handshake', () => {
        renderHook(() => useSocket());
        const options = mockIo.mock.calls[0]?.[1];

        expect(options).toMatchObject({ withCredentials: true });
        expect(options).not.toHaveProperty('auth');
        expect(options).not.toHaveProperty('query');
    });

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
