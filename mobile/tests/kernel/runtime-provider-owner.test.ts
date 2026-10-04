import { getRuntimeProviderOwner } from '@/runtime/providerOwner';
import type { ProductionMobileRuntime } from '@/runtime/composition';

function runtime() {
  return {
    start: jest.fn(async (): Promise<void> => undefined),
    suspendProviderAttachment: jest.fn(async (): Promise<void> => undefined),
  };
}
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const cast = (value: ReturnType<typeof runtime>) => value as unknown as ProductionMobileRuntime;

test('same store and immutable configuration reuse one runtime and start only once', async () => {
  const store = {};
  const value = runtime();
  const create = jest.fn(() => cast(value));
  const owner = getRuntimeProviderOwner(store, 'config-a', create);
  const first = owner.attach();
  await first.ready;
  await owner.startOnce();
  first.detach();
  const same = getRuntimeProviderOwner(store, 'config-a', create);
  expect(same).toBe(owner);
  const second = same.attach();
  await second.ready;
  await same.startOnce();
  expect(create).toHaveBeenCalledTimes(1);
  expect(value.start).toHaveBeenCalledTimes(1);
  second.detach();
});

test('reattachment stays closed until exact prior native suspension settles', async () => {
  const value = runtime();
  const close = deferred();
  value.suspendProviderAttachment.mockReturnValueOnce(close.promise);
  const owner = getRuntimeProviderOwner({}, 'config', () => cast(value));
  const first = owner.attach();
  await first.ready;
  first.detach();
  expect(value.suspendProviderAttachment).toHaveBeenCalledTimes(1);
  const second = owner.attach();
  let opened = false;
  void second.ready.then(() => { opened = true; });
  await Promise.resolve();
  expect(opened).toBe(false);
  first.detach();
  expect(value.suspendProviderAttachment).toHaveBeenCalledTimes(1);
  close.resolve();
  await second.ready;
  expect(opened).toBe(true);
  second.detach();
});

test('failed closure remains closed and a later attachment retries the same closure', async () => {
  const value = runtime();
  value.suspendProviderAttachment.mockRejectedValueOnce(new Error('CLOSE_FAILED'));
  const owner = getRuntimeProviderOwner({}, 'config', () => cast(value));
  const first = owner.attach();
  await first.ready;
  first.detach();
  const failed = owner.attach();
  await expect(failed.ready).rejects.toThrow('CLOSE_FAILED');
  failed.detach();
  const retry = owner.attach();
  await retry.ready;
  expect(value.suspendProviderAttachment).toHaveBeenCalledTimes(2);
  retry.detach();
});

test('one active lease per physical store also blocks a different configuration owner', async () => {
  const store = {};
  const a = getRuntimeProviderOwner(store, 'api-a', () => cast(runtime()));
  const b = getRuntimeProviderOwner(store, 'api-b', () => cast(runtime()));
  expect(a.runtime).not.toBe(b.runtime);
  const lease = a.attach();
  await lease.ready;
  expect(() => a.attach()).toThrow('MOBILE_RUNTIME_PROVIDER_ALREADY_ATTACHED');
  expect(() => b.attach()).toThrow('MOBILE_RUNTIME_PROVIDER_ALREADY_ATTACHED');
  lease.detach();
  const next = b.attach();
  await next.ready;
  next.detach();
});

test('different physical stores never reuse a runtime or attachment lease', async () => {
  const a = getRuntimeProviderOwner({}, 'same-config', () => cast(runtime()));
  const b = getRuntimeProviderOwner({}, 'same-config', () => cast(runtime()));
  expect(a.runtime).not.toBe(b.runtime);
  const first = a.attach();
  const second = b.attach();
  await Promise.all([first.ready, second.ready]);
  first.detach();
  expect(second.isCurrent()).toBe(true);
  second.detach();
});

test('an abandoned pending attachment cannot detach its newer replacement', async () => {
  const value = runtime();
  const owner = getRuntimeProviderOwner({}, 'config', () => cast(value));
  const abandoned = owner.attach();
  abandoned.detach();
  const current = owner.attach();
  await expect(abandoned.ready).rejects.toThrow('MOBILE_RUNTIME_PROVIDER_ATTACHMENT_STALE');
  await current.ready;
  abandoned.detach();
  expect(current.isCurrent()).toBe(true);
  expect(value.suspendProviderAttachment).not.toHaveBeenCalled();
  current.detach();
});


test('a synchronously failed startup is retained rather than replayed under a new attachment', async () => {
  const value = runtime();
  value.start.mockImplementation(() => { throw new Error('START_FAILED'); });
  const owner = getRuntimeProviderOwner({}, 'config', () => cast(value));
  const first = owner.attach();
  await first.ready;
  await expect(owner.startOnce()).rejects.toThrow('START_FAILED');
  first.detach();
  const second = owner.attach();
  await second.ready;
  await expect(owner.startOnce()).rejects.toThrow('START_FAILED');
  expect(value.start).toHaveBeenCalledTimes(1);
  second.detach();
});


test('explicit startup retry never duplicates an active or successful flight', async () => {
  const value = runtime();
  const pending = deferred();
  value.start.mockReturnValueOnce(pending.promise);
  const owner = getRuntimeProviderOwner({}, 'config', () => cast(value));
  const started = owner.startOnce();
  expect(owner.retryStart()).toBe(started);
  pending.resolve();
  await started;
  expect(owner.retryStart()).toBe(started);
  expect(value.start).toHaveBeenCalledTimes(1);
});
