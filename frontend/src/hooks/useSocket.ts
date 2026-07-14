import { useEffect, useRef, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '../store/authStore';
import { useAdminStore } from '../store/adminStore';
import {
    refreshAndHydrateSession,
    SessionSupersededError,
} from '../services/sessionRefresh';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || window.location.origin;
const SOCKET_PATH = '/ws';
async function refreshSocketToken(): Promise<string | null> {
    try {
        return await refreshAndHydrateSession();
    } catch (error) {
        if (error instanceof SessionSupersededError) {
            return useAuthStore.getState().token;
        }
        return null;
    }
}

interface UseSocketReturn {
    socket: Socket | null;
    isConnected: boolean;
    error: string | null;
    connect: () => void;
    disconnect: () => void;
}

export function useSocket(): UseSocketReturn {
    const [isConnected, setIsConnected] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const socketRef = useRef<Socket | null>(null);
    const recoveringTokenRef = useRef(false);
    const { token, isAuthenticated } = useAuthStore();
    const isImpersonating = useAdminStore((state) => state.impersonation.isImpersonating);

    const disconnect = useCallback(() => {
        if (socketRef.current) {
            socketRef.current.disconnect();
            socketRef.current = null;
            setIsConnected(false);
            setError(null);
        }
    }, []);

    const connect = useCallback(() => {
        // Don't connect if not authenticated or no token
        if (isImpersonating) return;
        if (!isAuthenticated || !token) {
            setError('Not authenticated');
            return;
        }

        // Prevent multiple connections
        if (socketRef.current?.connected) {
            return;
        }

        // Disconnect existing socket if any
        if (socketRef.current) {
            socketRef.current.disconnect();
        }

        // Create new socket connection with JWT auth
        const socket = io(SOCKET_URL, {
            path: SOCKET_PATH,
            auth: { token },
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: 5,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 5000,
            randomizationFactor: 0.5,
        });

        socket.on('connect', () => {
            recoveringTokenRef.current = false;
            setIsConnected(true);
            setError(null);
        });

        socket.on('disconnect', (reason) => {
            setIsConnected(false);
            if (reason === 'io server disconnect') {
                // Server initiated disconnect, don't auto-reconnect
                setError('Disconnected by server');
            }
        });

        socket.on('connect_error', (err) => {
            setIsConnected(false);
            setError(err.message || 'Connection error');
            if (/realtime_unavailable/i.test(err.message || '')) {
                // Socket.IO owns bounded exponential reconnect attempts. Do not
                // rotate a healthy auth session while the Redis revocation
                // authority is unavailable.
                return;
            }
            if (
                /authentication error:\s*invalid token/i.test(err.message || '')
                && !recoveringTokenRef.current
            ) {
                recoveringTokenRef.current = true;
                void refreshSocketToken().then((freshToken) => {
                    if (!freshToken) {
                        useAuthStore.getState().logout();
                        recoveringTokenRef.current = false;
                    }
                });
            }
        });

        socket.on('auth:revoked', (event?: { reason?: string }) => {
            setIsConnected(false);
            if (event?.reason === 'realtime-unavailable') {
                setError('Realtime temporarily unavailable');
                window.setTimeout(() => {
                    if (
                        useAuthStore.getState().isAuthenticated
                        && !useAdminStore.getState().impersonation.isImpersonating
                    ) socket.connect();
                }, 10_000);
                return;
            }
            if (recoveringTokenRef.current) return;
            recoveringTokenRef.current = true;
            void refreshSocketToken().then((freshToken) => {
                if (!freshToken) {
                    useAuthStore.getState().logout();
                    recoveringTokenRef.current = false;
                }
            });
        });

        socket.on('error', (err) => {
            setError(typeof err === 'string' ? err : err.message || 'Socket error');
        });

        socketRef.current = socket;
    }, [token, isAuthenticated, isImpersonating]);

    // Auto-connect when authenticated
    useEffect(() => {
        if (isAuthenticated && token && !isImpersonating) {
            connect();
        }

        return () => {
            disconnect();
        };
    }, [isAuthenticated, token, isImpersonating, connect, disconnect]);

    return {
        socket: socketRef.current,
        isConnected,
        error,
        connect,
        disconnect,
    };
}
