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
  (error) => {
    const url = error.config?.url || '';
    // Don't redirect on login endpoint 401 — let the login form show the error
    if (error.response?.status === 401 && !url.includes('/auth/admin/login')) {
      useAuthStore.getState().logout();
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export default api;
