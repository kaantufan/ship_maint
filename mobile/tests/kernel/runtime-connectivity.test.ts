import { resolveRuntimeConnectivity } from '@/runtime/connectivity';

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
});
