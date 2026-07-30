import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { authAPI } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';

const SERVER_LOGOUT_TIMEOUT_MS = 5_000;

let signOutInFlight: Promise<void> | null = null;

async function attemptBoundedServerLogout(): Promise<void> {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
        timeoutId = setTimeout(() => {
            controller.abort();
            resolve();
        }, SERVER_LOGOUT_TIMEOUT_MS);
    });

    try {
        await Promise.race([
            authAPI.logout({ signal: controller.signal }),
            timeout,
        ]);
    } catch {
        // Local termination remains authoritative when the network/server fails.
    } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
        controller.abort();
    }
}

function clearLocalSessionBoundary(): void {
    useAuthStore.getState().logout();
    try {
        localStorage.removeItem('auth-storage');
    } catch {
        // The in-memory boundary is already fail-closed when storage is unavailable.
    }
}

/**
 * Terminate the user session exactly once across every mounted logout surface.
 * Server revocation is best-effort and bounded; local authorization/query
 * state is synchronously cleared in finally under every outcome.
 */
export function terminateUserSession(): Promise<void> {
    if (signOutInFlight) return signOutInFlight;

    const shouldAttemptServer = (
        useAuthStore.getState().isAuthenticated
        && useNetworkStore.getState().isOnline
    );
    const task = (async () => {
        try {
            if (shouldAttemptServer) await attemptBoundedServerLogout();
        } finally {
            clearLocalSessionBoundary();
        }
    })();
    signOutInFlight = task.finally(() => {
        signOutInFlight = null;
    });
    return signOutInFlight;
}

export function useSecureSignOut() {
    const navigate = useNavigate();
    const [isSigningOut, setIsSigningOut] = useState(false);
    const localInvocation = useRef<Promise<void> | null>(null);
    const mounted = useRef(true);

    useEffect(() => () => {
        mounted.current = false;
    }, []);

    const signOut = useCallback((): Promise<void> => {
        if (localInvocation.current) return localInvocation.current;

        setIsSigningOut(true);
        const task = terminateUserSession().finally(() => {
            navigate('/login', { replace: true });
            if (mounted.current) setIsSigningOut(false);
            localInvocation.current = null;
        });
        localInvocation.current = task;
        return task;
    }, [navigate]);

    return { signOut, isSigningOut };
}
