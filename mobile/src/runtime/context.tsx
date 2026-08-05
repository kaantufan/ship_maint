import Constants from 'expo-constants';
import NetInfo from '@react-native-community/netinfo';
import { Platform } from 'react-native';
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type PropsWithChildren } from 'react';
import { openOpaquePrincipalVault } from '@/db/vault';
import { createProductionMobileRuntime, type ProductionMobileRuntime } from './composition';

const MobileRuntimeContext = createContext<ProductionMobileRuntime | null>(null);

export function isDevelopmentPreviewEnabled(
  development: boolean,
  value = process.env.EXPO_PUBLIC_NERYTH_DEVELOPMENT_PREVIEW,
): boolean {
  return development && value === '1';
}

export function MobileRuntimeProvider({ children, runtime: injected }: PropsWithChildren<{
  runtime?: ProductionMobileRuntime;
}>) {
  const runtime = useMemo(() => injected ?? createProductionMobileRuntime({
    apiOrigin: process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN,
    openVault: (input) => openOpaquePrincipalVault(input),
    platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
    deviceName: Platform.OS === 'ios' ? 'Neryth iOS device' : 'Neryth Android device',
    osVersion: String(Platform.Version),
    ...(Constants.expoConfig?.version ? { appVersion: Constants.expoConfig.version } : {}),
  }), [injected]);

  useEffect(() => { void runtime.start(); }, [runtime]);
  useEffect(() => NetInfo.addEventListener((state) => {
    runtime.setOnline(state.isConnected === true && state.isInternetReachable !== false);
  }), [runtime]);

  return <MobileRuntimeContext.Provider value={runtime}>{children}</MobileRuntimeContext.Provider>;
}

export function useMobileRuntime(): {
  runtime: ProductionMobileRuntime;
  snapshot: ReturnType<ProductionMobileRuntime['getSnapshot']>;
} {
  const runtime = useContext(MobileRuntimeContext);
  if (!runtime) throw new Error('MOBILE_RUNTIME_PROVIDER_MISSING');
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot);
  return { runtime, snapshot };
}
