import { createContext, useContext } from 'react';

export type MobileNetworkState = {
  isConnected: boolean | null;
  isInternetReachable: boolean | null;
};

export function resolveRuntimeConnectivity(
  network: MobileNetworkState,
  persistentTransportFault: boolean,
): boolean {
  if (persistentTransportFault) return false;
  return network.isConnected === true && network.isInternetReachable !== false;
}

export function createRuntimeConnectivityArbiter(
  setOnline: (online: boolean) => void,
  isPersistentTransportFaultActive: () => boolean,
): {
  publishNetwork: (network: MobileNetworkState) => void;
  forceTransportFault: () => void;
  releaseTransportFault: (readNetwork: () => Promise<MobileNetworkState>) => Promise<void>;
  dispose: () => void;
} {
  let generation = 0;
  let disposed = false;
  return {
    publishNetwork(network) {
      if (disposed) return;
      setOnline(resolveRuntimeConnectivity(network, isPersistentTransportFaultActive()));
    },
    forceTransportFault() {
      generation += 1;
      if (!disposed) setOnline(false);
    },
    async releaseTransportFault(readNetwork) {
      const expectedGeneration = ++generation;
      const network = await readNetwork();
      if (disposed || generation !== expectedGeneration) return;
      setOnline(resolveRuntimeConnectivity(network, isPersistentTransportFaultActive()));
    },
    dispose() {
      disposed = true;
      generation += 1;
    },
  };
}

// Re-reads connectivity on demand (pull-to-refresh, banner button, unlock retry). A no-op outside the provider.
export const ConnectivityRecheckContext = createContext<() => Promise<void>>(() => Promise.resolve());
export const useConnectivityRecheck = () => useContext(ConnectivityRecheckContext);

export const OFFLINE_REPROBE_DELAYS_MS = [15_000, 60_000] as const;

// The runtime goes offline on any transport error but NetInfo only emits on a network *change*, so a DNS blip on
// a stable Wi-Fi leaves the app offline for good. While offline, probe again after 15 s, then every 60 s.
export function startOfflineReprobe(input: {
  subscribe(listener: () => void): () => void;
  isOnline(): boolean;
  probe(): Promise<unknown>;
  delaysMs?: readonly number[];
}): () => void {
  const delays = input.delaysMs ?? OFFLINE_REPROBE_DELAYS_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let stopped = false;
  const schedule = () => {
    if (stopped) return;
    if (input.isOnline()) {
      if (timer) clearTimeout(timer);
      timer = null;
      attempt = 0;
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      attempt += 1;
      void Promise.resolve(input.probe()).catch(() => undefined).finally(schedule);
    }, delays[Math.min(attempt, delays.length - 1)]);
  };
  const unsubscribe = input.subscribe(schedule);
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    unsubscribe();
  };
}
