import type { MotionPreference } from '@/store/settingsPersistence';

export type MotionPolicySnapshot = Readonly<{
  reduceMotion: boolean;
  screenReaderEnabled: boolean | null;
  systemReduceMotion: boolean | null;
  appPreference: MotionPreference;
  active: boolean;
}>;

type Subscription = Readonly<{ remove: () => void }>;
export type MotionAccessibilityAdapter = Readonly<{
  isReduceMotionEnabled: () => Promise<boolean>;
  isScreenReaderEnabled: () => Promise<boolean>;
  addReduceMotionListener: (listener: (value: boolean) => void) => Subscription;
  addScreenReaderListener: (listener: (value: boolean) => void) => Subscription;
}>;

type MotionAppState = 'active' | 'background';
type Signal = 'systemReduceMotion' | 'screenReaderEnabled';

const initialSnapshot = Object.freeze({
  reduceMotion: true,
  screenReaderEnabled: null,
  systemReduceMotion: null,
  appPreference: 'system' as MotionPreference,
  active: true,
});

function deriveReduced(snapshot: Omit<MotionPolicySnapshot, 'reduceMotion'>): boolean {
  return !snapshot.active
    || snapshot.appPreference === 'reduce'
    || snapshot.systemReduceMotion !== false
    || snapshot.screenReaderEnabled !== false;
}

export function createMotionPolicyController(adapter: MotionAccessibilityAdapter) {
  let snapshot: MotionPolicySnapshot = initialSnapshot;
  let lifecycleEpoch = 0;
  const signalEpoch: Record<Signal, number> = {
    systemReduceMotion: 0,
    screenReaderEnabled: 0,
  };
  let subscriptions: Subscription[] = [];
  const listeners = new Set<() => void>();

  const publish = (patch: Partial<Omit<MotionPolicySnapshot, 'reduceMotion'>>) => {
    const next = { ...snapshot, ...patch };
    snapshot = Object.freeze({ ...next, reduceMotion: deriveReduced(next) });
    listeners.forEach((listener) => listener());
  };
  const refreshSignal = (signal: Signal, epoch: number, lifecycle: number) => {
    const query = signal === 'systemReduceMotion'
      ? adapter.isReduceMotionEnabled()
      : adapter.isScreenReaderEnabled();
    void query.then((value) => {
      if (lifecycle !== lifecycleEpoch || epoch !== signalEpoch[signal] || !snapshot.active) return;
      publish({ [signal]: value });
    }).catch(() => {
      if (lifecycle !== lifecycleEpoch || epoch !== signalEpoch[signal] || !snapshot.active) return;
      publish({ [signal]: true });
    });
  };
  const refresh = () => {
    const lifecycle = lifecycleEpoch;
    (['systemReduceMotion', 'screenReaderEnabled'] as const).forEach((signal) => {
      const epoch = ++signalEpoch[signal];
      refreshSignal(signal, epoch, lifecycle);
    });
  };
  const subscribeToAccessibility = () => {
    subscriptions = [
      adapter.addReduceMotionListener((value) => {
        signalEpoch.systemReduceMotion += 1;
        publish({ systemReduceMotion: value });
      }),
      adapter.addScreenReaderListener((value) => {
        signalEpoch.screenReaderEnabled += 1;
        publish({ screenReaderEnabled: value });
      }),
    ];
  };
  const unsubscribeFromAccessibility = () => {
    subscriptions.forEach((subscription) => subscription.remove());
    subscriptions = [];
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setAppPreference: (appPreference: MotionPreference) => publish({ appPreference }),
    start: (appPreference: MotionPreference = snapshot.appPreference, appState: MotionAppState = 'active') => {
      unsubscribeFromAccessibility();
      lifecycleEpoch += 1;
      signalEpoch.systemReduceMotion += 1;
      signalEpoch.screenReaderEnabled += 1;
      snapshot = Object.freeze({
        ...snapshot,
        appPreference,
        active: appState === 'active',
        systemReduceMotion: null,
        screenReaderEnabled: null,
        reduceMotion: true,
      });
      if (appState === 'active') {
        subscribeToAccessibility();
        refresh();
      } else {
        listeners.forEach((listener) => listener());
      }
    },
    stop: () => {
      lifecycleEpoch += 1;
      unsubscribeFromAccessibility();
      publish({ active: false, systemReduceMotion: null, screenReaderEnabled: null });
    },
    setAppState: (state: MotionAppState) => {
      if (state === 'background') {
        lifecycleEpoch += 1;
        unsubscribeFromAccessibility();
        publish({ active: false, systemReduceMotion: null, screenReaderEnabled: null });
        return;
      }
      if (snapshot.active) return;
      lifecycleEpoch += 1;
      signalEpoch.systemReduceMotion += 1;
      signalEpoch.screenReaderEnabled += 1;
      publish({ active: true, systemReduceMotion: null, screenReaderEnabled: null });
      subscribeToAccessibility();
      refresh();
    },
  };
}
