export const LIVE_REFRESH_DEBOUNCE_MS = 2_000;

/**
 * Coalesces record-change events into sync flights: a trailing debounce, never two flights at once, and
 * one follow-up flight when events arrive mid-flight (that change may postdate what the flight read).
 * `canRun` gates a flight (e.g. an open work item); call `recheck()` when it may have reopened.
 */
export function createLiveRefreshScheduler(options: {
  run(): Promise<unknown>;
  canRun(): boolean;
  delayMs?: number;
}) {
  const delayMs = options.delayMs ?? LIVE_REFRESH_DEBOUNCE_MS;
  let pending = false;
  let flying = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fire, delayMs);
  };
  function fire() {
    timer = null;
    if (disposed || !pending || flying || !options.canRun()) return;
    pending = false;
    flying = true;
    void Promise.resolve().then(options.run).catch(() => undefined).finally(() => {
      flying = false;
      if (!disposed && pending) arm();
    });
  }

  return {
    request() {
      if (disposed) return;
      pending = true;
      arm();
    },
    recheck() {
      if (pending && !flying && !timer) arm();
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
