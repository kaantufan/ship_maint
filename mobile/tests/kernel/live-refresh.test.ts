import { createLiveRefreshScheduler, LIVE_REFRESH_DEBOUNCE_MS } from '@/delivery/liveRefresh';

const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

function setup(canRun = () => true) {
  const flights: (() => void)[] = [];
  const run = jest.fn(() => new Promise<void>((resolve) => { flights.push(resolve); }));
  const scheduler = createLiveRefreshScheduler({ run, canRun: () => canRun() });
  return { run, flights, scheduler };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('one change event starts one flight only after the trailing debounce', async () => {
  const { run, scheduler } = setup();
  scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS - 1);
  expect(run).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  await flush();
  expect(run).toHaveBeenCalledTimes(1);
});

test('a burst of ten events yields one flight, timed from the last event', async () => {
  const { run, flights, scheduler } = setup();
  for (let i = 0; i < 10; i += 1) {
    scheduler.request();
    jest.advanceTimersByTime(500);
  }
  expect(run).not.toHaveBeenCalled();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS - 500);
  await flush();
  expect(run).toHaveBeenCalledTimes(1);
  flights[0]!();
  await flush();
  jest.advanceTimersByTime(10 * LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  expect(run).toHaveBeenCalledTimes(1);
});

test('events during a flight lead to exactly one follow-up flight after it settles', async () => {
  const { run, flights, scheduler } = setup();
  scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  expect(run).toHaveBeenCalledTimes(1);

  for (let i = 0; i < 5; i += 1) scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS * 3);
  await flush();
  // The first flight is still running: no overlapping second flight.
  expect(run).toHaveBeenCalledTimes(1);

  flights[0]!();
  await flush();
  expect(run).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  expect(run).toHaveBeenCalledTimes(2);
  flights[1]!();
  await flush();
  jest.advanceTimersByTime(10 * LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  expect(run).toHaveBeenCalledTimes(2);
});

test('while the gate is closed the flight is deferred, then runs once when the gate reopens', async () => {
  let open = false;
  const { run, scheduler } = setup(() => open);
  scheduler.request();
  scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS * 5);
  await flush();
  expect(run).not.toHaveBeenCalled();

  open = true;
  scheduler.recheck();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  expect(run).toHaveBeenCalledTimes(1);
});

test('a recheck with nothing pending never starts a flight', async () => {
  const { run, scheduler } = setup();
  scheduler.recheck();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS * 2);
  await flush();
  expect(run).not.toHaveBeenCalled();
});

test('a failed flight is swallowed and later events still refresh', async () => {
  const run = jest.fn()
    .mockRejectedValueOnce(new Error('MOBILE_ONLINE_FAILED'))
    .mockResolvedValue(undefined);
  const scheduler = createLiveRefreshScheduler({ run, canRun: () => true });
  scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS);
  await flush();
  expect(run).toHaveBeenCalledTimes(2);
});

test('dispose cancels a pending flight and ignores later events', async () => {
  const { run, scheduler } = setup();
  scheduler.request();
  scheduler.dispose();
  scheduler.request();
  jest.advanceTimersByTime(LIVE_REFRESH_DEBOUNCE_MS * 2);
  await flush();
  expect(run).not.toHaveBeenCalled();
});
