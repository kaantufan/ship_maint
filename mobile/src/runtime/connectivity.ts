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
