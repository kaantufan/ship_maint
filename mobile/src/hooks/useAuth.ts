import { useEffect, useState } from 'react';
import { useAuthStore } from '@store/authStore';
import {
  isBiometricAvailable,
  authenticateWithBiometric,
  isBiometricEnabled,
} from '@services/auth';

interface UseAuthReturn {
  user: ReturnType<typeof useAuthStore>['user'];
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string, companyDomain?: string) => Promise<void>;
  logout: () => Promise<void>;
  biometricAvailable: boolean;
  biometricEnabled: boolean;
  authenticateWithBiometric: () => Promise<boolean>;
  clearError: () => void;
}

export const useAuth = (): UseAuthReturn => {
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabledState, setBiometricEnabledState] = useState(false);

  const store = useAuthStore();

  useEffect(() => {
    checkBiometricStatus();
  }, []);

  const checkBiometricStatus = async () => {
    const available = await isBiometricAvailable();
    setBiometricAvailable(available);

    const enabled = await isBiometricEnabled();
    setBiometricEnabledState(enabled);
  };

  const handleBiometricAuth = async (): Promise<boolean> => {
    return authenticateWithBiometric('Giriş yapmak için biyometrik kimlik doğrulama');
  };

  return {
    user: store.user,
    isAuthenticated: store.isAuthenticated,
    isLoading: store.isLoading,
    error: store.error,
    login: store.login,
    logout: store.logout,
    biometricAvailable,
    biometricEnabled: biometricEnabledState,
    authenticateWithBiometric: handleBiometricAuth,
    clearError: store.clearError,
  };
};
