/**
 * useNetworkStatus — Enhanced network status detection with connection quality.
 * Uses the Network Information API where available.
 *
 * Usage:
 *   const { isOnline, quality, connectionInfo, wasOffline } = useNetworkStatus();
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { getConnectionQuality, getConnectionInfo, type ConnectionQuality } from '../utils/pwa';

interface NetworkStatus {
    isOnline: boolean;
    quality: ConnectionQuality;
    connectionInfo: ReturnType<typeof getConnectionInfo>;
    /** True if user was offline and came back online in this session */
    wasOffline: boolean;
    /** Timestamp of last connectivity change */
    lastChanged: number;
}

export function useNetworkStatus(): NetworkStatus {
    const [status, setStatus] = useState<NetworkStatus>({
        isOnline: navigator.onLine,
        quality: getConnectionQuality(),
        connectionInfo: getConnectionInfo(),
        wasOffline: false,
        lastChanged: Date.now(),
    });

    const wasOfflineRef = useRef(false);

    const updateStatus = useCallback(() => {
        const isOnline = navigator.onLine;
        if (!isOnline) wasOfflineRef.current = true;

        setStatus({
            isOnline,
            quality: getConnectionQuality(),
            connectionInfo: getConnectionInfo(),
            wasOffline: wasOfflineRef.current && isOnline,
            lastChanged: Date.now(),
        });
    }, []);

    useEffect(() => {
        // Standard events
        window.addEventListener('online', updateStatus);
        window.addEventListener('offline', updateStatus);

        // Network Information API change event
        const conn = (navigator as any).connection;
        if (conn) {
            conn.addEventListener('change', updateStatus);
        }

        return () => {
            window.removeEventListener('online', updateStatus);
            window.removeEventListener('offline', updateStatus);
            if (conn) {
                conn.removeEventListener('change', updateStatus);
            }
        };
    }, [updateStatus]);

    return status;
}
