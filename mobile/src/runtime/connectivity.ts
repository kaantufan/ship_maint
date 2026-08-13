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
