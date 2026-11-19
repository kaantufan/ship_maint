import Constants from 'expo-constants';
import NetInfo from '@react-native-community/netinfo';
import * as Linking from 'expo-linking';
import { AppState, Platform } from 'react-native';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import { openOpaquePrincipalVault } from '@/db/vault';
import { isOperationalForeground } from './appState';
import { expoSecureSecretStore } from '@/security/secureStore';
import { StartupView } from '@/components/StartupView';
import { getRuntimeProviderOwner, type RuntimeProviderLease, type RuntimeProviderOwner } from './providerOwner';
import { createProductionMobileRuntime, type ProductionMobileRuntime } from './composition';
import { ConnectivityRecheckContext, createRuntimeConnectivityArbiter, startOfflineReprobe } from './connectivity';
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
  // Injected runtimes retain caller-owned lifetime and startup semantics.
  return injected
    ? <ConnectedRuntimeProvider runtime={injected}>{children}</ConnectedRuntimeProvider>
    : <ProcessRuntimeProvider>{children}</ProcessRuntimeProvider>;
}

function ProcessRuntimeProvider({ children }: PropsWithChildren) {
  const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  const e2eSecretStore = createDevelopmentE2eSecretStore();
  const configuration = JSON.stringify([
    apiOrigin, process.env.EXPO_PUBLIC_NERYTH_E2E_ATTACHMENT_ORIGIN,
    Platform.OS, String(Platform.Version), Constants.expoConfig?.version,
    isDisposableMobileE2eEnabled(), Boolean(e2eSecretStore),
  ]);
  const owner = useMemo(() => {
    return getRuntimeProviderOwner(e2eSecretStore ?? expoSecureSecretStore, configuration, () => {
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
        // The user-given device name when the platform shares one; the generic label otherwise (the server needs 1-160 characters).
        deviceName: Constants.deviceName?.trim().slice(0, 160) || (Platform.OS === 'ios' ? 'Neryth iOS device' : 'Neryth Android device'),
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
    });
  }, [apiOrigin, configuration, e2eSecretStore]);
  return <OwnedRuntimeProvider owner={owner}>{children}</OwnedRuntimeProvider>;
}

function OwnedRuntimeProvider({ owner, children }: PropsWithChildren<{ owner: RuntimeProviderOwner }>) {
  const [attempt, setAttempt] = useState(0);
  const [binding, setBinding] = useState<{ owner: RuntimeProviderOwner; lease: RuntimeProviderLease; retryStartup: boolean } | null>(null);
  const startupRetryRequest = useRef<RuntimeProviderOwner | null>(null);
  const [failed, setFailed] = useState(false);
  const failStartup = useCallback(() => {
    if (binding?.owner === owner && binding.lease.isCurrent()) {
      binding.lease.detach();
      setFailed(true);
      setBinding(null);
    }
  }, [binding, owner]);
  useEffect(() => {
    let cancelled = false;
    const retryStartup = startupRetryRequest.current === owner;
    startupRetryRequest.current = null;
    let lease: RuntimeProviderLease;
    try { lease = owner.attach(); } catch {
      void Promise.resolve().then(() => { if (!cancelled) setFailed(true); });
      return () => { cancelled = true; };
    }
    void lease.ready.then(() => {
      if (lease.isCurrent()) { setFailed(false); setBinding({ owner, lease, retryStartup }); }
    }, () => { if (lease.isCurrent()) setFailed(true); });
    return () => lease.detach();
  }, [owner, attempt]);
  if (binding?.owner === owner && binding.lease.isCurrent()) {
    return <ConnectedRuntimeProvider runtime={owner.runtime} owner={owner} lease={binding.lease}
      retryStartup={binding.retryStartup} onStartupFailure={failStartup}>{children}</ConnectedRuntimeProvider>;
  }
  return <StartupView failed={failed} onRetry={() => { startupRetryRequest.current = owner; setFailed(false); setAttempt((value) => value + 1); }} />;
}

function ConnectedRuntimeProvider({ runtime, owner, lease, retryStartup, onStartupFailure, children }: PropsWithChildren<{
  runtime: ProductionMobileRuntime;
  owner?: RuntimeProviderOwner;
  lease?: RuntimeProviderLease;
  retryStartup?: boolean;
  onStartupFailure?: () => void;
}>) {
  const apiOrigin = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  // Set by the connectivity effect below (inert under the disposable E2E transport control).
  const probeRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const recheck = useCallback(
    () => (runtime.getSnapshot().online ? Promise.resolve() : probeRef.current()),
    [runtime],
  );

  useEffect(() => {
    let observedEvent = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (lease && !lease.isCurrent()) return;
      observedEvent = true;
      runtime.setForeground(isOperationalForeground(state));
      if (state === 'active') void recheck();
    });
    if (!observedEvent) runtime.setForeground(isOperationalForeground(AppState.currentState));
    return () => subscription.remove();
  }, [runtime, lease, recheck]);
  useEffect(() => {
    // A persistent disposable transport fault is a startup security input,
    // not merely a later connectivity notification. Seed the runtime's
    // synchronous offline fence before start() can inspect a refresh marker
    // or dispatch an authoritative request. The guard is inert outside the
    // explicitly enabled Android development E2E boundary.
    if (isDisposableMobileE2eEnabled() && isDevelopmentE2eTransportFaultActive()) {
      runtime.setOnline(false);
    }
    void (owner ? retryStartup ? owner.retryStart() : owner.startOnce() : runtime.start()).catch(() => {
      if (!lease || lease.isCurrent()) onStartupFailure?.();
    });
  }, [runtime, owner, lease, retryStartup, onStartupFailure]);
  useEffect(() => {
    const disposableE2e = isDisposableMobileE2eEnabled();
    const arbiter = createRuntimeConnectivityArbiter(
      (online) => { if (!lease || lease.isCurrent()) runtime.setOnline(online); },
      () => disposableE2e && isDevelopmentE2eTransportFaultActive(),
    );
    let networkSubscription: (() => void) | undefined;
    let linkSubscription: ReturnType<typeof Linking.addEventListener> | undefined;
    let stopReprobe: (() => void) | undefined;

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
        if (lease && !lease.isCurrent()) return;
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
      // NetInfo's default reachability probe is a Google URL; probe our own API instead.
      if (apiOrigin) {
        NetInfo.configure({
          reachabilityUrl: new URL('/api/health', apiOrigin).toString(),
          reachabilityMethod: 'GET',
          reachabilityTest: async (response) => response.status >= 200 && response.status < 300,
        });
      }
      networkSubscription = NetInfo.addEventListener((state) => arbiter.publishNetwork(state));
      probeRef.current = () => Promise.resolve().then(() => NetInfo.refresh())
        .then((state) => arbiter.publishNetwork(state)).catch(() => undefined);
      stopReprobe = startOfflineReprobe({
        subscribe: runtime.subscribe,
        isOnline: () => runtime.getSnapshot().online,
        probe: () => probeRef.current(),
      });
    }

    return () => {
      stopReprobe?.();
      probeRef.current = () => Promise.resolve();
      arbiter.dispose();
      networkSubscription?.();
      linkSubscription?.remove();
    };
  }, [apiOrigin, runtime, lease]);
  return (
    <MobileRuntimeContext.Provider value={runtime}>
      <ConnectivityRecheckContext.Provider value={recheck}>{children}</ConnectivityRecheckContext.Provider>
    </MobileRuntimeContext.Provider>
  );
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
