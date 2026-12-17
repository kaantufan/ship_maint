import axios, { type AxiosAdapter } from 'axios';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { endExpiredSession, isSessionRefusal, refreshAndHydrateSession, SessionSupersededError } from './sessionRefresh';
import { assertOnlineForMutation } from '../db/offlinePolicy';
import { localizeApiErrorMessage } from '../lib/apiError';

declare module 'axios' {
    interface AxiosRequestConfig {
        skipOnlineGuard?: boolean;
    }

    interface InternalAxiosRequestConfig {
        skipOnlineGuard?: boolean;
    }
}

export const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

const api = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
    headers: {
        'Content-Type': 'application/json',
    },
    withCredentials: true, // Send cookies with every request
});

const csrfBootstrapClient = axios.create({
    baseURL: API_BASE_URL,
    timeout: 30000,
    withCredentials: true,
});

const CSRF_EXEMPT_MUTATIONS = new Set([
    'POST /auth/login',
    'POST /v1/auth/login',
    'POST /auth/admin/login',
    'POST /v1/auth/admin/login',
    'POST /auth/verify-email',
    'POST /v1/auth/verify-email',
    'POST /auth/set-password',
    'POST /v1/auth/set-password',
    'POST /auth/forgot-password',
    'POST /v1/auth/forgot-password',
    'POST /auth/reset-password',
    'POST /v1/auth/reset-password',
    'POST /register',
    'POST /v1/register',
    'POST /error-report',
]);

let csrfBootstrapInFlight: Promise<string> | null = null;

interface RequestAuthoritySnapshot {
    sessionEpoch: number;
    isAuthenticated: boolean;
    userId: string | null;
    companyId: string | null;
    facilityId: string | null;
    token: string | null;
}

