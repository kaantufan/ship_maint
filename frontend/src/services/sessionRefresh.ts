import axios from 'axios';
import type { AxiosAdapter } from 'axios';
import { useAuthStore } from '../store/authStore';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';
const refreshClient = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30_000,
    withCredentials: true,
    headers: { 'Content-Type': 'application/json' },
});

let inFlightRefresh: Promise<string> | null = null;
const ORIGIN_REFRESH_LOCK = 'neryth-auth-refresh';
const REFRESH_LEASE_KEY = 'neryth-auth-refresh-lease';
const REFRESH_LEASE_CHANNEL = 'neryth-auth-refresh-coordination';
const REFRESH_LEASE_TTL_MS = 10_000;
const REFRESH_LEASE_HEARTBEAT_MS = 2_000;
const REFRESH_LEASE_SETTLE_MS = 25;
const REFRESH_LEASE_POLL_MS = 50;
const REFRESH_ROTATION_RETRY_WINDOW_MS = 30_000;
const REFRESH_ROTATION_MAX_BACKOFF_MS = 1_000;
const refreshOwnerId = createRefreshId();

interface RefreshLease {
    version: 1;
    ownerId: string;
    fence: string;
    expiresAt: number;
}

function createRefreshId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function readRefreshLease(): RefreshLease | null {
    try {
        const raw = localStorage.getItem(REFRESH_LEASE_KEY);
        if (!raw) return null;
        const value = JSON.parse(raw) as Partial<RefreshLease>;
        if (
            value.version !== 1
            || typeof value.ownerId !== 'string'
            || typeof value.fence !== 'string'
            || typeof value.expiresAt !== 'number'
        ) return null;
        return value as RefreshLease;
    } catch {
        return null;
    }
}

function writeRefreshLease(lease: RefreshLease): boolean {
    try {
        localStorage.setItem(REFRESH_LEASE_KEY, JSON.stringify(lease));
        return true;
    } catch {
        return false;
    }
}

async function tryAcquireRefreshLease(): Promise<RefreshLease | null> {
    const now = Date.now();
    const existing = readRefreshLease();
    if (existing && existing.expiresAt > now && existing.ownerId !== refreshOwnerId) {
        return null;
    }
    const lease: RefreshLease = {
        version: 1,
        ownerId: refreshOwnerId,
        fence: createRefreshId(),
        expiresAt: now + REFRESH_LEASE_TTL_MS,
    };
    if (!writeRefreshLease(lease)) {
        throw new Error('Cross-tab refresh coordination storage is unavailable');
    }

    // Let simultaneous contenders publish before selecting the final writer.
    await delay(REFRESH_LEASE_SETTLE_MS);
    const confirmed = readRefreshLease();
    return confirmed?.ownerId === lease.ownerId && confirmed.fence === lease.fence
        ? lease
        : null;
}

function releaseRefreshLease(lease: RefreshLease): void {
    try {
        const current = readRefreshLease();
        if (current?.ownerId === lease.ownerId && current.fence === lease.fence) {
            localStorage.removeItem(REFRESH_LEASE_KEY);
        }
    } finally {
        try {
            const wake = new BroadcastChannel(REFRESH_LEASE_CHANNEL);
            wake.postMessage({ type: 'LEASE_RELEASED', fence: lease.fence });
            wake.close();
        } catch {
            // Polling remains authoritative when BroadcastChannel is absent.
        }
    }
}

async function waitForRefreshLease(): Promise<void> {
    await new Promise<void>((resolve) => {
        let settled = false;
        let wake: BroadcastChannel | null = null;
        const finish = () => {
            if (settled) return;
            settled = true;
            wake?.close();
            resolve();
        };
        const timer = window.setTimeout(finish, REFRESH_LEASE_POLL_MS);
        try {
            wake = new BroadcastChannel(REFRESH_LEASE_CHANNEL);
            wake.addEventListener('message', () => {
                window.clearTimeout(timer);
                finish();
            }, { once: true });
        } catch {
            wake = null;
        }
    });
}

