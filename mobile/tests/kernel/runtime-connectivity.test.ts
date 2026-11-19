import { createRuntimeConnectivityArbiter, resolveRuntimeConnectivity, startOfflineReprobe } from '@/runtime/connectivity';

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

describe('offline re-probe schedule', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function harness(startOnline: boolean) {
    let online = startOnline;
    const listeners = new Set<() => void>();
    const probe = jest.fn(async () => undefined);
    const set = (next: boolean) => { online = next; listeners.forEach((listener) => listener()); };
    const stop = startOfflineReprobe({
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      isOnline: () => online,
      probe,
    });
    return { probe, set, stop, listeners };
  }

  it('does nothing while online', async () => {
    const { probe, stop } = harness(true);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(probe).not.toHaveBeenCalled();
    stop();
  });

  it('probes after 15 s, then every 60 s, until the runtime is online again', async () => {
    const { probe, set, stop } = harness(false);
    await jest.advanceTimersByTimeAsync(14_999);
    expect(probe).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(59_999);
    expect(probe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(3);
    set(true);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(probe).toHaveBeenCalledTimes(3);
    stop();
  });

  it('keeps the 60 s interval when online flaps back off within 60 s (partial outage), and stops on dispose', async () => {
    const { probe, set, stop, listeners } = harness(true);
    set(false);
    probe.mockRejectedValueOnce(new Error('boom'));
    await jest.advanceTimersByTimeAsync(15_000);
    expect(probe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(2);
    set(true);
    await jest.advanceTimersByTimeAsync(30_000);
    set(false);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(probe).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(45_000);
    expect(probe).toHaveBeenCalledTimes(3);
    stop();
    expect(listeners.size).toBe(0);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('restarts the 15 s cadence only after online has held for 60 s', async () => {
    const { probe, set, stop } = harness(false);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(probe).toHaveBeenCalledTimes(1);
    set(true);
    await jest.advanceTimersByTimeAsync(60_000);
    set(false);
    await jest.advanceTimersByTimeAsync(14_999);
    expect(probe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    stop();
  });
});
