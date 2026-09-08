import { ProductionMobileRuntime } from '@/runtime/composition';
import { emitSyncProgress, sanitizeSyncProgressDiagnostic, type SyncProgressDiagnostic } from '@/sync/progressDiagnostics';

const sample: SyncProgressDiagnostic = {
  stage: 'POLL', status: 'START', state: 'ACCEPTED', foreground: true, online: true,
  fullAuthority: true, generationCurrent: true, engineCurrent: true, engineGuardChecked: true, onlineFlight: false,
  progressFlight: true, timerScheduled: false,
};

describe('bounded sync progress diagnostic projection', () => {
  it('copies only exact enums and booleans and freezes the accepted projection', () => {
    const result = sanitizeSyncProgressDiagnostic(sample);
    expect(result).toEqual(sample);
    expect(result).not.toBe(sample);
    expect(Object.isFrozen(result)).toBe(true);
  });
  it('rejects unknown fields, symbols, accessors, arbitrary state and boolean coercion', () => {
    const getter = jest.fn(() => 'POLL');
    for (const value of [
      { ...sample, token: 'private-token' }, { ...sample, [Symbol('secret')]: true },
      { ...sample, state: 'private-work-id' }, { ...sample, online: 1 },
      Object.defineProperty({ ...sample }, 'stage', { get: getter }),
      new Proxy({}, { ownKeys() { throw new Error('private'); } }),
    ]) expect(sanitizeSyncProgressDiagnostic(value)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
  });
  it('contains both synchronous and asynchronous optional sink failures', async () => {
    expect(() => emitSyncProgress(() => { throw new Error('private'); }, sample)).not.toThrow();
    emitSyncProgress(async () => { throw new Error('private'); }, sample);
    await Promise.resolve();
  });
});

it('records pending drain and receipt awaits without changing progress or exposing exceptions', async () => {
  const events: SyncProgressDiagnostic[] = [];
  let finishDrain!: () => void;
  let finishReceipt!: () => void;
  const drain = new Promise<void>((resolve) => { finishDrain = resolve; });
  const receipt = new Promise<void>((resolve) => { finishReceipt = resolve; });
  const runtime = Object.create(ProductionMobileRuntime.prototype);
  const vault = {};
  Object.assign(runtime, {
    dependencies: { syncProgressDiagnostic: (event: SyncProgressDiagnostic) => events.push(event) },
    vault, foreground: true, logoutFenced: false, onlineFlight: null, syncProgressFlight: null,
    syncProgressTimer: null, syncProgressGeneration: 0, syncProgressFailures: 0,
    snapshot: { online: true, phase: 'READY', writeAuthority: 'FULL', accountAccess: { mode: 'FULL' } },
    syncEngine: { drainReady: async () => { await drain; return []; }, nextProgressAt: async () => null },
    refreshDraftReceipt: async () => { await receipt; }, wallNow: Date.now,
  });
  const flight = runtime.progressSync(vault, 0);
  expect(events.map((x) => [x.stage, x.status])).toEqual([['DRAIN', 'START']]);
  finishDrain();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(events.at(-1)).toMatchObject({ stage: 'RECEIPT', status: 'START' });
  finishReceipt();
  await expect(flight).resolves.toBeNull();
  expect(events.at(-1)).toMatchObject({ stage: 'NEXT_DUE', status: 'IDLE' });
  runtime.dependencies.syncProgressDiagnostic = () => { throw new Error('private-token'); };
  await expect(runtime.progressSync(vault, 0)).resolves.toBeNull();
  runtime.foreground = false;
  runtime.scheduleSyncProgress();
  expect(runtime.syncProgressTimer).toBeNull();
});

it('wires API diagnostics only when enabled and projects current runtime state', () => {
  const events: SyncProgressDiagnostic[] = [];
  const api = {};
  const createApi = jest.fn(() => api);
  const session = {};
  const runtime = Object.create(ProductionMobileRuntime.prototype);
  Object.assign(runtime, {
    dependencies: { createApi }, foreground: true, onlineFlight: null,
    syncProgressFlight: null, syncProgressTimer: null, syncProgressGeneration: 0,
    snapshot: { online: true, writeAuthority: 'FULL', accountAccess: { mode: 'FULL' } },
  });
  expect(runtime.createSessionApi(session)).toBe(api);
  expect(createApi).toHaveBeenLastCalledWith(session);
  runtime.dependencies.syncProgressDiagnostic = (event: SyncProgressDiagnostic) => events.push(event);
  expect(runtime.createSessionApi(session)).toBe(api);
  const diagnostic = (createApi.mock.calls.at(-1) as unknown as [unknown, (point: unknown) => void])[1];
  diagnostic({ stage: 'POLL', status: 'FAIL', state: 'ACCEPTED' });
  expect(events).toEqual([{ ...sample, status: 'FAIL', engineCurrent: false,
    engineGuardChecked: false, progressFlight: false }]);
  runtime.foreground = false;
  diagnostic({ stage: 'POLL', status: 'START', state: 'ACCEPTED' });
  expect(events.at(-1)?.foreground).toBe(false);
});
