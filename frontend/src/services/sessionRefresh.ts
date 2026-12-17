import axios from 'axios';
import type { AxiosAdapter } from 'axios';
import { useAuthStore } from '../store/authStore';
import {
    clearRefreshOutcomeUnknown,
    markRefreshOutcomeUnknown,
    refreshOutcomeUnknownSince,
} from './sessionCoordination';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';
const refreshClient = axios.create({
    baseURL: API_BASE_URL,
    // Short enough that the one follow-up after a timeout still falls inside REFRESH_SAFE_WINDOW_MS.
    timeout: 20_000,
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
// A refresh whose answer never arrived may still have rotated the cookie on the server. The server forgives the old
// cookie for 45 s (REFRESH_ROTATION_RETRY_GRACE_MS, from the lost request's arrival) and after that treats it as
// stolen: it ends every session of the user, mobile included. So this browser sends the cookie to /auth/refresh only
// within 30 s of the first unanswered send, leaving 15 s for a slower link on the later request.
const REFRESH_SAFE_WINDOW_MS = 30_000;
const REFRESH_FOLLOW_UP_DELAY_MS = 2_000;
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

/**
 * The refresh cookie may already have been replaced on the server (an earlier refresh got no answer) and it is too
 * late to ask: sending it to /auth/refresh now would look like a stolen token. The cookie is dropped through logout.
 */
export class RefreshCookieUnsafeError extends Error {
    constructor() {
        super('The refresh cookie may be stale and can no longer be sent safely');
        this.name = 'RefreshCookieUnsafeError';
    }
}

/** Until when the cookie may still be sent to /auth/refresh, or null when its state is known. */
function refreshSafeUntil(): number | null {
    const since = refreshOutcomeUnknownSince();
    if (since === null) return null;
    // A clock that moved back can no longer measure the server's 45 s: the window is over.
    return Date.now() < since ? 0 : since + REFRESH_SAFE_WINDOW_MS;
}

function responseStatus(error: unknown): number | undefined {
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
    return typeof status === 'number' ? status : undefined;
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
        const safeUntil = refreshSafeUntil();
        if (safeUntil !== null && Date.now() >= safeUntil) throw new RefreshCookieUnsafeError();
        // Recorded before sending: a tab closed or a machine shut down mid-request leaves the record behind, so the
        // next start never sends a possibly replaced cookie late. Cleared once the hydration sees a real success.
        const unknownBefore = refreshOutcomeUnknownSince();
        markRefreshOutcomeUnknown(Date.now());
        try {
            return await refreshClient.post('/auth/refresh', {}, {
                headers: refreshCsrfHeader,
            });
        } catch (error) {
            const status = responseStatus(error);
            // 401: the server refused the cookie and cleared it. Another 4xx (CSRF, rate limit) was turned away before
            // any rotation: back to the earlier state. 409: the cookie is a replaced one. No answer or a 5xx (a proxy
            // may have timed out after the server rotated): it may be. Those two keep the record.
            if (status === 401) clearRefreshOutcomeUnknown();
            else if (status !== undefined && status < 500 && status !== 409 && unknownBefore === null) clearRefreshOutcomeUnknown();
            if (!isConcurrentRotation(error)) throw error;

            // The winning response updates the origin-shared HttpOnly cookie.
            // Its response can arrive well after the DB commit observed by a
            // losing tab, so retry with bounded exponential backoff for the
            // full client request-timeout window.
            const jitteredBackoff = backoffMs + Math.floor(Math.random() * backoffMs);
            if (Date.now() + jitteredBackoff > Math.min(retryDeadline, refreshSafeUntil() ?? Infinity)) {
                // The cookie stays one the server has replaced: it must never be sent to /auth/refresh again.
                markRefreshOutcomeUnknown(0);
                throw new ConcurrentRotationPendingError(error);
            }
            await delay(jitteredBackoff);
            backoffMs = Math.min(backoffMs * 2, REFRESH_ROTATION_MAX_BACKOFF_MS);
        }
    }
}

/**
 * Logout with the cookie this browser holds: the server revokes this browser's token chain (a lost successor too)
 * and clears the cookie, without the stolen-token response. Returns the failure, or null once the server answered.
 */
async function forgetRefreshCookie(): Promise<unknown> {
    try {
        await refreshClient.post('/auth/logout', {}, { headers: await ensureRefreshCsrfHeader() });
        clearRefreshOutcomeUnknown();
        return null;
    } catch (error) {
        return error;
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
        // Only a real answer from the server carries a token; then the cookie it set is current.
        clearRefreshOutcomeUnknown();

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
        if (error instanceof RefreshCookieUnsafeError) {
            // Without an answer the session stays (offline); the next attempt tries the logout again.
            const failure = await forgetRefreshCookie();
            if (failure) throw failure;
        } else if (error instanceof ConcurrentRotationPendingError) {
            await forgetRefreshCookie();
        }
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

/**
 * True only when the session cannot go on: the server refused it (401/403 on refresh or /me), or this browser's
 * cookie was replaced on the server and the new one never arrived (a rotation that stays pending, or a stale cookie
 * that was dropped). A timeout, a lost connection or a 5xx says nothing about the session, so it must never log
 * anyone out: on a ship's link that would throw away the page and what was typed.
 */
export function isSessionRefusal(error: unknown): boolean {
    if (error instanceof ConcurrentRotationPendingError || error instanceof RefreshCookieUnsafeError) return true;
    const status = responseStatus(error);
    return status === 401 || status === 403;
}

/**
 * The session cannot go on: sign out and go to the login page. A user who was signed in is told why
 * (reason=expired) and is brought back to this page after signing in (next).
 */
export function endExpiredSession(wasSignedIn = useAuthStore.getState().isAuthenticated) {
    useAuthStore.getState().logout();
    try { localStorage.removeItem('auth-storage'); } catch { /* Storage unavailable. */ }
    const { pathname, search, hash } = window.location;
    window.location.href = wasSignedIn && pathname !== '/login'
        ? `/login?reason=expired&next=${encodeURIComponent(`${pathname}${search}${hash}`)}`
        : '/login';
}

let followUpRefresh: { cancel: () => void } | null = null;

/**
 * After a refresh that got no answer, ask once more (when the browser is back online, or after a short pause) while
 * the server still forgives the old cookie, so a lost answer is found out in time. The follow-up never schedules
 * another one.
 */
function scheduleFollowUpRefresh(): void {
    const safeUntil = refreshSafeUntil();
    if (followUpRefresh || safeUntil === null || Date.now() >= safeUntil) return;
    const run = () => {
        followUpRefresh?.cancel();
        followUpRefresh = null;
        const stillUntil = refreshSafeUntil();
        const { isAuthenticated, user, token } = useAuthStore.getState();
        if (stillUntil === null || Date.now() >= stillUntil || !isAuthenticated || !user || !token) return;
        void startCoordinatedSessionRecovery('hydrate', false).catch(() => undefined);
    };
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const timer = window.setTimeout(run, offline ? safeUntil - Date.now() : REFRESH_FOLLOW_UP_DELAY_MS);
    if (offline) window.addEventListener('online', run);
    followUpRefresh = {
        cancel: () => {
            window.clearTimeout(timer);
            window.removeEventListener('online', run);
        },
    };
}

function startCoordinatedSessionRecovery(mode: SessionRecoveryMode, followUp = true): Promise<string> {
    if (inFlightRefresh) return inFlightRefresh;

    inFlightRefresh = coordinateOriginRefresh(mode).catch((error) => {
        // The one place that ends a session after a refresh: the API client and the socket only report.
        if (isSessionRefusal(error)) {
            const current = useAuthStore.getState();
            if (current.isAuthenticated && current.token) endExpiredSession(true);
            else if (current.isAuthenticated || current.user || current.token) current.logout();
        } else if (followUp && mode === 'hydrate' && !(error instanceof SessionSupersededError)) {
            scheduleFollowUpRefresh();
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
    followUpRefresh?.cancel();
    followUpRefresh = null;
    clearRefreshOutcomeUnknown();
}

/** @internal Test-only adapter injection for interceptor integration tests. */
export function _setSessionRefreshAdapterForTesting(adapter: AxiosAdapter): () => void {
    const previousAdapter = refreshClient.defaults.adapter;
    refreshClient.defaults.adapter = adapter;
    return () => {
        refreshClient.defaults.adapter = previousAdapter;
    };
}
