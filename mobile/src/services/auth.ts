import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';
import { api } from './api';

const TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';
const USER_KEY = 'user_data';
const BIOMETRIC_ENABLED_KEY = 'biometric_enabled';

export interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  companyId: string;
  facilityIds: string[];
  permissions: string[];
}

export interface LoginCredentials {
  email: string;
  password: string;
  companyDomain?: string;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user: User;
}

export const login = async (credentials: LoginCredentials): Promise<LoginResponse> => {
  const response = await api.post<LoginResponse>('/auth/login', credentials);
  const { accessToken, refreshToken, user } = response.data;

  await SecureStore.setItemAsync(TOKEN_KEY, accessToken);
  await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken);
  await SecureStore.setItemAsync(USER_KEY, JSON.stringify(user));

  return response.data;
};

export const refreshToken = async (): Promise<string | null> => {
  try {
    const refreshTokenValue = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
    if (!refreshTokenValue) return null;

    const response = await api.post<{ accessToken: string; refreshToken: string }>(
      '/auth/refresh',
      { refreshToken: refreshTokenValue }
    );

    const { accessToken, refreshToken: newRefreshToken } = response.data;
    await SecureStore.setItemAsync(TOKEN_KEY, accessToken);
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, newRefreshToken);

    return accessToken;
  } catch (error) {
    console.error('Token refresh failed:', error);
    return null;
  }
};

export const logout = async (): Promise<void> => {
  try {
    const refreshTokenValue = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY);
    if (refreshTokenValue) {
      await api.post('/auth/logout', { refreshToken: refreshTokenValue });
    }
  } catch (error) {
    console.error('Logout API call failed:', error);
  } finally {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY);
    await SecureStore.deleteItemAsync(USER_KEY);
  }
};

export const getToken = async (): Promise<string | null> => {
  return SecureStore.getItemAsync(TOKEN_KEY);
};

export const getUser = async (): Promise<User | null> => {
  const userData = await SecureStore.getItemAsync(USER_KEY);
  if (!userData) return null;
  try {
    return JSON.parse(userData) as User;
  } catch {
    return null;
  }
};

export const isAuthenticated = async (): Promise<boolean> => {
  const token = await getToken();
  return !!token;
};

// Biometric Authentication
export const isBiometricAvailable = async (): Promise<boolean> => {
  if (Platform.OS === 'web') return false;

  const compatible = await LocalAuthentication.hasHardwareAsync();
  if (!compatible) return false;

  const enrolled = await LocalAuthentication.isEnrolledAsync();
  return enrolled;
};

export const authenticateWithBiometric = async (promptMessage?: string): Promise<boolean> => {
  if (Platform.OS === 'web') return false;

  const available = await isBiometricAvailable();
  if (!available) return false;

  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: promptMessage || 'Kimlik Doğrulama',
    fallbackLabel: 'Şifre kullan',
    cancelLabel: 'İptal',
    disableDeviceFallback: false,
  });

  return result.success;
};

export const setBiometricEnabled = async (enabled: boolean): Promise<void> => {
  await SecureStore.setItemAsync(BIOMETRIC_ENABLED_KEY, enabled ? 'true' : 'false');
};

export const isBiometricEnabled = async (): Promise<boolean> => {
  const value = await SecureStore.getItemAsync(BIOMETRIC_ENABLED_KEY);
  return value === 'true';
};

export const changePassword = async (data: {
  currentPassword: string;
  newPassword: string;
}): Promise<void> => {
  await api.post('/auth/change-password', data);
};

export const forgotPassword = async (email: string): Promise<void> => {
  await api.post('/auth/forgot-password', { email });
};

export const resetPassword = async (token: string, newPassword: string): Promise<void> => {
  await api.post('/auth/reset-password', { token, newPassword });
};
