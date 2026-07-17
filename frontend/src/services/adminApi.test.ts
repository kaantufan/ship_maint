import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it } from 'vitest';
import { adminApi, adminAuthAPI } from './adminApi';

function response(
    config: InternalAxiosRequestConfig,
    status: number,
    data: unknown,
): AxiosResponse {
    return {
        config,
        data,
        headers: {},
        status,
        statusText: String(status),
    };
}

describe('admin session refresh conflicts', () => {
    const originalAdapter = adminApi.defaults.adapter;

    afterEach(() => {
        adminApi.defaults.adapter = originalAdapter;
    });

    it('retries one server-authoritative cookie conflict without reading or sending an access token', async () => {
        const requests: InternalAxiosRequestConfig[] = [];
        const adapter: AxiosAdapter = async (config) => {
            requests.push(config);
            if (requests.length === 1) {
                const conflict = response(config, 409, {
                    success: false,
                    error: {
                        code: 'ADMIN_REFRESH_CONFLICT',
                        message: 'Another admin session refresh completed. Retry with the current cookie.',
                    },
                });
                throw new AxiosError(
                    'Request failed with status code 409',
                    AxiosError.ERR_BAD_REQUEST,
                    config,
                    undefined,
                    conflict,
                );
            }
            return response(config, 200, {
                success: true,
                data: {
                    user: {
                        id: 'admin-1',
                        email: 'admin@neryth.test',
                        name: 'Admin',
                        role: 'SUPER_ADMIN',
                    },
                },
            });
        };
        adminApi.defaults.adapter = adapter;

        const result = await adminAuthAPI.refreshSession();

        expect(result.user.id).toBe('admin-1');
        expect(requests).toHaveLength(2);
        expect(requests.every((request) => request.url === '/auth/admin/session/refresh')).toBe(true);
        expect(requests.every((request) => request.withCredentials === true)).toBe(true);
        expect(requests.every((request) => !request.headers.Authorization)).toBe(true);
    });
});
