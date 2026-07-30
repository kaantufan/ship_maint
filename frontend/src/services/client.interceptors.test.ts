import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refreshHarness = vi.hoisted(() => ({
    refreshAndHydrateSession: vi.fn(),
}));

vi.mock('./sessionRefresh', () => {
    class SessionSupersededError extends Error {
        constructor() {
            super('Session changed while refresh was in progress');
            this.name = 'SessionSupersededError';
        }
    }
    return {
        refreshAndHydrateSession: refreshHarness.refreshAndHydrateSession,
        SessionSupersededError,
    };
});

import api from './client';
import { SessionSupersededError } from './sessionRefresh';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';

type RequestHandler = {
    fulfilled: (config: any) => any;
    rejected: (error: unknown) => Promise<never>;
};

type ResponseHandler = {
    fulfilled: (response: any) => any;
    rejected: (error: any) => Promise<any>;
};

function requestHandler(): RequestHandler {
    return (api.interceptors.request as any).handlers.find(Boolean);
}

function responseHandler(): ResponseHandler {
    return (api.interceptors.response as any).handlers.find(Boolean);
}

function setOnline(value: boolean) {
    Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value,
    });
}

function setCookie(value: string) {
    Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: () => value,
    });
}

describe('shared axios request interceptor', () => {
    beforeEach(() => {
        refreshHarness.refreshAndHydrateSession.mockReset();
        useAuthStore.setState({ token: null });
        useFacilityStore.setState({ currentFacilityId: null, currentFacility: null });
        setOnline(true);
        setCookie('');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        setOnline(true);
    });

    it('attaches auth, facility, and CSRF context to online mutations', () => {
        useAuthStore.setState({ token: 'access-token' });
        useFacilityStore.setState({ currentFacilityId: 'facility-1' });
        setCookie('csrf-token=csrf%20token');
        const config = {
            method: 'post',
            url: '/work-orders',
            headers: {} as Record<string, string>,
        };

        expect(requestHandler().fulfilled(config)).toBe(config);
        expect(config.headers).toEqual({
            Authorization: 'Bearer access-token',
            'X-Facility-ID': 'facility-1',
            'X-CSRF-Token': 'csrf token',
        });
    });

    it('fails closed for offline mutations while allowing reads and auth boundaries', () => {
        setOnline(false);
        expect(() => requestHandler().fulfilled({
            method: 'DELETE',
            url: '/work-orders/1',
            headers: {},
        })).toThrow(expect.objectContaining({
            name: 'OfflineMutationError',
            code: 'ONLINE_REQUIRED',
        }));

        expect(() => requestHandler().fulfilled({
            method: 'GET',
            url: '/work-orders',
            headers: {},
        })).not.toThrow();
        expect(() => requestHandler().fulfilled({
            method: 'POST',
            url: '/auth/login',
            headers: {},
        })).not.toThrow();
        expect(() => requestHandler().fulfilled({
            method: 'POST',
            url: '/auth/refresh',
            headers: {},
        })).not.toThrow();
        expect(() => requestHandler().fulfilled({
            method: 'POST',
            url: '/auth/logout',
            headers: {},
        })).not.toThrow();
        expect(() => requestHandler().fulfilled({
            method: 'PATCH',
            url: '/explicit-boundary',
            headers: {},
            skipOnlineGuard: true,
        })).not.toThrow();
    });

    it('honors facility opt-out without leaking its internal control header', () => {
        useFacilityStore.setState({ currentFacilityId: 'facility-1' });
        const config = {
            method: 'GET',
            url: '/facilities',
            headers: {
                'X-Facility-ID-Skip': 'true',
            } as Record<string, string>,
        };

        requestHandler().fulfilled(config);

        expect(config.headers['X-Facility-ID']).toBeUndefined();
        expect(config.headers['X-Facility-ID-Skip']).toBeUndefined();
    });

    it('uses GET as the default method and propagates invalid request configs', async () => {
        const config = { url: '/dashboard', headers: {} };
        expect(requestHandler().fulfilled(config)).toBe(config);

        const error = new Error('bad config');
        await expect(requestHandler().rejected(error)).rejects.toBe(error);
    });
});

