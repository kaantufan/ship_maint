import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import api from '../client';
import { _setSessionRefreshAdapterForTesting } from '../sessionRefresh';
import { useAuthStore } from '../../store/authStore';
import { documentsAPI } from './documents';

function response(
    config: InternalAxiosRequestConfig,
    status: number,
    data: unknown
): AxiosResponse {
    return {
        config,
        data,
        headers: {},
        status,
        statusText: String(status),
    };
}

describe('expired-session download preflight', () => {
    const originalAdapter = api.defaults.adapter;
    let restoreSessionRefreshAdapter: () => void = () => undefined;

    afterEach(() => {
        api.defaults.adapter = originalAdapter;
        restoreSessionRefreshAdapter();
        restoreSessionRefreshAdapter = () => undefined;
        useAuthStore.getState().logout();
        vi.restoreAllMocks();
    });

    it('refreshes a 401 through the shared interceptor before navigating the popup', async () => {
        const requests: string[] = [];
        let meAttempts = 0;
        const adapter: AxiosAdapter = async (config) => {
            requests.push(config.url || '');

            if (config.url === '/auth/me' && meAttempts++ === 0) {
                const unauthorized = response(config, 401, {
                    success: false,
                    error: 'Token expired',
                });
                throw new AxiosError(
                    'Request failed with status code 401',
                    AxiosError.ERR_BAD_REQUEST,
                    config,
                    undefined,
                    unauthorized
                );
            }

            if (config.url === '/auth/refresh') {
                return response(config, 200, {
                    success: true,
                    data: {
                        accessToken: 'fresh-access-token',
                        refreshToken: 'fresh-refresh-token',
                    },
                });
            }

            if (config.url === '/auth/me') {
                return response(config, 200, {
                    success: true,
                    data: {
                        id: 'user-1',
                        email: 'user@neryth.test',
                        name: 'User',
                        role: 'ADMIN',
                        companyId: 'company-1',
                        company: { name: 'Neryth Test' },
                        authzEpoch: 'authz-1',
                        capabilities: {},
                        facilityAssignments: [],
                        partAssignments: [],
                    },
                });
            }

            throw new Error(`Unexpected request: ${config.url}`);
        };
        api.defaults.adapter = adapter;
        restoreSessionRefreshAdapter = _setSessionRefreshAdapterForTesting(adapter);
        useAuthStore.getState().login('expired-access-token', 'refresh-token', {
            id: 'user-1',
            email: 'user@neryth.test',
            name: 'User',
            role: 'ADMIN',
            companyId: 'company-1',
            companyName: 'Neryth Test',
            authzEpoch: 'authz-0',
            capabilities: {},
            facilityAssignments: [],
            partAssignments: [],
        });

        const popup = {
            opener: window,
            location: { replace: vi.fn() },
            close: vi.fn(),
        };
        vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

        await documentsAPI.openDownload('doc-1');

        expect(requests).toEqual(['/auth/me', '/auth/refresh', '/auth/me', '/auth/me']);
        expect(useAuthStore.getState().token).toBe('fresh-access-token');
        expect(popup.location.replace).toHaveBeenCalledWith('/api/documents/doc-1/download');
        expect(popup.close).not.toHaveBeenCalled();
    });
});