function canonicalRequestPath(url: string | undefined): string {
    const path = (url ?? '').split(/[?#]/, 1)[0]?.replace(/\/+$/, '') || '/';
    return path.startsWith('/') ? path : `/${path}`;
}

async function ensureCsrfToken(): Promise<string> {
    const existing = getCookie('csrf-token');
    if (existing) return existing;
    if (csrfBootstrapInFlight) return csrfBootstrapInFlight;

    csrfBootstrapInFlight = csrfBootstrapClient.get('/csrf-token')
        .then(() => {
            const token = getCookie('csrf-token');
            if (!token) {
                throw Object.assign(
                    new Error('Browser rejected the CSRF cookie'),
                    { code: 'CSRF_TOKEN_UNAVAILABLE' },
                );
            }
            return token;
        })
        .finally(() => {
            csrfBootstrapInFlight = null;
        });
    return csrfBootstrapInFlight;
}

function captureRequestAuthority(): RequestAuthoritySnapshot {
    const session = useAuthStore.getState();
    return {
        sessionEpoch: session.sessionEpoch,
        isAuthenticated: session.isAuthenticated,
        userId: session.user?.id ?? null,
        companyId: session.user?.companyId ?? null,
        facilityId: useFacilityStore.getState().currentFacilityId,
        token: session.token,
    };
}

function revalidateRequestAuthority(snapshot: RequestAuthoritySnapshot) {
    const session = useAuthStore.getState();
    const facilityId = useFacilityStore.getState().currentFacilityId;
    if (
        session.sessionEpoch !== snapshot.sessionEpoch
        || session.isAuthenticated !== snapshot.isAuthenticated
        || (session.user?.id ?? null) !== snapshot.userId
        || (session.user?.companyId ?? null) !== snapshot.companyId
        || facilityId !== snapshot.facilityId
        || (snapshot.isAuthenticated && !session.token)
    ) {
        throw new SessionSupersededError();
    }
    return session;
}

// Flag to prevent multiple simultaneous refresh attempts
let isRefreshing = false;
let failedQueue: Array<{ resolve: (value?: string) => void; reject: (reason?: unknown) => void }> = [];

const processQueue = (error: unknown, token: string | null = null) => {
    failedQueue.forEach(({ resolve, reject }) => {
        if (error) {
            reject(error);
        } else {
            resolve(token ?? undefined);
        }
    });
    failedQueue = [];
};

// Helper to read a cookie value by name
export function getCookie(name: string): string | null {
    const match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
    const value = match?.[2];
    return typeof value === 'string' ? decodeURIComponent(value) : null;
}

// Request interceptor — send Bearer token + CSRF token
api.interceptors.request.use(
    async (config) => {
        const method = (config.method || 'GET').toUpperCase();
        const requestAuthority = captureRequestAuthority();
        const requestToken = requestAuthority.token;
        // Every application state-changing request shares this boundary. The
        // check runs at request time (rather than when a form rendered), so a
        // browser that goes offline between typing and submit cannot enqueue
        // or attempt a mutation. Authentication bootstrap/logout are allowed
        // to reach the server so their existing session handling can decide
        // how to recover locally.
        const skipOnlineGuard = config.skipOnlineGuard;
        const authBootstrap = ['/auth/login', '/auth/select-workspace', '/auth/refresh', '/auth/logout']
            .some((path) => config.url?.includes(path));
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !skipOnlineGuard && !authBootstrap) {
            assertOnlineForMutation(typeof navigator === 'undefined' || navigator.onLine);
        }

        const token = requestToken;
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        // A-05: Attach current facility context so backend facilityResolver can enforce
        // facility-level tenant isolation. Opt-out: config.headers['X-Facility-ID-Skip']='true'
        const skipFacility = config.headers['X-Facility-ID-Skip'] === 'true';
        if (!skipFacility) {
            const facilityId = requestAuthority.facilityId;
            if (facilityId) {
                config.headers['X-Facility-ID'] = facilityId;
            }
        } else {
            delete config.headers['X-Facility-ID-Skip'];
        }

        // Attach CSRF token for state-changing requests
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            const routeKey = `${method} ${canonicalRequestPath(config.url)}`;
            const csrfToken = CSRF_EXEMPT_MUTATIONS.has(routeKey)
                ? getCookie('csrf-token')
                : await ensureCsrfToken();
            if (!CSRF_EXEMPT_MUTATIONS.has(routeKey)) {
                const currentSession = revalidateRequestAuthority(requestAuthority);
                // Token rotation does not change the principal or authorization
                // epoch. Preserve that legitimate refresh path while ensuring a
                // delayed mutation leaves the interceptor with the newest token.
                if (currentSession.token && currentSession.token !== requestToken) {
                    config.headers.Authorization = `Bearer ${currentSession.token}`;
                }
            }
            if (csrfToken) config.headers['X-CSRF-Token'] = csrfToken;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

// Response interceptor — handle 401 with automatic token refresh
api.interceptors.response.use(
    (response) => {
        // Guard: reject 2xx responses that carry { success: false, error: {...} }
        // so React Query treats them as errors instead of passing error objects to components.
        if (response.data?.success === false && response.data?.error) {
            const errObj = response.data.error;
            const message = typeof errObj === 'string'
                ? errObj
                : localizeApiErrorMessage(errObj?.code, errObj?.message || 'Request failed');
            const err = Object.assign(new Error(message), {
                response,
                code: typeof errObj === 'object' && errObj !== null && 'code' in errObj
                    && typeof errObj.code === 'string'
                    ? errObj.code
                    : undefined,
            });
            return Promise.reject(err);
        }
        return response;
    },
    async (error) => {
        const originalRequest = error.config;

        // If 401 and not already retrying
        if (error.response?.status === 401 && !originalRequest._retry) {
            // Invalid login credentials are an expected form error. Preserve the current
            // page so Login can display the backend message instead of reloading it away.
            if (
                originalRequest.url?.includes('/auth/login')
                || originalRequest.url?.includes('/auth/select-workspace')
                || originalRequest.url?.includes('/auth/impersonation/exchange')
            ) {
                return Promise.reject(error);
            }

            // A rejected refresh means the existing session is no longer recoverable.
            if (originalRequest.url?.includes('/auth/refresh')) {
                endExpiredSession();
                return Promise.reject(error);
            }

            if (isRefreshing) {
                // Queue this request until the refresh completes
                return new Promise((resolve, reject) => {
                    failedQueue.push({ resolve, reject });
                }).then((token) => {
                    if (token) {
                        originalRequest.headers.Authorization = `Bearer ${token}`;
                    }
                    return api(originalRequest);
                });
            }

            originalRequest._retry = true;
            isRefreshing = true;
            const signedInBeforeRefresh = useAuthStore.getState().isAuthenticated;

            try {
                const accessToken = await refreshAndHydrateSession();
                processQueue(null, accessToken);
                originalRequest.headers.Authorization = `Bearer ${accessToken}`;
                return api(originalRequest);
            } catch (refreshError) {
                processQueue(refreshError, null);
                if (refreshError instanceof SessionSupersededError) {
                    // The request belonged to an older principal. Reject it,
                    // but never clear or redirect the newer session that won
                    // the epoch compare-and-swap.
                    return Promise.reject(refreshError);
                }
                // A timeout, lost connection or server error keeps the session and the page;
                // only this request fails, and the next 401 tries the refresh again. A signed-in
                // session that cannot go on was already ended, with the notice, by the refresh code.
                if (isSessionRefusal(refreshError) && !signedInBeforeRefresh) endExpiredSession(false);
                return Promise.reject(refreshError);
            } finally {
                isRefreshing = false;
            }
        }

        // Normalize structured error responses for backward compatibility.
        // Backend sends { error: { code, message } } but existing catch blocks
        // read error.response.data.error as a string.
        if (error.response?.data?.error && typeof error.response.data.error === 'object') {
            const structured = error.response.data.error;
            error.response.data.errorCode = structured.code;
            error.response.data.error = localizeApiErrorMessage(
                structured.code,
                structured.message || structured.code || 'An error occurred',
                error.response.status,
            );
        }

        return Promise.reject(error);
    }
);

export default api;

/** @internal Focused interceptor tests only. */
export function _resetCsrfBootstrapForTesting(): void {
    csrfBootstrapInFlight = null;
}

/** @internal Focused interceptor tests only. */
export function _setCsrfBootstrapAdapterForTesting(adapter: AxiosAdapter): () => void {
    const previousAdapter = csrfBootstrapClient.defaults.adapter;
    csrfBootstrapClient.defaults.adapter = adapter;
    return () => {
        csrfBootstrapClient.defaults.adapter = previousAdapter;
    };
}