type SessionRecoveryMode = 'hydrate' | 'bootstrap';

async function coordinateRefreshWithLease(mode: SessionRecoveryMode): Promise<string> {
    while (true) {
        const lease = await tryAcquireRefreshLease();
        if (!lease) {
            await waitForRefreshLease();
            continue;
        }

        const heartbeat = window.setInterval(() => {
            const current = readRefreshLease();
            if (current?.ownerId !== lease.ownerId || current.fence !== lease.fence) return;
            lease.expiresAt = Date.now() + REFRESH_LEASE_TTL_MS;
            writeRefreshLease(lease);
        }, REFRESH_LEASE_HEARTBEAT_MS);
        try {
            const current = readRefreshLease();
            if (current?.ownerId !== lease.ownerId || current.fence !== lease.fence) {
                continue;
            }
            return await performCookieRefreshAndHydration(mode);
        } finally {
            window.clearInterval(heartbeat);
            releaseRefreshLease(lease);
        }
    }
}

export class SessionSupersededError extends Error {
    constructor() {
        super('Session changed while refresh was in progress');
        this.name = 'SessionSupersededError';
    }
}

export class ConcurrentRotationPendingError extends Error {
    readonly cause: unknown;

    constructor(cause: unknown) {
        super('A concurrent session rotation is still pending');
        this.name = 'ConcurrentRotationPendingError';
        this.cause = cause;
    }
}

function csrfHeader(): Record<string, string> {
    const match = document.cookie.match(/(^| )csrf-token=([^;]+)/);
    return match ? { 'X-CSRF-Token': decodeURIComponent(match[2]) } : {};
}

async function ensureRefreshCsrfHeader(): Promise<Record<string, string>> {
    const existing = csrfHeader();
    if (existing['X-CSRF-Token']) return existing;

    // A fresh document can reach the protected shell before any ordinary API
    // request has issued the double-submit cookie. The dedicated refresh
    // client bypasses the main Axios interceptor, so bootstrap explicitly and
    // fail closed if the browser still cannot retain the cookie.
    await refreshClient.get('/csrf-token');
    const issued = csrfHeader();
    if (!issued['X-CSRF-Token']) {
        throw new Error('CSRF token bootstrap failed');
    }
    return issued;
}

function isConcurrentRotation(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const response = (error as {
        response?: { status?: number; data?: { error?: { code?: string } } };
    }).response;
    return response?.status === 409
        && response.data?.error?.code === 'REFRESH_ALREADY_ROTATED';
}

async function postCookieRefresh() {
    const refreshCsrfHeader = await ensureRefreshCsrfHeader();
    const retryDeadline = Date.now() + REFRESH_ROTATION_RETRY_WINDOW_MS;
    let backoffMs = 50;
    while (true) {
        try {
            return await refreshClient.post('/auth/refresh', {}, {
                headers: refreshCsrfHeader,
            });
        } catch (error) {
            if (!isConcurrentRotation(error)) throw error;

            // The winning response updates the origin-shared HttpOnly cookie.
            // Its response can arrive well after the DB commit observed by a
            // losing tab, so retry with bounded exponential backoff for the
            // full client request-timeout window.
            const jitteredBackoff = backoffMs + Math.floor(Math.random() * backoffMs);
            if (Date.now() + jitteredBackoff > retryDeadline) {
                throw new ConcurrentRotationPendingError(error);
            }
            await delay(jitteredBackoff);
            backoffMs = Math.min(backoffMs * 2, REFRESH_ROTATION_MAX_BACKOFF_MS);
        }
    }
}

