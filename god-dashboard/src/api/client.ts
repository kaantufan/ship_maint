import axios from 'axios';
import { useAuthStore } from '@/stores/authStore';

const api = axios.create({
  baseURL: '/api',
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true, // Send cookies (needed for CSRF)
});

function getCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  // CSRF: read token from cookie and send as header for state-changing methods
  const method = (config.method || '').toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrfToken = getCookie('csrf-token');
    if (csrfToken) {
      config.headers['X-CSRF-Token'] = csrfToken;
    }
  }

  return config;
});

api.interceptors.response.use(
  (response) => {
    // Guard: reject 2xx responses that carry { success: false, error: {...} }
    if (response.data?.success === false && response.data?.error) {
      const errObj = response.data.error;
      const message = typeof errObj === 'string' ? errObj : errObj?.message || 'Request failed';
      const err: any = new Error(message);
      err.response = response;
      err.code = typeof errObj === 'object' ? errObj.code : undefined;
      return Promise.reject(err);
    }
    return response;
  },
  async (error) => {
    const config = error.config;
    const url = config?.url || '';
    const isAuthRoute = url.includes('/auth/admin/login') || url.includes('/auth/admin/session/refresh');
    // Admin access tokens live 5 minutes; renew once from the httpOnly session cookie before giving up.
    if (error.response?.status === 401 && config && !config._retried && !isAuthRoute) {
      config._retried = true;
      const token = await refreshAccessToken();
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
        return api(config);
      }
    }
    // Don't redirect on login endpoint 401 — let the login form show the error
    if (error.response?.status === 401 && !isAuthRoute) {
      useAuthStore.getState().logout();
      window.location.href = '/login';
    }
    // Surface the server's explanation (e.g. step-up or last-admin refusals) instead of axios' status text.
    const serverError = error.response?.data?.error;
    const serverMessage = typeof serverError === 'string' ? serverError : serverError?.message;
    if (typeof serverMessage === 'string') error.message = serverMessage;
    return Promise.reject(error);
  }
);

let refreshing: Promise<string | null> | null = null;

// Shared so concurrent 401s rotate the refresh token only once.
function refreshAccessToken(): Promise<string | null> {
  refreshing ??= api.post('/auth/admin/session/refresh')
    .then(({ data }) => {
      useAuthStore.getState().login(data.data.accessToken, data.data.user);
      return data.data.accessToken as string;
    })
    .catch(() => null)
    .finally(() => { refreshing = null; });
  return refreshing;
}

export default api;
