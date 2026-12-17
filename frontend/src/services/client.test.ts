/**
 * client.test.ts — Tier 4 axios client interceptor suite
 *
 * Tests the exported helpers and the structural invariants of the interceptors.
 * We cannot mock axios interceptors at runtime easily, so we test:
 *  (1) getCookie() parses document.cookie correctly
 *  (2) API_BASE_URL falls back to '/api'
 *  (3) The client module exports a default axios instance
 *  (4) Request interceptor injects Authorization header from authStore
 *  (5) Response interceptor normalises { success: false, error: {...} } envelope
 *  (6) 401 handling logic: queues requests when isRefreshing=true
 *
 * Note: Full interceptor integration requires real HTTP calls or complex
 * nock setup. We test the pure helper functions and contract rather than
 * exercising the full refresh loop.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';
import { ONLINE_REQUIRED } from '../db/offlinePolicy';

// ─── getCookie ────────────────────────────────────────────────────────────────

// Import after potential side-effects (authStore import)
import { getCookie, API_BASE_URL } from './client';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

// ─────────────────────────────────────────────────────────────────────────────
// getCookie()
// ─────────────────────────────────────────────────────────────────────────────

describe('getCookie()', () => {
    const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');

    afterEach(() => {
        // Reset cookie mock
        if (originalCookie) {
            try { Object.defineProperty(document, 'cookie', originalCookie); } catch {}
        }
    });

    function mockCookie(value: string) {
        Object.defineProperty(document, 'cookie', {
            get: () => value,
            configurable: true,
        });
    }

    it('returns cookie value when it exists', () => {
        mockCookie('csrf-token=abc123; session=xyz');
        expect(getCookie('csrf-token')).toBe('abc123');
    });

    it('returns null when cookie does not exist', () => {
        mockCookie('other=value');
        expect(getCookie('csrf-token')).toBeNull();
    });

    it('returns null when cookie string is empty', () => {
        mockCookie('');
        expect(getCookie('any-cookie')).toBeNull();
    });

    it('handles URL-encoded cookie values', () => {
        mockCookie('my-cookie=hello%20world');
        expect(getCookie('my-cookie')).toBe('hello world');
    });

    it('handles multiple cookies — returns the correct one', () => {
        mockCookie('a=1; csrf-token=tok-789; b=2');
        expect(getCookie('csrf-token')).toBe('tok-789');
        expect(getCookie('a')).toBe('1');
        expect(getCookie('b')).toBe('2');
    });

    it('does not return partial matches (prefixed name)', () => {
        mockCookie('x-csrf-token=wrong; csrf-token=right');
        expect(getCookie('csrf-token')).toBe('right');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// API_BASE_URL constant
// ─────────────────────────────────────────────────────────────────────────────

describe('API_BASE_URL', () => {
    it('exports a non-empty string', () => {
        expect(typeof API_BASE_URL).toBe('string');
        expect(API_BASE_URL.length).toBeGreaterThan(0);
    });

    it('is /api when VITE_API_URL is not set (test env)', () => {
        // In the test environment, import.meta.env.VITE_API_URL is not set
        // so the constant falls back to '/api'
        expect(API_BASE_URL).toBe('/api');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// axios client instance
// ─────────────────────────────────────────────────────────────────────────────

describe('axios client instance', () => {
    it('exports a default axios instance with interceptors', async () => {
        const client = await import('./client');
        const api = client.default;

        expect(api).toBeDefined();
        // Axios instances expose interceptors object
        expect(api.interceptors).toBeDefined();
        expect(api.interceptors.request).toBeDefined();
        expect(api.interceptors.response).toBeDefined();
    });

    it('has at least one request interceptor registered', async () => {
        const client = await import('./client');
        const api = client.default;
        // Axios interceptor manager has a handlers array
        const handlers = (api.interceptors.request as any).handlers;
        expect(Array.isArray(handlers)).toBe(true);
        expect(handlers.filter(Boolean).length).toBeGreaterThan(0);
    });

    it('has at least one response interceptor registered', async () => {
        const client = await import('./client');
        const api = client.default;
        const handlers = (api.interceptors.response as any).handlers;
        expect(Array.isArray(handlers)).toBe(true);
        expect(handlers.filter(Boolean).length).toBeGreaterThan(0);
    });

    it('preserves the login page when invalid credentials return 401', async () => {
        const client = await import('./client');
        const handlers = (client.default.interceptors.response as any).handlers;
        const rejected = handlers.find(Boolean)?.rejected as (error: unknown) => Promise<never>;
        const logoutSpy = vi.spyOn(useAuthStore.getState(), 'logout');
        const locationBefore = window.location.href;
        const error = {
            config: { url: '/auth/login' },
            response: { status: 401 },
        };

        try {
            await expect(rejected(error)).rejects.toBe(error);
            expect(logoutSpy).not.toHaveBeenCalled();
            expect(window.location.href).toBe(locationBefore);
        } finally {
            logoutSpy.mockRestore();
        }
    });

    describe('when the refresh of an expired access token fails (real refresh client)', () => {
        const realLocation = window.location;
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        let restoreRefreshAdapter: () => void = () => undefined;
        let restoreApiAdapter: () => void = () => undefined;

        const httpError = (config: InternalAxiosRequestConfig, status: number) => new AxiosError(
            `Request failed with status code ${status}`,
            AxiosError.ERR_BAD_RESPONSE,
            config,
            undefined,
            { config, data: { success: false, error: { code: 'X', message: 'x' } }, headers: {}, status, statusText: String(status) },
        );
        const stubLocation = () => {
            const location = { pathname: '/work-orders/wo-1', search: '?tab=checklist', hash: '#step-2', href: 'http://localhost/work-orders/wo-1?tab=checklist#step-2', origin: 'http://localhost' };
            Object.defineProperty(window, 'location', { value: location, configurable: true, writable: true });
            return location;
        };
        /** Every API call answers 401 (expired access token); `refresh` decides how /auth/refresh fails. */
        const install = async (refresh: (config: InternalAxiosRequestConfig) => never) => {
            const client = await import('./client');
            const sessionRefresh = await import('./sessionRefresh');
            const requests: string[] = [];
            const adapter: AxiosAdapter = async (config) => {
                requests.push(config.url ?? '');
                if (config.url === '/csrf-token') return { config, data: {}, headers: {}, status: 200, statusText: 'OK' };
                if (config.url === '/auth/refresh') return refresh(config);
                throw httpError(config, 401);
            };
            const previousApiAdapter = client.default.defaults.adapter;
            client.default.defaults.adapter = adapter;
            restoreApiAdapter = () => { client.default.defaults.adapter = previousApiAdapter; };
            restoreRefreshAdapter = sessionRefresh._setSessionRefreshAdapterForTesting(adapter);
            sessionRefresh._resetSessionRefreshForTesting();
            // The refresh client sends the double-submit CSRF token it reads from the cookie.
            Object.defineProperty(document, 'cookie', { configurable: true, get: () => 'csrf-token=t', set: () => undefined });
            useAuthStore.getState().login('expired-access', 'refresh', { id: 'u1', email: 'u@example.com', name: 'U', role: 'TECHNICIAN', companyId: 'c1', companyName: 'C' });
            return { api: client.default, requests };
        };

        afterEach(() => {
            Object.defineProperty(window, 'location', { value: realLocation, configurable: true, writable: true });
            Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
            restoreApiAdapter();
            restoreRefreshAdapter();
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            else Reflect.deleteProperty(document, 'cookie');
            useAuthStore.getState().logout();
        });

        it.each([401, 403])('a %s refusal ends the session, says why and returns the user to this page', async (status) => {
            const location = stubLocation();
            const { api } = await install((config) => { throw httpError(config, status); });

            await expect(api.get('/work-orders')).rejects.toBeTruthy();

            expect(useAuthStore.getState().isAuthenticated).toBe(false);
            expect(location.href).toBe('/login?reason=expired&next=%2Fwork-orders%2Fwo-1%3Ftab%3Dchecklist%23step-2');
        });

        it('a 401 answering /auth/refresh itself ends the session without a second refresh attempt', async () => {
            const location = stubLocation();
            const { api, requests } = await install((config) => { throw httpError(config, 401); });
            const handlers = (api.interceptors.response as unknown as {
                handlers: Array<{ rejected?: (error: unknown) => Promise<never> } | null>;
            }).handlers;
            const rejected = handlers.find(Boolean)?.rejected as (error: unknown) => Promise<never>;
            const error = { config: { url: '/auth/refresh' }, response: { status: 401 } };

            await expect(rejected(error)).rejects.toBe(error);

            expect(requests).not.toContain('/auth/refresh');
            expect(useAuthStore.getState().isAuthenticated).toBe(false);
            expect(location.href).toBe('/login?reason=expired&next=%2Fwork-orders%2Fwo-1%3Ftab%3Dchecklist%23step-2');
        });

        it.each([
            ['a lost connection', (config: InternalAxiosRequestConfig) => { throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config); }],
            ['a timeout', (config: InternalAxiosRequestConfig) => { throw new AxiosError('timeout of 30000ms exceeded', AxiosError.ECONNABORTED, config); }],
            ['a server error', (config: InternalAxiosRequestConfig) => { throw httpError(config, 503); }],
        ])('%s keeps the session and the page and fails only the request', async (_label, refresh) => {
            const location = stubLocation();
            const { api } = await install(refresh as (config: InternalAxiosRequestConfig) => never);

            await expect(api.get('/work-orders')).rejects.toBeTruthy();

            expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, token: 'expired-access' });
            expect(location.href).toBe('http://localhost/work-orders/wo-1?tab=checklist#step-2');
        });

        it('a rotation that stays pending (its answer was lost) ends the session with the notice and drops the cookie', async () => {
            vi.useFakeTimers();
            try {
                const location = stubLocation();
                const { api, requests } = await install((config) => {
                    throw new AxiosError('Conflict', AxiosError.ERR_BAD_REQUEST, config, undefined, {
                        config, data: { error: { code: 'REFRESH_ALREADY_ROTATED' } }, headers: {}, status: 409, statusText: 'Conflict',
                    });
                });

                const request = api.get('/work-orders').catch((error: unknown) => error);
                await vi.advanceTimersByTimeAsync(31_000);
                await request;

                expect(requests[requests.length - 1]).toBe('/auth/logout');
                expect(useAuthStore.getState().isAuthenticated).toBe(false);
                expect(location.href).toBe('/login?reason=expired&next=%2Fwork-orders%2Fwo-1%3Ftab%3Dchecklist%23step-2');
            } finally {
                vi.useRealTimers();
            }
        });

        it('offline, refreshes once for requests failing together, and tries again only on the next request', async () => {
            Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
            const location = stubLocation();
            const { api, requests } = await install((config) => { throw new AxiosError('Network Error', AxiosError.ERR_NETWORK, config); });

            const together = await Promise.allSettled([api.get('/work-orders'), api.get('/dashboard/stats')]);
            expect(together.map((result) => result.status)).toEqual(['rejected', 'rejected']);
            expect(requests.filter((url) => url === '/auth/refresh')).toHaveLength(1);

            await expect(api.get('/work-orders')).rejects.toBeTruthy();
            expect(requests.filter((url) => url === '/auth/refresh')).toHaveLength(2);
            expect(useAuthStore.getState().isAuthenticated).toBe(true);
            expect(location.href).toBe('http://localhost/work-orders/wo-1?tab=checklist#step-2');
        });
    });

    it('leaves workspace selection expiry to its screen instead of attempting a refresh', async () => {
        const client = await import('./client');
        const handlers = (client.default.interceptors.response as unknown as {
            handlers: Array<{ rejected?: (error: unknown) => Promise<never> } | null>;
        }).handlers;
        const rejected = handlers.find(Boolean)?.rejected as (error: unknown) => Promise<never>;
        const logoutSpy = vi.spyOn(useAuthStore.getState(), 'logout');
        const error = {
            config: { url: '/auth/select-workspace' },
            response: { status: 401 },
        };

        await expect(rejected(error)).rejects.toBe(error);
        expect(logoutSpy).not.toHaveBeenCalled();
    });

    it('blocks ordinary offline mutations but preserves skipOnlineGuard through the adapter config', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
        const adapter = vi.fn<AxiosAdapter>(async (config) => ({
            data: { reachedAdapter: true },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
        }));
        api.defaults.adapter = adapter;
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

        try {
            await expect(api.post('/work-orders', { title: 'offline' }))
                .rejects.toMatchObject({ code: ONLINE_REQUIRED });
            expect(adapter).not.toHaveBeenCalled();

            await expect(api.post('/register', { name: 'bootstrap' }, { skipOnlineGuard: true }))
                .resolves.toMatchObject({ data: { reachedAdapter: true } });
            expect(adapter).toHaveBeenCalledWith(expect.objectContaining({
                skipOnlineGuard: true,
                url: '/register',
            }));
        } finally {
            api.defaults.adapter = originalAdapter;
            if (onlineDescriptor) Object.defineProperty(navigator, 'onLine', onlineDescriptor);
        }
    });

    it('bootstraps a missing CSRF cookie before the first protected mutation', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
        let cookie = '';
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => cookie,
            set: (value: string) => {
                cookie = value.split(';', 1)[0] ?? '';
            },
        });
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const adapter = vi.fn<AxiosAdapter>(async (config) => {
            if (config.url === '/csrf-token') document.cookie = 'csrf-token=issued-token; Path=/';
            return {
                data: { success: true },
                status: 200,
                statusText: 'OK',
                headers: {},
                config,
            };
        });
        api.defaults.adapter = adapter;
        const restoreCsrfAdapter = client._setCsrfBootstrapAdapterForTesting(adapter);

        try {
            await api.post('/tenant-access', { name: 'Protected write' });
            expect(adapter.mock.calls.map(([config]) => config.url)).toEqual([
                '/csrf-token',
                '/tenant-access',
            ]);
            expect(adapter.mock.calls[1]?.[0].headers?.['X-CSRF-Token']).toBe('issued-token');
        } finally {
            restoreCsrfAdapter();
            api.defaults.adapter = originalAdapter;
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            if (onlineDescriptor) Object.defineProperty(navigator, 'onLine', onlineDescriptor);
            client._resetCsrfBootstrapForTesting();
        }
    });

    it('rejects a protected mutation when the principal changes during CSRF bootstrap', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
        let cookie = '';
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => cookie,
            set: (value: string) => { cookie = value.split(';', 1)[0] ?? ''; },
        });
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        useAuthStore.setState({ token: 'token-a', isAuthenticated: true, sessionEpoch: 10 });
        useFacilityStore.setState({ currentFacilityId: 'facility-a' });

        let releaseCsrf: (() => void) | undefined;
        let markStarted: (() => void) | undefined;
        const started = new Promise<void>((resolve) => { markStarted = resolve; });
        const csrfAdapter = vi.fn<AxiosAdapter>(async (config) => {
            markStarted?.();
            await new Promise<void>((resolve) => { releaseCsrf = resolve; });
            document.cookie = 'csrf-token=issued-token; Path=/';
            return { data: { success: true }, status: 200, statusText: 'OK', headers: {}, config };
        });
        const protectedAdapter = vi.fn<AxiosAdapter>(async (config) => ({
            data: { success: true }, status: 200, statusText: 'OK', headers: {}, config,
        }));
        api.defaults.adapter = protectedAdapter;
        const restoreCsrfAdapter = client._setCsrfBootstrapAdapterForTesting(csrfAdapter);

        try {
            const pending = api.post('/tenant-access', { action: 'SUSPEND' });
            await started;
            useAuthStore.setState({ token: 'token-b', isAuthenticated: true, sessionEpoch: 11 });
            useFacilityStore.setState({ currentFacilityId: 'facility-b' });
            releaseCsrf?.();
            await expect(pending).rejects.toMatchObject({ name: 'SessionSupersededError' });
            expect(protectedAdapter).not.toHaveBeenCalled();
        } finally {
            restoreCsrfAdapter();
            api.defaults.adapter = originalAdapter;
            useAuthStore.setState({ token: null, user: null, isAuthenticated: false, sessionEpoch: 0 });
            useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            if (onlineDescriptor) Object.defineProperty(navigator, 'onLine', onlineDescriptor);
            client._resetCsrfBootstrapForTesting();
        }
    });

    it('rejects a protected mutation when the principal identity changes without an epoch update', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
        let cookie = '';
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => cookie,
            set: (value: string) => { cookie = value.split(';', 1)[0] ?? ''; },
        });
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const principalA = {
            id: 'user-a',
            email: 'user-a@neryth.test',
            name: 'User A',
            role: 'ADMIN' as const,
            companyId: 'company-a',
            companyName: 'Company A',
        };
        const principalB = {
            ...principalA,
            id: 'user-b',
            email: 'user-b@neryth.test',
            name: 'User B',
            companyId: 'company-b',
            companyName: 'Company B',
        };
        useAuthStore.setState({
            token: 'shared-test-token',
            user: principalA,
            isAuthenticated: true,
            sessionEpoch: 20,
        });
        useFacilityStore.setState({ currentFacilityId: 'facility-a' });

        let releaseCsrf: (() => void) | undefined;
        let markStarted: (() => void) | undefined;
        const started = new Promise<void>((resolve) => { markStarted = resolve; });
        const csrfAdapter = vi.fn<AxiosAdapter>(async (config) => {
            markStarted?.();
            await new Promise<void>((resolve) => { releaseCsrf = resolve; });
            document.cookie = 'csrf-token=issued-token; Path=/';
            return { data: { success: true }, status: 200, statusText: 'OK', headers: {}, config };
        });
        const protectedAdapter = vi.fn<AxiosAdapter>(async (config) => ({
            data: { success: true }, status: 200, statusText: 'OK', headers: {}, config,
        }));
        api.defaults.adapter = protectedAdapter;
        const restoreCsrfAdapter = client._setCsrfBootstrapAdapterForTesting(csrfAdapter);

        try {
            const pending = api.post('/tenant-access', { action: 'SUSPEND' });
            await started;
            useAuthStore.setState({ user: principalB });
            releaseCsrf?.();
            await expect(pending).rejects.toMatchObject({ name: 'SessionSupersededError' });
            expect(protectedAdapter).not.toHaveBeenCalled();
        } finally {
            restoreCsrfAdapter();
            api.defaults.adapter = originalAdapter;
            useAuthStore.setState({ token: null, user: null, isAuthenticated: false, sessionEpoch: 0 });
            useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            if (onlineDescriptor) Object.defineProperty(navigator, 'onLine', onlineDescriptor);
            client._resetCsrfBootstrapForTesting();
        }
    });

    it('uses a refreshed token when the same principal survives CSRF bootstrap', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        const onlineDescriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
        let cookie = '';
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => cookie,
            set: (value: string) => { cookie = value.split(';', 1)[0] ?? ''; },
        });
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
        const principal = {
            id: 'user-a',
            email: 'user-a@neryth.test',
            name: 'User A',
            role: 'ADMIN' as const,
            companyId: 'company-a',
            companyName: 'Company A',
        };
        useAuthStore.setState({
            token: 'access-before-refresh',
            user: principal,
            isAuthenticated: true,
            sessionEpoch: 30,
        });
        useFacilityStore.setState({ currentFacilityId: 'facility-a' });

        let releaseCsrf: (() => void) | undefined;
        let markStarted: (() => void) | undefined;
        const started = new Promise<void>((resolve) => { markStarted = resolve; });
        const csrfAdapter = vi.fn<AxiosAdapter>(async (config) => {
            markStarted?.();
            await new Promise<void>((resolve) => { releaseCsrf = resolve; });
            document.cookie = 'csrf-token=issued-token; Path=/';
            return { data: { success: true }, status: 200, statusText: 'OK', headers: {}, config };
        });
        const protectedAdapter = vi.fn<AxiosAdapter>(async (config) => ({
            data: { success: true }, status: 200, statusText: 'OK', headers: {}, config,
        }));
        api.defaults.adapter = protectedAdapter;
        const restoreCsrfAdapter = client._setCsrfBootstrapAdapterForTesting(csrfAdapter);

        try {
            const pending = api.post('/tenant-access', { action: 'SUSPEND' });
            await started;
            useAuthStore.setState({ token: 'access-after-refresh' });
            releaseCsrf?.();
            await expect(pending).resolves.toMatchObject({ data: { success: true } });
            expect(protectedAdapter).toHaveBeenCalledWith(expect.objectContaining({
                headers: expect.objectContaining({
                    Authorization: 'Bearer access-after-refresh',
                    'X-CSRF-Token': 'issued-token',
                }),
            }));
        } finally {
            restoreCsrfAdapter();
            api.defaults.adapter = originalAdapter;
            useAuthStore.setState({ token: null, user: null, isAuthenticated: false, sessionEpoch: 0 });
            useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            if (onlineDescriptor) Object.defineProperty(navigator, 'onLine', onlineDescriptor);
            client._resetCsrfBootstrapForTesting();
        }
    });

    it('does not bootstrap CSRF for the exact public login mutation', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const originalCookie = Object.getOwnPropertyDescriptor(document, 'cookie');
        Object.defineProperty(document, 'cookie', {
            configurable: true,
            get: () => '',
        });
        const adapter = vi.fn<AxiosAdapter>(async (config) => ({
            data: { success: false },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
        }));
        api.defaults.adapter = adapter;

        try {
            await api.post('/auth/login', { identifier: 'user@example.com', password: 'invalid' });
            expect(adapter).toHaveBeenCalledTimes(1);
            expect(adapter.mock.calls[0]?.[0].url).toBe('/auth/login');
        } finally {
            api.defaults.adapter = originalAdapter;
            if (originalCookie) Object.defineProperty(document, 'cookie', originalCookie);
            client._resetCsrfBootstrapForTesting();
        }
    });

    it('rejects a 2xx structured failure envelope with its stable error code', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        const response = {
            data: {
                success: false,
                error: { code: 'FACILITY_FORBIDDEN', message: 'Facility access denied' },
            },
            status: 200,
            statusText: 'OK',
            headers: {},
            config: { headers: {} },
        };
        api.defaults.adapter = vi.fn<AxiosAdapter>(async (config) => ({ ...response, config }));

        try {
            await expect(api.get('/facilities')).rejects.toMatchObject({
                message: 'Facility access denied',
                code: 'FACILITY_FORBIDDEN',
                response: expect.objectContaining({ data: response.data }),
            });
        } finally {
            api.defaults.adapter = originalAdapter;
        }
    });

    it('rejects a 2xx string failure envelope without inventing an error code', async () => {
        const client = await import('./client');
        const api = client.default;
        const originalAdapter = api.defaults.adapter;
        api.defaults.adapter = vi.fn<AxiosAdapter>(async (config) => ({
            data: { success: false, error: 'Request was rejected' },
            status: 200,
            statusText: 'OK',
            headers: {},
            config,
        }));

        try {
            await expect(api.get('/facilities')).rejects.toMatchObject({
                message: 'Request was rejected',
                code: undefined,
            });
        } finally {
            api.defaults.adapter = originalAdapter;
        }
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Error envelope normalisation (pure logic test)
// ─────────────────────────────────────────────────────────────────────────────

describe('error envelope normalisation logic', () => {
    it('structured error has code and message fields', () => {
        // Test the shape we expect from the backend error contract
        const structured = { code: 'VALIDATION_ERROR', message: 'Field is required' };
        expect(structured.code).toBe('VALIDATION_ERROR');
        expect(structured.message).toBe('Field is required');
    });

    it('fallback to code string when message is missing', () => {
        const structured: any = { code: 'UNKNOWN' };
        const message = structured.message || structured.code || 'An error occurred';
        expect(message).toBe('UNKNOWN');
    });

    it('fallback to generic message when both missing', () => {
        const structured: any = {};
        const message = structured.message || structured.code || 'An error occurred';
        expect(message).toBe('An error occurred');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Translated API errors (runs last: it initialises i18next for the module)
// ─────────────────────────────────────────────────────────────────────────────

describe('response interceptor error translation', () => {
    async function rejectWith(status: number, error: unknown) {
        const i18next = (await import('i18next')).default;
        const en = (await import('../i18n/locales/en.json')).default;
        const tr = (await import('../i18n/locales/tr.json')).default;
        if (!i18next.isInitialized) {
            await i18next.init({ lng: 'tr', fallbackLng: 'en', resources: { en: { translation: en }, tr: { translation: tr } } });
        }
        const client = await import('./client');
        type Handlers = { handlers: Array<{ rejected: (e: unknown) => Promise<never> } | null> };
        const rejected = (client.default.interceptors.response as unknown as Handlers).handlers.find(Boolean)!.rejected;
        const axiosError = { config: { url: '/work-orders/wo-1' }, response: { status, data: { success: false, error } } };
        await rejected(axiosError).catch(() => undefined);
        return { data: axiosError.response.data as Record<string, unknown>, en, tr, i18next };
    }

    it('turns a coded refusal into the reader-language text and keeps the code', async () => {
        const { data, tr, i18next } = await rejectWith(400, { code: 'WORK_ORDER_CLOSED', message: 'Cannot edit completed or cancelled work order' });
        await i18next.changeLanguage('tr');

        expect(data.error).toBe((tr.errors as Record<string, string>).WORK_ORDER_CLOSED);
        expect(data.errorCode).toBe('WORK_ORDER_CLOSED');
    });

    it('falls back to the status text for an untranslated code, and to the English message in English', async () => {
        const notFound = await rejectWith(404, { code: 'SOME_FUTURE_NOT_FOUND', message: 'Thing not found' });
        const { i18next, tr } = notFound;
        await i18next.changeLanguage('tr');
        expect((await rejectWith(404, { code: 'SOME_FUTURE_NOT_FOUND', message: 'Thing not found' })).data.error)
            .toBe(tr.errors.NOT_FOUND);
        const failed = await rejectWith(500, { code: 'SOME_FUTURE_FAILED', message: 'Failed to load thing' });
        expect(failed.data.error).toBe(tr.errors.INTERNAL_ERROR);
        const other = await rejectWith(422, { code: 'SOME_FUTURE_RULE', message: 'A rule' });
        expect(other.data.error).toBe(tr.errors.generic);

        await i18next.changeLanguage('en');
        const english = await rejectWith(404, { code: 'SOME_FUTURE_NOT_FOUND', message: 'Thing not found' });
        expect(english.data.error).toBe('Thing not found');
    });
});

