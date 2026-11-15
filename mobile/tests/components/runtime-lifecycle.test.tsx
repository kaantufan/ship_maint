import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { SecureUnlockGate } from '@/components/SecureUnlockGate';
import type { PrincipalVaultSession } from '@/db/vault';
import { MobileRuntimeProvider } from '@/runtime/context';
import type { ProductionMobileRuntime } from '@/runtime/composition';
import i18n from '@/i18n';

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: { addEventListener: jest.fn(() => jest.fn()), configure: jest.fn() },
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: null },
}));

jest.mock('expo-linking', () => ({
  __esModule: true,
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  getInitialURL: jest.fn(async () => null),
}));

jest.mock('@/db/vault', () => ({ openOpaquePrincipalVault: jest.fn() }));
jest.mock('@/runtime/composition', () => ({ createProductionMobileRuntime: jest.fn() }));

const appStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');

function setCurrentState(state: AppStateStatus | null): void {
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    value: state,
  });
}

function createRuntime(sequence: string[] = []): ProductionMobileRuntime & {
  start: jest.Mock;
  setForeground: jest.Mock;
  setOnline: jest.Mock;
} {
  return {
    start: jest.fn(async () => { sequence.push('start'); }),
    setForeground: jest.fn((foreground: boolean) => { sequence.push(`foreground:${foreground}`); }),
    setOnline: jest.fn((online: boolean) => { sequence.push(`online:${online}`); }),
  } as unknown as ProductionMobileRuntime & {
    start: jest.Mock;
    setForeground: jest.Mock;
    setOnline: jest.Mock;
  };
}

function restoreAppState(): void {
  if (appStateDescriptor) Object.defineProperty(AppState, 'currentState', appStateDescriptor);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  setCurrentState('active');
  jest.mocked(NetInfo.addEventListener).mockReset().mockImplementation(() => jest.fn());
});

afterEach(() => {
  jest.restoreAllMocks();
  restoreAppState();
});

test('provider points the NetInfo reachability probe at the configured API origin, never at a third party', async () => {
  const original = process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
  process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = 'https://app.neryth.com';
  jest.mocked(NetInfo.configure).mockClear();
  try {
    const view = render(
      <MobileRuntimeProvider runtime={createRuntime()}>
        <Text testID="provider-child">Provider child</Text>
      </MobileRuntimeProvider>,
    );
    expect(NetInfo.configure).toHaveBeenCalledTimes(1);
    const config = jest.mocked(NetInfo.configure).mock.calls[0]![0];
    expect(config.reachabilityUrl).toBe('https://app.neryth.com/api/health');
    expect(config.reachabilityMethod).toBe('GET');
    await expect(config.reachabilityTest!({ status: 200 } as Response)).resolves.toBe(true);
    await expect(config.reachabilityTest!({ status: 204 } as Response)).resolves.toBe(false);
    await expect(config.reachabilityTest!({ status: 503 } as Response)).resolves.toBe(false);
    view.unmount();

    delete process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
    jest.mocked(NetInfo.configure).mockClear();
    render(
      <MobileRuntimeProvider runtime={createRuntime()}>
        <Text>Provider child</Text>
      </MobileRuntimeProvider>,
    );
    expect(NetInfo.configure).not.toHaveBeenCalled();
  } finally {
    if (original === undefined) delete process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN;
    else process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN = original;
  }
});

test.each([null, 'unknown'] as const)(
  'provider treats an unresolved initial AppState (%s) as operational foreground',
  (initialState) => {
    setCurrentState(initialState);
    const runtime = createRuntime();
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, _listener) => ({
      remove,
    }) as ReturnType<typeof AppState.addEventListener>);

    const view = render(
      <MobileRuntimeProvider runtime={runtime}>
        <Text testID="provider-child">Provider child</Text>
      </MobileRuntimeProvider>,
    );

    expect(runtime.setForeground).toHaveBeenCalledTimes(1);
    expect(runtime.setForeground).toHaveBeenLastCalledWith(true);
    view.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['inactive', true, false],
  ['background', false, true],
] as const)(
  'provider classifies explicit %s as foreground=%s and accepts a later transition',
  (initialState, expectedFirst, expectedSecond) => {
    setCurrentState(initialState);
    const runtime = createRuntime();
    let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      onAppStateChange = listener;
      return { remove } as ReturnType<typeof AppState.addEventListener>;
    });

    const view = render(
      <MobileRuntimeProvider runtime={runtime}>
        <Text testID="provider-child">Provider child</Text>
      </MobileRuntimeProvider>,
    );

    expect(runtime.setForeground).toHaveBeenNthCalledWith(1, expectedFirst);
    act(() => onAppStateChange?.(expectedFirst ? 'background' : 'active'));
    expect(runtime.setForeground).toHaveBeenNthCalledWith(2, expectedSecond);
    view.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['active', { currentState: 'background' as const, synchronousEvent: 'active' as const, expectedForeground: true }],
  ['background', { currentState: 'active' as const, synchronousEvent: 'background' as const, expectedForeground: false }],
])(
  'provider preserves a synchronous %s AppState event over the stale currentState',
  (_eventName, { currentState, synchronousEvent, expectedForeground }) => {
    setCurrentState(currentState);
    const runtime = createRuntime();
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listener(synchronousEvent);
      return { remove } as ReturnType<typeof AppState.addEventListener>;
    });

    const view = render(
      <MobileRuntimeProvider runtime={runtime}>
        <Text testID="provider-child">Provider child</Text>
      </MobileRuntimeProvider>,
    );

    expect(runtime.setForeground).toHaveBeenCalledTimes(1);
    expect(runtime.setForeground).toHaveBeenCalledWith(expectedForeground);
    view.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  },
);

