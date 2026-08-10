import { createRuntimeConnectivityArbiter, resolveRuntimeConnectivity } from '@/runtime/connectivity';

describe('runtime connectivity arbitration', () => {
  it('never lets a late NetInfo callback overwrite a persistent E2E transport fault', () => {
    const reported: boolean[] = [];
    let faultActive = true;
    const applyNetInfo = () => reported.push(resolveRuntimeConnectivity({
      isConnected: true,
      isInternetReachable: true,
    }, faultActive));

    applyNetInfo();
    applyNetInfo();
    expect(reported).toEqual([false, false]);

    faultActive = false;
    applyNetInfo();
    expect(reported).toEqual([false, false, true]);
  });

  it('stays offline for disconnected or explicitly unreachable network state', () => {
    expect(resolveRuntimeConnectivity({ isConnected: false, isInternetReachable: true }, false)).toBe(false);
    expect(resolveRuntimeConnectivity({ isConnected: true, isInternetReachable: false }, false)).toBe(false);
    expect(resolveRuntimeConnectivity({ isConnected: true, isInternetReachable: null }, false)).toBe(true);
  });

  it('does not manufacture online state before NetInfo reports and releases a fault through NetInfo', async () => {
    const reported: boolean[] = [];
    let faultActive = false;
    const arbiter = createRuntimeConnectivityArbiter(
      (online) => reported.push(online),
      () => faultActive,
    );

    expect(reported).toEqual([]);
    faultActive = true;
    arbiter.forceTransportFault();
    expect(reported).toEqual([false]);

    faultActive = false;
    await arbiter.releaseTransportFault(async () => ({
      isConnected: false,
      isInternetReachable: false,
    }));
    expect(reported).toEqual([false, false]);
  });

  it('ignores an online fetch that resolves after a newer offline control or disposal', async () => {
    const reported: boolean[] = [];
    let faultActive = false;
    let resolveNetwork: ((state: { isConnected: boolean; isInternetReachable: boolean }) => void) | undefined;
    const arbiter = createRuntimeConnectivityArbiter(
      (online) => reported.push(online),
      () => faultActive,
    );
    const release = arbiter.releaseTransportFault(() => new Promise((resolve) => { resolveNetwork = resolve; }));
    faultActive = true;
    arbiter.forceTransportFault();
    resolveNetwork?.({ isConnected: true, isInternetReachable: true });
    await release;
    expect(reported).toEqual([false]);

    faultActive = false;
    const disposedRelease = arbiter.releaseTransportFault(async () => ({
      isConnected: true,
      isInternetReachable: true,
    }));
    arbiter.dispose();
    await disposedRelease;
    expect(reported).toEqual([false]);
  });
});
