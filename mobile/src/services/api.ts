import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import * as SecureStore from 'expo-secure-store';
import { refreshToken } from './auth';
import { useAuthStore } from '@store/authStore';

const API_URL = process.env.EXPO_PUBLIC_API_URL || 'https://api.neryth.app/api/v1';
const TIMEOUT = 30000;

interface ApiError {
  error: {
    code: string;
    message: string;
  };
}

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (value: string) => void;
  reject: (reason?: unknown) => void;
}> = [];

const processQueue = (error: Error | null, token: string | null = null) => {
  failedQueue.forEach((promise) => {
    if (error) {
      promise.reject(error);
    } else if (token) {
      promise.resolve(token);
    }
  });
  failedQueue = [];
};

export const api: AxiosInstance = axios.create({
  baseURL: API_URL,
  timeout: TIMEOUT,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

// Request interceptor - add token
api.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    const token = await SecureStore.getItemAsync('access_token');
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response interceptor - handle token refresh
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError<ApiError>) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    if (!originalRequest) {
      return Promise.reject(error);
    }

    // Handle 401 - token expired
    if (error.response?.status === 401 && !originalRequest._retry) {
      if (isRefreshing) {
        // Queue the request while refreshing
        return new Promise((resolve, reject) => {
          failedQueue.push({
            resolve: (token: string) => {
              if (originalRequest.headers) {
                originalRequest.headers.Authorization = `Bearer ${token}`;
              }
              resolve(api(originalRequest));
            },
            reject: (err) => {
              reject(err);
            },
          });
        });
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const newToken = await refreshToken();
        if (newToken) {
          processQueue(null, newToken);
          if (originalRequest.headers) {
            originalRequest.headers.Authorization = `Bearer ${newToken}`;
          }
          return api(originalRequest);
        } else {
          processQueue(new Error('Token refresh failed'), null);
          // Logout user
          useAuthStore.getState().logout();
          return Promise.reject(error);
        }
      } catch (refreshError) {
        processQueue(refreshError as Error, null);
        useAuthStore.getState().logout();
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // Handle network errors
    if (!error.response) {
      console.error('Network error:', error.message);
      throw new Error('NETWORK_ERROR: İnternet bağlantınızı kontrol edin.');
    }

    // Handle specific error codes
    const errorCode = error.response?.data?.error?.code;
    const errorMessage = error.response?.data?.error?.message || 'Bir hata oluştu.';

    switch (errorCode) {
      case 'UNAUTHORIZED':
        throw new Error('SESSION_EXPIRED: Oturumunuz sona erdi. Lütfen tekrar giriş yapın.');
      case 'FORBIDDEN':
        throw new Error('ACCESS_DENIED: Bu işlem için yetkiniz bulunmamaktadır.');
      case 'NOT_FOUND':
        throw new Error('NOT_FOUND: İstenen kaynak bulunamadı.');
      case 'VALIDATION_ERROR':
        throw new Error(`VALIDATION_ERROR: ${errorMessage}`);
      case 'RATE_LIMIT':
        throw new Error('RATE_LIMIT: Çok fazla istek gönderildi. Lütfen bekleyin.');
      default:
        throw new Error(`API_ERROR: ${errorMessage}`);
    }
  }
);

// API helper methods
export const get = <T>(url: string, params?: Record<string, unknown>) =>
  api.get<T>(url, { params }).then((res) => res.data);

export const post = <T>(url: string, data?: unknown) =>
  api.post<T>(url, data).then((res) => res.data);

export const put = <T>(url: string, data?: unknown) =>
  api.put<T>(url, data).then((res) => res.data);

export const patch = <T>(url: string, data?: unknown) =>
  api.patch<T>(url, data).then((res) => res.data);

export const del = <T>(url: string) => api.delete<T>(url).then((res) => res.data);

export default api;
