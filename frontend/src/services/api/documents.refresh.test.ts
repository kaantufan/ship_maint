import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import api from '../client';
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

    afterEach(() => {
        api.defaults.adapter = originalAdapter;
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
                return response(config, 200, { success: true, data: { id: 'user-1' } });
            }

            throw new Error(`Unexpected request: ${config.url}`);
        };
        api.defaults.adapter = adapter;
        useAuthStore.getState().setTokens('expired-access-token', 'refresh-token');

        const popup = {
            opener: window,
            location: { replace: vi.fn() },
            close: vi.fn(),
        };
        vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

        await documentsAPI.openDownload('doc-1');

        expect(requests).toEqual(['/auth/me', '/auth/refresh', '/auth/me']);
        expect(useAuthStore.getState().token).toBe('fresh-access-token');
        expect(popup.location.replace).toHaveBeenCalledWith('/api/documents/doc-1/download');
        expect(popup.close).not.toHaveBeenCalled();
    });
});
