import Constants from 'expo-constants';
import NetInfo from '@react-native-community/netinfo';
import * as Linking from 'expo-linking';
import { AppState, Platform } from 'react-native';
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type PropsWithChildren } from 'react';
import { openOpaquePrincipalVault } from '@/db/vault';
import { createProductionMobileRuntime, type ProductionMobileRuntime } from './composition';
import { createRuntimeConnectivityArbiter } from './connectivity';
import {
  createDevelopmentE2eFetch,
  createDevelopmentE2eCameraFixture,
  createDevelopmentE2eSecretStore,
  isDevelopmentE2eTransportFaultActive,
  isDisposableMobileE2eEnabled,
  parseDevelopmentE2eTransportControl,
  setDevelopmentE2eTransportFault,
} from '@/e2e/developmentE2e';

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
  const runtime = useMemo(() => {
    if (injected) return injected;
    const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
    const e2eSecretStore = createDevelopmentE2eSecretStore();
    const e2eFetch = apiOrigin && isDisposableMobileE2eEnabled()
      ? createDevelopmentE2eFetch({
        apiOrigin,
        ...(process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN
          ? { attachmentOrigin: process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN }
          : {}),
      })
      : undefined;
    return createProductionMobileRuntime({
      apiOrigin,
      openVault: (input) => openOpaquePrincipalVault({
        ...input,
        ...(e2eSecretStore ? { secretStore: e2eSecretStore } : {}),
      }),
      platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
      deviceName: Platform.OS === 'ios' ? 'Neryth iOS device' : 'Neryth Android device',
      osVersion: String(Platform.Version),
      ...(Constants.expoConfig?.version ? { appVersion: Constants.expoConfig.version } : {}),
      ...(e2eSecretStore ? {
        secretStore: e2eSecretStore,
        evidenceKeys: {
          get: (name) => e2eSecretStore.get(name, 'VAULT_KEY'),
          set: (name, value) => e2eSecretStore.set(name, value, 'VAULT_KEY'),
          remove: (name) => e2eSecretStore.remove(name),
        },
      } : {}),
      ...(e2eFetch ? { fetcher: e2eFetch } : {}),
      ...(isDisposableMobileE2eEnabled() ? { captureCameraFixture: createDevelopmentE2eCameraFixture } : {}),
    });
  }, [injected]);

  useEffect(() => { void runtime.start(); }, [runtime]);
  useEffect(() => {
    const disposableE2e = isDisposableMobileE2eEnabled();
    const arbiter = createRuntimeConnectivityArbiter(
      (online) => runtime.setOnline(online),
      () => disposableE2e && isDevelopmentE2eTransportFaultActive(),
    );
    const networkSubscription = NetInfo.addEventListener((state) => arbiter.publishNetwork(state));
    let linkSubscription: ReturnType<typeof Linking.addEventListener> | undefined;

    if (disposableE2e) {
      if (isDevelopmentE2eTransportFaultActive()) arbiter.forceTransportFault();
      const apply = (url: string) => {
        const offline = parseDevelopmentE2eTransportControl(url);
        if (offline === null) return;
        setDevelopmentE2eTransportFault(offline);
        if (offline) {
          arbiter.forceTransportFault();
        } else {
          void arbiter.releaseTransportFault(() => NetInfo.fetch());
        }
      };
      void Linking.getInitialURL().then((url) => { if (url) apply(url); });
      linkSubscription = Linking.addEventListener('url', ({ url }) => apply(url));
    }

    return () => {
      arbiter.dispose();
      networkSubscription();
      linkSubscription?.remove();
    };
  }, [runtime]);
  useEffect(() => {
    runtime.setForeground(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', (state) => {
      runtime.setForeground(state === 'active');
    });
    return () => subscription.remove();
  }, [runtime]);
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
