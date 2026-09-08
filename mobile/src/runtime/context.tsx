import Constants from 'expo-constants';
import NetInfo from '@react-native-community/netinfo';
import * as Linking from 'expo-linking';
import { AppState, Platform } from 'react-native';
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type PropsWithChildren } from 'react';
import { openOpaquePrincipalVault } from '@/db/vault';
import { isOperationalForeground } from './appState';
import { createProductionMobileRuntime, type ProductionMobileRuntime } from './composition';
import { createRuntimeConnectivityArbiter } from './connectivity';
import {
  createDevelopmentE2eFetch,
  recordDevelopmentE2eEvidenceDiagnostic,
  recordDevelopmentE2eSyncProgress,
  createDevelopmentE2eCameraFixture,
  createDevelopmentE2ePdfDocumentFixture,
  createDevelopmentE2eSecretStore,
  isDevelopmentE2eTransportFaultActive,
  isDisposableMobileE2eEnabled,
  parseDevelopmentE2eTransportControl,
  probeDevelopmentE2eApi,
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
  const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  const runtime = useMemo(() => {
    if (injected) return injected;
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
      ...(isDisposableMobileE2eEnabled() ? {
        captureCameraFixture: createDevelopmentE2eCameraFixture,
        evidenceDiagnostic: recordDevelopmentE2eEvidenceDiagnostic,
        syncProgressDiagnostic: recordDevelopmentE2eSyncProgress,
        pickOwnedPdfDocument: createDevelopmentE2ePdfDocumentFixture,
      } : {}),
    });
  }, [apiOrigin, injected]);

  useEffect(() => {
    let observedEvent = false;
    const subscription = AppState.addEventListener('change', (state) => {
      observedEvent = true;
      runtime.setForeground(isOperationalForeground(state));
    });
    if (!observedEvent) runtime.setForeground(isOperationalForeground(AppState.currentState));
    return () => subscription.remove();
  }, [runtime]);
  useEffect(() => {
    // A persistent disposable transport fault is a startup security input,
    // not merely a later connectivity notification. Seed the runtime's
    // synchronous offline fence before start() can inspect a refresh marker
    // or dispatch an authoritative request. The guard is inert outside the
    // explicitly enabled Android development E2E boundary.
    if (isDisposableMobileE2eEnabled() && isDevelopmentE2eTransportFaultActive()) {
      runtime.setOnline(false);
    }
    void runtime.start();
  }, [runtime]);
  useEffect(() => {
    const disposableE2e = isDisposableMobileE2eEnabled();
    const arbiter = createRuntimeConnectivityArbiter(
      (online) => runtime.setOnline(online),
      () => disposableE2e && isDevelopmentE2eTransportFaultActive(),
    );
    let networkSubscription: (() => void) | undefined;
    let linkSubscription: ReturnType<typeof Linking.addEventListener> | undefined;

    if (disposableE2e) {
      const e2eControlFetch = apiOrigin ? createDevelopmentE2eFetch({ apiOrigin }) : null;
      const probeLocalGateway = () => e2eControlFetch && apiOrigin
        ? probeDevelopmentE2eApi(e2eControlFetch, apiOrigin)
        : Promise.resolve({ isConnected: false, isInternetReachable: false });
      if (isDevelopmentE2eTransportFaultActive()) {
        arbiter.forceTransportFault();
      } else {
        void arbiter.releaseTransportFault(probeLocalGateway);
      }
      const apply = (url: string) => {
        const offline = parseDevelopmentE2eTransportControl(url);
        if (offline === null) return;
        setDevelopmentE2eTransportFault(offline);
        if (offline) {
          arbiter.forceTransportFault();
        } else {
          void arbiter.releaseTransportFault(probeLocalGateway);
        }
      };
      void Linking.getInitialURL().then((url) => { if (url) apply(url); });
      linkSubscription = Linking.addEventListener('url', ({ url }) => apply(url));
    } else {
      networkSubscription = NetInfo.addEventListener((state) => arbiter.publishNetwork(state));
    }

    return () => {
      arbiter.dispose();
      networkSubscription?.();
      linkSubscription?.remove();
    };
  }, [apiOrigin, runtime]);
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