async function performCookieRefreshAndHydration(mode: SessionRecoveryMode): Promise<string> {
    const startingState = useAuthStore.getState();
    const expectedEpoch = startingState.sessionEpoch;
    const hasPersistedIdentity = Boolean(startingState.isAuthenticated && startingState.user);
    if (mode === 'hydrate' && !hasPersistedIdentity) {
        throw new SessionSupersededError();
    }

    // The HttpOnly refresh cookie is origin-shared and is the only token source
    // that reflects a rotation completed by another tab. Never send the stale,
    // tab-local Zustand refresh token as a competing body credential here.
    try {
        const refreshResponse = await postCookieRefresh();
        const accessToken = refreshResponse.data?.data?.accessToken;
        if (typeof accessToken !== 'string') {
            throw new Error('Invalid session refresh response');
        }

        const meResponse = await refreshClient.get('/auth/me', {
            headers: { Authorization: `Bearer ${accessToken}` },
        });
        const user = meResponse.data?.data;
        if (!user || typeof user.id !== 'string') {
            throw new Error('Invalid session profile response');
        }

        const hydratedUser = {
            ...user,
            companyName: user.company?.name,
            terminology: user.company?.terminology,
        };
        const current = useAuthStore.getState();
        if (hasPersistedIdentity) {
            const applied = current.applyHydratedSession(
                accessToken,
                hydratedUser,
                expectedEpoch,
            );
            if (!applied) throw new SessionSupersededError();
        } else {
            if (
                current.sessionEpoch !== expectedEpoch
                || current.isAuthenticated
                || current.user
                || current.token
            ) {
                throw new SessionSupersededError();
            }
            // The HttpOnly refresh cookie is the server authority. Rebuild the
            // stripped client identity only after refresh rotation and /me
            // both succeed; a missing/invalid cookie leaves the route closed.
            current.login(accessToken, hydratedUser);
        }
        return accessToken;
    } catch (error) {
        if (useAuthStore.getState().sessionEpoch !== expectedEpoch) {
            throw new SessionSupersededError();
        }
        throw error;
    }
}

async function coordinateOriginRefresh(mode: SessionRecoveryMode): Promise<string> {
    const lockManager = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (lockManager?.request) {
        // Web Locks are origin-wide: every waiting tab enters its own callback
        // after the prior cookie rotation and hydration have fully completed.
        const accessToken = await lockManager.request(
            ORIGIN_REFRESH_LOCK,
            { mode: 'exclusive' },
            () => performCookieRefreshAndHydration(mode),
        );
        return accessToken;
    }

    return coordinateRefreshWithLease(mode);
}

function startCoordinatedSessionRecovery(mode: SessionRecoveryMode): Promise<string> {
    if (inFlightRefresh) return inFlightRefresh;

    inFlightRefresh = coordinateOriginRefresh(mode).catch((error) => {
        if (
            !(error instanceof SessionSupersededError)
            && !(error instanceof ConcurrentRotationPendingError)
        ) {
            const current = useAuthStore.getState();
            if (current.isAuthenticated || current.user || current.token) current.logout();
        }
        throw error;
    }).finally(() => {
        inFlightRefresh = null;
    });

    return inFlightRefresh;
}

/**
 * One rotation coordinator shared by Axios recovery and Socket.IO recovery.
 * It also hydrates the canonical user snapshot so role/rank UI gates change at
 * the same moment as the new authorization-version token.
 */
export function refreshAndHydrateSession(): Promise<string> {
    return startCoordinatedSessionRecovery('hydrate');
}

/**
 * Recover a protected browser route from the server-owned HttpOnly refresh
 * cookie when the client-side identity summary is absent or unavailable.
 */
export function bootstrapSessionFromCookies(): Promise<string> {
    return startCoordinatedSessionRecovery('bootstrap');
}

/** @internal */
export function _resetSessionRefreshForTesting(): void {
    inFlightRefresh = null;
}

/** @internal Test-only adapter injection for interceptor integration tests. */
export function _setSessionRefreshAdapterForTesting(adapter: AxiosAdapter): () => void {
    const previousAdapter = refreshClient.defaults.adapter;
    refreshClient.defaults.adapter = adapter;
    return () => {
        refreshClient.defaults.adapter = previousAdapter;
    };
}
