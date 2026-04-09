import { useEffect, useRef, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '../store/authStore';

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || window.location.origin;
const SOCKET_PATH = '/ws';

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
    const { token, isAuthenticated } = useAuthStore();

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
        });

        socket.on('error', (err) => {
            setError(typeof err === 'string' ? err : err.message || 'Socket error');
        });

        socketRef.current = socket;
    }, [token, isAuthenticated]);

    // Auto-connect when authenticated
    useEffect(() => {
        if (isAuthenticated && token) {
            connect();
        }

        return () => {
            disconnect();
        };
    }, [isAuthenticated, token, connect, disconnect]);

    return {
        socket: socketRef.current,
        isConnected,
        error,
        connect,
        disconnect,
    };
}
