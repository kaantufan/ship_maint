import axios from 'axios';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { refreshAndHydrateSession, SessionSupersededError } from './sessionRefresh';
import { assertOnlineForMutation } from '../db/offlinePolicy';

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
    (config) => {
        const method = (config.method || 'GET').toUpperCase();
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

        const token = useAuthStore.getState().token;
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        // A-05: Attach current facility context so backend facilityResolver can enforce
        // facility-level tenant isolation. Opt-out: config.headers['X-Facility-ID-Skip']='true'
        const skipFacility = config.headers['X-Facility-ID-Skip'] === 'true';
        if (!skipFacility) {
            const facilityId = useFacilityStore.getState().currentFacilityId;
            if (facilityId) {
                config.headers['X-Facility-ID'] = facilityId;
            }
        } else {
            delete config.headers['X-Facility-ID-Skip'];
        }

        // Attach CSRF token for state-changing requests
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            const csrfToken = getCookie('csrf-token');
            if (csrfToken) {
                config.headers['X-CSRF-Token'] = csrfToken;
            }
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
            const message = typeof errObj === 'string' ? errObj : errObj?.message || 'Request failed';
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
            ) {
                return Promise.reject(error);
            }

            // A rejected refresh means the existing session is no longer recoverable.
            if (originalRequest.url?.includes('/auth/refresh')) {
                useAuthStore.getState().logout();
                try { localStorage.removeItem('auth-storage'); } catch { /* Storage unavailable. */ }
                window.location.href = '/login';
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
                useAuthStore.getState().logout();
                try { localStorage.removeItem('auth-storage'); } catch { /* Storage unavailable. */ }
                window.location.href = '/login';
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
            error.response.data.error = structured.message || structured.code || 'An error occurred';
        }

        return Promise.reject(error);
    }
);

export default api;
