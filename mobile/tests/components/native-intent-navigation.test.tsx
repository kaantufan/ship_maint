import { useLayoutEffect, useState } from 'react';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { Stack, Tabs, router, useLocalSearchParams } from 'expo-router';
import { act, fireEvent, renderRouter } from 'expo-router/testing-library';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import TabLayout from '@/app/(tabs)/_layout';
import DevicesRoute from '@/app/(tabs)/more/devices';
import '@/i18n';

// Match the native effect branch before loading the actual router implementation.
jest.mock('expo-router', () => {
  Object.defineProperty(global.navigator, 'product', { value: 'ReactNative', configurable: true });
  return jest.requireActual('expo-router');
});


const mockSession = { lock: jest.fn(async () => undefined) };
const mockRuntime = {
  availableFacilities: () => [],
  unlock: jest.fn(async () => mockSession),
  lockVault: jest.fn(async () => undefined),
  listDevices: jest.fn(async () => undefined),
  field: { context: () => ({ principal: null, facility: null }) },
};
jest.mock('@/runtime/context', () => ({
  isDevelopmentPreviewEnabled: () => false,
  useMobileRuntime: () => ({
    runtime: mockRuntime,
    snapshot: { phase: 'READY', online: true, facilitySelection: { status: 'SELECTED' }, devices: [], deviceListState: 'READY', leaseState: 'VALID', leaseExpiresAt: null },
  }),
}));

// TabBadgeSync reads the inbox projection once the secure gate opens, so the real tab layout needs a query client.
const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
function QueryStack() {
  return <QueryClientProvider client={queryClient}><Stack screenOptions={{ animation: 'none' }} /></QueryClientProvider>;
}

const recordId = '10000000-0000-4000-8000-000000000001';
let initialGateOpen = true;
let setGateOpen: (open: boolean) => void;

function GatedTabs() {
  const [open, setOpen] = useState(initialGateOpen);
  useLayoutEffect(() => { setGateOpen = setOpen; }, [setOpen]);
  return open ? <Tabs backBehavior="history" screenOptions={{ animation: 'none' }} /> : <Text testID="locked-gate">Locked</Text>;
}

const workIntent = { pathname: '/(tabs)/(home)/work-order/[recordId]', params: { recordId } } as const;
const tabRoutes = {
  '(tabs)/(home)/_layout': () => <Stack screenOptions={{ animation: 'none' }} />,
  '(tabs)/(home)/index': () => <Text testID="home">Home</Text>,
  '(tabs)/(home)/work-order/[recordId]': WorkDetail,
};

function WorkDetail() {
  const params = useLocalSearchParams<{ recordId: string }>();
  return <Text testID="work-detail">{params.recordId}</Text>;
}

afterEach(() => { initialGateOpen = true; jest.useRealTimers(); jest.restoreAllMocks(); });

test.each([[false, false], [true, false], [false, true], [true, true]])('an authorized nested work intent settles after the locked tab navigator remounts (prior navigation: %s, batched: %s)', async (priorNavigation, batched) => {
  expect(jest.requireActual('expo-router/build/react-navigation/core/useClientLayoutEffect').useClientLayoutEffect).toBe(useLayoutEffect);
  const view = renderRouter({
    _layout: () => <Stack screenOptions={{ animation: 'none' }} />,
    '(tabs)/_layout': GatedTabs,
    ...tabRoutes,
  });
  expect(view.getByTestId('home')).toBeOnTheScreen();
  if (priorNavigation) {
    act(() => router.push(workIntent));
    expect(view.getByTestId('work-detail')).toHaveTextContent(recordId);
    act(() => router.navigate('/(tabs)'));
    expect(view.getByTestId('home')).toBeOnTheScreen();
  }
  act(() => setGateOpen(false));
  expect(view.getByTestId('locked-gate')).toBeOnTheScreen();
  // Runtime READY/authorization may complete before SecureUnlockGate's awaited
  // unlock returns and makes the nested navigator visible again.
  if (batched) {
    act(() => {
      router.push(workIntent);
      setGateOpen(true);
    });
  } else {
    act(() => router.push(workIntent));
    act(() => setGateOpen(true));
  }
  await act(async () => {});
  expect(view.getByTestId('work-detail')).toHaveTextContent(recordId);
});


test.each([[false, false], [true, false], [false, true]])('the actual tab layout settles an authorized intent during the real unlock promise (device route: %s, late authorization: %s)', async (deviceRoute, lateAuthorization) => {
  let appStateListener: (next: AppStateStatus) => void = () => undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    appStateListener = listener;
    return { remove: jest.fn() };
  });
  const view = renderRouter({
    _layout: QueryStack,
    '(tabs)/_layout': TabLayout,
    ...tabRoutes,
    '(tabs)/assets': () => <Text>Assets</Text>,
    '(tabs)/inbox': () => <Text>Inbox</Text>,
    '(tabs)/more/_layout': () => <Stack screenOptions={{ animation: 'none' }} />,
    '(tabs)/more/index': () => <Text testID="more">More</Text>,
    '(tabs)/more/devices': DevicesRoute,
  });
  await act(async () => fireEvent.press(view.getByTestId('secure-unlock-action')));
  expect(view.getByTestId('home')).toBeOnTheScreen();
  act(() => router.push(workIntent));
  expect(view.getByTestId('work-detail')).toHaveTextContent(recordId);
  act(() => router.navigate('/(tabs)/more'));
  expect(view.getByTestId('more')).toBeOnTheScreen();
  if (deviceRoute) {
    await act(async () => router.push('/(tabs)/more/devices'));
    expect(view.getByTestId('device-recovery-sign-out')).toBeOnTheScreen();
    expect(view.queryByTestId('device-recovery-back')).toBeNull();
    await act(async () => router.back());
    expect(view.getByTestId('more')).toBeOnTheScreen();
    await act(async () => router.push('/(tabs)/more/devices'));
    expect(view.getByTestId('device-recovery-sign-out')).toBeOnTheScreen();
  }
  await act(async () => { appStateListener('background'); });
  expect(view.getByTestId('secure-unlock-action')).toBeOnTheScreen();
  act(() => appStateListener('active'));
  mockRuntime.unlock.mockImplementationOnce(async () => {
    if (!lateAuthorization) router.push(workIntent);
    await Promise.resolve();
    return mockSession;
  });
  await act(async () => fireEvent.press(view.getByTestId('secure-unlock-action')));
  if (lateAuthorization) {
    expect(view.getByTestId('home')).toBeOnTheScreen();
    act(() => router.push(workIntent));
  }
  expect(view.getByTestId('work-detail')).toHaveTextContent(recordId);
});


test.each([false, true])('a first nested navigator mount settles a pending work intent (batched: %s)', async (batched) => {
  initialGateOpen = false;
  const view = renderRouter({
    _layout: () => <Stack screenOptions={{ animation: 'none' }} />,
    '(tabs)/_layout': GatedTabs,
    ...tabRoutes,
  });
  expect(view.getByTestId('locked-gate')).toBeOnTheScreen();
  if (batched) {
    act(() => {
      router.push(workIntent);
      setGateOpen(true);
    });
  } else {
    act(() => router.push(workIntent));
    act(() => setGateOpen(true));
  }
  await act(async () => {});
  expect(view.getByTestId('work-detail')).toHaveTextContent(recordId);
});