test('provider reconciles explicit background before runtime start and synchronous network publication', () => {
  setCurrentState('background');
  const order: string[] = [];
  const runtime = createRuntime(order);
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, _listener) => {
    order.push('app-state:subscribe');
    return { remove } as ReturnType<typeof AppState.addEventListener>;
  });
  const netInfoState = {
    type: 'unknown',
    isConnected: true,
    isInternetReachable: null,
    details: null,
  } as unknown as NetInfoState;
  jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
    order.push('netinfo:subscribe');
    listener(netInfoState);
    return jest.fn();
  });

  const view = render(
    <MobileRuntimeProvider runtime={runtime}>
      <Text testID="provider-child">Provider child</Text>
    </MobileRuntimeProvider>,
  );

  expect(order).toEqual([
    'app-state:subscribe',
    'foreground:false',
    'start',
    'netinfo:subscribe',
    'online:true',
  ]);
  view.unmount();
  expect(remove).toHaveBeenCalledTimes(1);
});

function session(lock: jest.Mock): PrincipalVaultSession {
  return {
    database: {} as never,
    databaseName: 'vault.db',
    vaultId: 'vault',
    scope: {
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
    },
    lock,
  };
}

test.each([null, 'unknown', 'extension', 'active'] as const)(
  'unlock gate accepts operational foreground AppState %s at mount',
  async (initialState) => {
    setCurrentState(initialState);
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, _listener) => ({
      remove: jest.fn(),
    }) as ReturnType<typeof AppState.addEventListener>);
    const unlock = jest.fn(async () => session(jest.fn(async () => undefined)));
    const view = render(
      <SecureUnlockGate unlock={unlock}>
        <Text>Secret work</Text>
      </SecureUnlockGate>,
    );

    fireEvent.press(view.getByTestId('secure-unlock-action'));
    expect(unlock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
    expect(unlock).toHaveBeenCalledTimes(1);
    view.unmount();
  },
);

test('unlock gate ignores unknown and extension events, then fences once for background (inactive alone never locks)', async () => {
  setCurrentState('active');
  let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppStateChange = listener;
    return { remove } as ReturnType<typeof AppState.addEventListener>;
  });
  const lock = jest.fn(async () => undefined);
  const view = render(
    <SecureUnlockGate unlock={jest.fn(async () => session(lock))}>
      <Text>Secret work</Text>
    </SecureUnlockGate>,
  );

  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
  act(() => onAppStateChange?.('unknown'));
  act(() => onAppStateChange?.('extension'));
  expect(view.getByText('Secret work')).toBeOnTheScreen();
  expect(lock).not.toHaveBeenCalled();

  act(() => onAppStateChange?.('inactive'));
  expect(view.getByText('Secret work')).toBeOnTheScreen();
  expect(lock).not.toHaveBeenCalled();
  act(() => onAppStateChange?.('background'));
  await waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
  expect(view.queryByText('Secret work')).toBeNull();

  act(() => onAppStateChange?.('active'));
  expect(view.queryByText('Secret work')).toBeNull();
  view.unmount();
  expect(remove).toHaveBeenCalledTimes(1);
});

test.each(['background'] as const)(
  'keeps a stale unlock rejection locked after %s and allows a later retry',
  async (backgroundState) => {
    setCurrentState('active');
    let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
    const remove = jest.fn();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      onAppStateChange = listener;
      return { remove } as ReturnType<typeof AppState.addEventListener>;
    });
    let rejectUnlock!: (error: Error) => void;
    const unlock = jest.fn()
      .mockImplementationOnce(() => new Promise<PrincipalVaultSession>((_resolve, reject) => {
        rejectUnlock = reject;
      }))
      .mockResolvedValueOnce(session(jest.fn(async () => undefined)));
    const view = render(
      <SecureUnlockGate unlock={unlock}>
        <Text>Secret work</Text>
      </SecureUnlockGate>,
    );

    fireEvent.press(view.getByTestId('secure-unlock-action'));
    await waitFor(() => expect(unlock).toHaveBeenCalledTimes(1));
    act(() => onAppStateChange?.(backgroundState));
    await act(async () => {
      rejectUnlock(new Error('MOBILE_RUNTIME_GENERATION_STALE'));
      await Promise.resolve();
    });

    expect(view.getByTestId('secure-unlock-action')).toBeOnTheScreen();
    act(() => onAppStateChange?.('active'));
    expect(view.getByTestId('secure-unlock-action')).toBeOnTheScreen();
    fireEvent.press(view.getByTestId('secure-unlock-action'));
    await waitFor(() => expect(view.getByText('Secret work')).toBeOnTheScreen());
    expect(unlock).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(remove).toHaveBeenCalledTimes(1);
  },
);