describe('shared axios response interceptor', () => {
    beforeEach(() => {
        refreshHarness.refreshAndHydrateSession.mockReset();
        useAuthStore.setState({ token: null });
        localStorage.clear();
        window.history.replaceState({}, '', '/');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.clear();
    });

    it('rejects semantic failures in successful HTTP responses', async () => {
        const structured = {
            data: {
                success: false,
                error: { code: 'VALIDATION_ERROR', message: 'Invalid input' },
            },
        };
        await expect(responseHandler().fulfilled(structured)).rejects.toMatchObject({
            message: 'Invalid input',
            code: 'VALIDATION_ERROR',
            response: structured,
        });

        const stringError = { data: { success: false, error: 'Denied' } };
        await expect(responseHandler().fulfilled(stringError)).rejects.toMatchObject({
            message: 'Denied',
            code: undefined,
        });

        const unknown = { data: { success: false, error: {} } };
        await expect(responseHandler().fulfilled(unknown)).rejects.toMatchObject({
            message: 'Request failed',
        });
    });

    it('passes normal success responses through unchanged', () => {
        const response = { data: { success: true, data: { id: 'work-1' } } };
        expect(responseHandler().fulfilled(response)).toBe(response);
    });

    it('normalizes structured backend errors before rejecting', async () => {
        const error = {
            config: { url: '/work-orders', _retry: true },
            response: {
                status: 422,
                data: { error: { code: 'INVALID_STATUS', message: 'Status cannot change' } },
            },
        };

        await expect(responseHandler().rejected(error)).rejects.toBe(error);
        expect(error.response.data).toEqual({
            error: 'Status cannot change',
            errorCode: 'INVALID_STATUS',
        });

        const codeOnly = {
            config: { url: '/work-orders', _retry: true },
            response: { status: 422, data: { error: { code: 'CODE_ONLY' } } },
        };
        await expect(responseHandler().rejected(codeOnly)).rejects.toBe(codeOnly);
        expect(codeOnly.response.data.error).toBe('CODE_ONLY');

        const generic = {
            config: { url: '/work-orders', _retry: true },
            response: { status: 422, data: { error: {} } },
        };
        await expect(responseHandler().rejected(generic)).rejects.toBe(generic);
        expect(generic.response.data.error).toBe('An error occurred');
    });

    it('preserves login and terminal logout 401 responses without refreshing', async () => {
        const loginError = {
            config: { url: '/auth/login' },
            response: { status: 401 },
        };
        await expect(responseHandler().rejected(loginError)).rejects.toBe(loginError);

        const logoutError = {
            config: { url: '/auth/logout', skipAuthRefresh: true },
            response: { status: 401 },
        };
        await expect(responseHandler().rejected(logoutError)).rejects.toBe(logoutError);
        expect(refreshHarness.refreshAndHydrateSession).not.toHaveBeenCalled();
    });

    it('retries a failed request with the refreshed access token', async () => {
        refreshHarness.refreshAndHydrateSession.mockResolvedValue('fresh-token');
        const adapter = vi.fn().mockResolvedValue({
            data: { ok: true },
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
        const config = {
            url: '/work-orders',
            method: 'get',
            headers: {} as Record<string, string>,
            adapter,
            _retry: false,
        };

        await expect(responseHandler().rejected({
            config,
            response: { status: 401 },
        })).resolves.toMatchObject({ data: { ok: true } });

        expect(refreshHarness.refreshAndHydrateSession).toHaveBeenCalledOnce();
        expect(config._retry).toBe(true);
        expect(config.headers.Authorization).toBe('Bearer fresh-token');
        expect(adapter).toHaveBeenCalledOnce();
    });

    it('queues concurrent 401s behind one refresh and retries both', async () => {
        let resolveRefresh: ((token: string) => void) | undefined;
        refreshHarness.refreshAndHydrateSession.mockReturnValue(new Promise((resolve) => {
            resolveRefresh = resolve;
        }));
        const firstAdapter = vi.fn().mockResolvedValue({
            data: { request: 1 },
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
        const secondAdapter = vi.fn().mockResolvedValue({
            data: { request: 2 },
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
        const firstConfig = { url: '/one', headers: {} as Record<string, string>, adapter: firstAdapter };
        const secondConfig = { url: '/two', headers: {} as Record<string, string>, adapter: secondAdapter };

        const first = responseHandler().rejected({ config: firstConfig, response: { status: 401 } });
        const second = responseHandler().rejected({ config: secondConfig, response: { status: 401 } });
        expect(refreshHarness.refreshAndHydrateSession).toHaveBeenCalledOnce();

        resolveRefresh?.('shared-token');
        await expect(first).resolves.toMatchObject({ data: { request: 1 } });
        await expect(second).resolves.toMatchObject({ data: { request: 2 } });
        expect(firstConfig.headers.Authorization).toBe('Bearer shared-token');
        expect(secondConfig.headers.Authorization).toBe('Bearer shared-token');
    });

    it('does not clear a newer principal when refresh reports session supersession', async () => {
        const logout = vi.spyOn(useAuthStore.getState(), 'logout');
        const superseded = new SessionSupersededError();
        refreshHarness.refreshAndHydrateSession.mockRejectedValue(superseded);

        await expect(responseHandler().rejected({
            config: { url: '/work-orders', headers: {} },
            response: { status: 401 },
        })).rejects.toBe(superseded);

        expect(logout).not.toHaveBeenCalled();
    });

    it('clears an unrecoverable session and queued requests when refresh fails', async () => {
        const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockImplementation(() => undefined);
        const storageRemove = vi.spyOn(Storage.prototype, 'removeItem');
        const refreshFailure = new Error('refresh denied');
        refreshHarness.refreshAndHydrateSession.mockRejectedValue(refreshFailure);

        await expect(responseHandler().rejected({
            config: { url: '/work-orders', headers: {} },
            response: { status: 401 },
        })).rejects.toBe(refreshFailure);

        expect(logout).toHaveBeenCalledOnce();
        expect(storageRemove).toHaveBeenCalledWith('auth-storage');
    });

    it('treats a refresh endpoint 401 as terminal without a recursive refresh', async () => {
        const logout = vi.spyOn(useAuthStore.getState(), 'logout').mockImplementation(() => undefined);
        localStorage.setItem('auth-storage', 'stale');
        const error = {
            config: { url: '/auth/refresh' },
            response: { status: 401 },
        };

        await expect(responseHandler().rejected(error)).rejects.toBe(error);

        expect(refreshHarness.refreshAndHydrateSession).not.toHaveBeenCalled();
        expect(logout).toHaveBeenCalledOnce();
        expect(localStorage.getItem('auth-storage')).toBeNull();
    });
});
