import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import api from '@/api/client';
import { useAuthStore } from '@/stores/authStore';
import type { AdminUser } from '@/types/api';

const admin: AdminUser = {
  id: 'a1',
  email: 'root@example.test',
  name: 'Root',
  role: 'PLATFORM_ADMIN',
  isActive: true,
  lastLoginAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

type Reply = { status: number; data?: unknown };
type Handler = (config: InternalAxiosRequestConfig) => Reply;

/** Replaces the HTTP layer; any non-2xx reply is raised as an AxiosError like the real adapter does. */
function stubServer(handler: Handler) {
  const seen: InternalAxiosRequestConfig[] = [];
  api.defaults.adapter = async (config) => {
    seen.push(config);
    const { status, data } = handler(config);
    const response = { status, statusText: '', headers: {}, config, data };
    if (status >= 200 && status < 300) return response;
    throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, response);
  };
  return seen;
}

const originalAdapter = api.defaults.adapter;

beforeEach(() => {
  useAuthStore.getState().login('stale-token', admin);
  window.history.replaceState({}, '', '/dashboard');
});

afterEach(() => {
  api.defaults.adapter = originalAdapter;
  useAuthStore.getState().logout();
  document.cookie = 'csrf-token=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
});

describe('request interceptor', () => {
  it('sends the in-memory bearer token', async () => {
    const seen = stubServer(() => ({ status: 200, data: { ok: true } }));
    await api.get('/ping');
    expect(seen[0].headers.Authorization).toBe('Bearer stale-token');
  });

  it('adds the CSRF header from the cookie on state-changing requests only', async () => {
    document.cookie = 'csrf-token=abc%20123';
    const seen = stubServer(() => ({ status: 200, data: {} }));
    await api.post('/write', {});
    await api.get('/read');
    expect(seen[0].headers['X-CSRF-Token']).toBe('abc 123');
    expect(seen[1].headers['X-CSRF-Token']).toBeUndefined();
  });
});

describe('response interceptor', () => {
  it('turns a 2xx envelope with success:false into a rejection carrying the server message and code', async () => {
    stubServer(() => ({ status: 200, data: { success: false, error: { message: 'Nope', code: 'E_NOPE' } } }));
    await expect(api.get('/x')).rejects.toMatchObject({ message: 'Nope', code: 'E_NOPE' });
  });

  it('accepts a plain-string error in a 2xx envelope', async () => {
    stubServer(() => ({ status: 200, data: { success: false, error: 'plain failure' } }));
    await expect(api.get('/x')).rejects.toMatchObject({ message: 'plain failure' });
  });

  it('surfaces the server explanation instead of the axios status text', async () => {
    stubServer(() => ({ status: 403, data: { error: { message: 'Step-up required' } } }));
    await expect(api.get('/x')).rejects.toMatchObject({ message: 'Step-up required' });

    stubServer(() => ({ status: 409, data: { error: 'Last admin cannot be removed' } }));
    await expect(api.get('/x')).rejects.toMatchObject({ message: 'Last admin cannot be removed' });
  });

  it('keeps the axios message when the server sends no explanation', async () => {
    stubServer(() => ({ status: 500, data: {} }));
    await expect(api.get('/x')).rejects.toMatchObject({ message: 'Request failed with status code 500' });
  });

  it('refreshes the session once on 401 and replays the request with the new token', async () => {
    const newUser = { ...admin, name: 'Renewed' };
    const seen = stubServer((config) => {
      if (config.url === '/auth/admin/session/refresh') {
        return { status: 200, data: { data: { accessToken: 'fresh-token', user: newUser } } };
      }
      return config.headers.Authorization === 'Bearer fresh-token'
        ? { status: 200, data: { data: 'secret' } }
        : { status: 401, data: {} };
    });

    const response = await api.get('/protected');

    expect(response.data).toEqual({ data: 'secret' });
    expect(seen.map((c) => c.url)).toEqual(['/protected', '/auth/admin/session/refresh', '/protected']);
    expect(useAuthStore.getState().token).toBe('fresh-token');
    expect(useAuthStore.getState().adminUser?.name).toBe('Renewed');
    expect(window.location.pathname).toBe('/dashboard');
  });

  it('rotates the refresh token only once for concurrent 401s', async () => {
    const seen = stubServer((config) => {
      if (config.url === '/auth/admin/session/refresh') {
        return { status: 200, data: { data: { accessToken: 'fresh-token', user: admin } } };
      }
      return config.headers.Authorization === 'Bearer fresh-token' ? { status: 200, data: {} } : { status: 401 };
    });

    await Promise.all([api.get('/a'), api.get('/b')]);

    expect(seen.filter((c) => c.url === '/auth/admin/session/refresh')).toHaveLength(1);
  });

  it('logs out and redirects to /login when the refresh fails', async () => {
    const seen = stubServer(() => ({ status: 401, data: {} }));

    await expect(api.get('/protected')).rejects.toMatchObject({ response: { status: 401 } });

    expect(seen.map((c) => c.url)).toEqual(['/protected', '/auth/admin/session/refresh']);
    expect(useAuthStore.getState().token).toBeNull();
    expect(window.location.pathname).toBe('/login');
  });

  it('does not retry a replayed request a second time', async () => {
    const seen = stubServer((config) =>
      config.url === '/auth/admin/session/refresh'
        ? { status: 200, data: { data: { accessToken: 'fresh-token', user: admin } } }
        : { status: 401 },
    );

    await expect(api.get('/protected')).rejects.toMatchObject({ response: { status: 401 } });

    expect(seen.filter((c) => c.url === '/protected')).toHaveLength(2);
    expect(useAuthStore.getState().token).toBeNull();
  });

  it.each(['/auth/admin/login', '/auth/admin/session/refresh'])(
    'leaves a 401 from %s to the caller without logging out or redirecting',
    async (url) => {
      stubServer(() => ({ status: 401, data: { error: { message: 'Invalid credentials' } } }));

      await expect(api.post(url, {})).rejects.toMatchObject({ message: 'Invalid credentials' });

      expect(useAuthStore.getState().token).toBe('stale-token');
      expect(window.location.pathname).toBe('/dashboard');
    },
  );

  it('passes through errors that have no response', async () => {
    api.defaults.adapter = async (config) => {
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    };
    await expect(api.get('/x')).rejects.toMatchObject({ message: 'Network Error' });
    expect(useAuthStore.getState().token).toBe('stale-token');
  });
});
