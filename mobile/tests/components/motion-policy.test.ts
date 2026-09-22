import { createMotionPolicyController } from '@/design/motionPolicy';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

test('starts reduced while accessibility preferences are unknown and resolves live events', async () => {
  let reduceListener: ((value: boolean) => void) | undefined;
  let readerListener: ((value: boolean) => void) | undefined;
  const adapter = {
    isReduceMotionEnabled: jest.fn().mockResolvedValue(false),
    isScreenReaderEnabled: jest.fn().mockResolvedValue(false),
    addReduceMotionListener: jest.fn((listener: (value: boolean) => void) => {
      reduceListener = listener;
      return { remove: jest.fn() };
    }),
    addScreenReaderListener: jest.fn((listener: (value: boolean) => void) => {
      readerListener = listener;
      return { remove: jest.fn() };
    }),
  };
  const controller = createMotionPolicyController(adapter);
  expect(controller.getSnapshot().reduceMotion).toBe(true);
  controller.start();
  await flush();
  expect(controller.getSnapshot().reduceMotion).toBe(false);
  reduceListener?.(true);
  expect(controller.getSnapshot().reduceMotion).toBe(true);
  readerListener?.(true);
  expect(controller.getSnapshot().reduceMotion).toBe(true);
  readerListener?.(false);
  reduceListener?.(false);
  expect(controller.getSnapshot().reduceMotion).toBe(false);
});

test('does not enable motion while either signal is unknown and races each signal independently', async () => {
  const reduce = deferred<boolean>();
  const reader = deferred<boolean>();
  let reduceListener: ((value: boolean) => void) | undefined;
  let readerListener: ((value: boolean) => void) | undefined;
  const controller = createMotionPolicyController({
    isReduceMotionEnabled: () => reduce.promise,
    isScreenReaderEnabled: () => reader.promise,
    addReduceMotionListener: (listener) => {
      reduceListener = listener;
      return { remove: jest.fn() };
    },
    addScreenReaderListener: (listener) => {
      readerListener = listener;
      return { remove: jest.fn() };
    },
  });
  controller.start();
  reduceListener?.(false);
  expect(controller.getSnapshot().reduceMotion).toBe(true);
  readerListener?.(false);
  expect(controller.getSnapshot().reduceMotion).toBe(false);
  reduce.resolve(true);
  reader.resolve(false);
  await flush();
  expect(controller.getSnapshot().systemReduceMotion).toBe(false);
  expect(controller.getSnapshot().screenReaderEnabled).toBe(false);
  expect(controller.getSnapshot().reduceMotion).toBe(false);
});

test('fails closed for failed queries and ignores stale query results after newer events', async () => {
  const reduce = deferred<boolean>();
  const reader = deferred<boolean>();
  let reduceListener: ((value: boolean) => void) | undefined;
  const adapter = {
    isReduceMotionEnabled: jest.fn(() => reduce.promise),
    isScreenReaderEnabled: jest.fn(() => reader.promise),
    addReduceMotionListener: jest.fn((listener: (value: boolean) => void) => {
      reduceListener = listener;
      return { remove: jest.fn() };
    }),
    addScreenReaderListener: jest.fn(() => ({ remove: jest.fn() })),
  };
  const controller = createMotionPolicyController(adapter);
  controller.start();
  reduceListener?.(true);
  reduce.resolve(false);
  reader.resolve(false);
  await flush();
  expect(controller.getSnapshot().reduceMotion).toBe(true);

  const failed = createMotionPolicyController({
    ...adapter,
    isReduceMotionEnabled: jest.fn().mockRejectedValue(new Error('unavailable')),
    isScreenReaderEnabled: jest.fn().mockRejectedValue(new Error('unavailable')),
  });
  failed.start();
  await flush();
  expect(failed.getSnapshot().reduceMotion).toBe(true);
});

test('unsubscribes and returns to unknown on background, then refreshes in foreground', async () => {
  const remove = jest.fn();
  const adapter = {
    isReduceMotionEnabled: jest.fn().mockResolvedValue(false),
    isScreenReaderEnabled: jest.fn().mockResolvedValue(false),
    addReduceMotionListener: jest.fn(() => ({ remove })),
    addScreenReaderListener: jest.fn(() => ({ remove })),
  };
  const controller = createMotionPolicyController(adapter);
  controller.start();
  await flush();
  controller.setAppState('background');
  expect(remove).toHaveBeenCalled();
  expect(controller.getSnapshot().reduceMotion).toBe(true);
  controller.setAppState('active');
  await Promise.resolve();
  expect(adapter.isReduceMotionEnabled).toHaveBeenCalledTimes(2);
});

test('starts inactive without querying, and ignores late queries after stop', async () => {
  const reduce = deferred<boolean>();
  const reader = deferred<boolean>();
  const controller = createMotionPolicyController({
    isReduceMotionEnabled: () => reduce.promise,
    isScreenReaderEnabled: () => reader.promise,
    addReduceMotionListener: () => ({ remove: jest.fn() }),
    addScreenReaderListener: () => ({ remove: jest.fn() }),
  });
  controller.start('system', 'background');
  expect(controller.getSnapshot().active).toBe(false);
  expect(controller.getSnapshot().reduceMotion).toBe(true);
  controller.setAppState('active');
  controller.stop();
  reduce.resolve(false);
  reader.resolve(false);
  await flush();
  expect(controller.getSnapshot().active).toBe(false);
  expect(controller.getSnapshot().reduceMotion).toBe(true);
});
