import { fireEvent, render } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import TabLayout from '@/app/(tabs)/_layout';
import '@/i18n';

let mockSegments: string[] = ['(tabs)', 'devices'];
const mockBack = jest.fn();
const mockPush = jest.fn();
let mockTabsProps: {
  safeAreaInsets: { bottom?: number } | undefined;
  screenOptions: Record<string, unknown> | undefined;
} = { safeAreaInsets: undefined, screenOptions: undefined };
const mockRuntime = {
  lockVault: jest.fn(async () => undefined),
  unlock: jest.fn(async () => ({})),
  requestBiometricPasswordFallback: jest.fn(),
  field: { context: () => ({ principal: null, facility: null }) },
};
const mockSnapshot = {
  phase: 'FACILITY_SELECTION_REQUIRED',
  online: true,
  biometricState: 'OFF',
  principal: { principalId: '00000000-0000-4000-8000-000000000002' },
  facilitySelection: { status: 'REQUIRED' },
  errorCode: null as string | null,
};
const testSafeAreaMetrics = {
  frame: { height: 800, width: 360, x: 0, y: 0 },
  insets: { bottom: 34, left: 0, right: 0, top: 0 },
};

function TabLayoutUnderTest() {
  return (
    <SafeAreaProvider initialMetrics={testSafeAreaMetrics}>
      <TabLayout />
    </SafeAreaProvider>
  );
}

function renderTabLayout() {
  return render(<TabLayoutUnderTest />);
}

beforeEach(() => {
  mockSegments = ['(tabs)', 'devices'];
  mockSnapshot.phase = 'FACILITY_SELECTION_REQUIRED';
  mockSnapshot.facilitySelection = { status: 'REQUIRED' };
  mockSnapshot.errorCode = null;
  mockBack.mockClear();
  mockPush.mockClear();
  mockRuntime.lockVault.mockClear();
  mockRuntime.unlock.mockClear();
  mockTabsProps = { safeAreaInsets: undefined, screenOptions: undefined };
});

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  const MockTabs = ({ children, safeAreaInsets, screenOptions }: {
    children?: import('react').ReactNode;
    safeAreaInsets?: { bottom?: number };
    screenOptions?: Record<string, unknown>;
  }) => React.createElement(
    Native.View,
    { testID: 'primary-tabs' },
    children,
  );
  const CapturingMockTabs = (props: Parameters<typeof MockTabs>[0]) => {
    mockTabsProps = {
      safeAreaInsets: props.safeAreaInsets,
      screenOptions: props.screenOptions,
    };
    return React.createElement(MockTabs, props);
  };
  CapturingMockTabs.Screen = function MockTabScreen() { return null; };
  return {
    Redirect: () => React.createElement(Native.View, { testID: 'redirect' }),
    Tabs: CapturingMockTabs,
    useRouter: () => ({ back: mockBack, push: mockPush }),
    useSegments: () => mockSegments,
  };
});

jest.mock('@/runtime/context', () => ({
  isDevelopmentPreviewEnabled: () => false,
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

jest.mock('@/components/SecureUnlockGate', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    SecureUnlockGate: ({ children }: { children?: import('react').ReactNode }) => {
      React.useEffect(() => () => { void mockRuntime.lockVault(); }, []);
      return React.createElement(Native.View, { testID: 'secure-gate' }, children);
    },
  };
});

jest.mock('@/components/FacilitySelectionGate', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    FacilitySelectionGate: ({ children }: { children?: import('react').ReactNode }) => React.createElement(
      Native.View, { testID: 'facility-selection-gate' }, children,
    ),
  };
});

jest.mock('@/components/DeviceRecoveryPanel', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    DeviceRecoveryPanel: ({ onBack }: { onBack?(): void }) => React.createElement(
      Native.View,
      { testID: 'device-recovery-panel' },
      onBack ? React.createElement(Native.Pressable, { onPress: onBack, testID: 'device-route-back' }) : null,
      React.createElement(Native.Pressable, { testID: 'device-recovery-sign-out' }),
    ),
  };
});

test('opens authenticated device recovery without a facility selection but keeps vault protection', () => {
  mockSegments = ['(tabs)', 'devices'];
  const view = renderTabLayout();
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.getByTestId('device-recovery-panel')).toBeOnTheScreen();
  expect(view.queryByTestId('facility-selection-gate')).toBeNull();
  expect(view.queryByTestId('primary-tabs')).toBeNull();
  fireEvent.press(view.getByTestId('device-route-back'));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

test('keeps operational routes behind facility selection with the same five-tab shell', () => {
  mockSegments = ['(tabs)', 'work'];
  const view = renderTabLayout();
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.getByTestId('facility-selection-gate')).toBeOnTheScreen();
  const tabs = view.getByTestId('primary-tabs');
  expect(tabs).toBeOnTheScreen();
  expect(mockTabsProps.safeAreaInsets).toEqual({ bottom: 0 });
  expect(mockTabsProps.screenOptions).toEqual(expect.objectContaining({
    tabBarLabelPosition: 'below-icon',
    tabBarStyle: expect.objectContaining({
      height: 152,
      minHeight: 152,
      paddingBottom: 42,
      paddingTop: 8,
    }),
  }));
  expect(view.queryByTestId('device-recovery-panel')).toBeNull();
  fireEvent.press(view.getByTestId('facility-manage-devices'));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/more/devices');
});

test('switches to a left material rail on tablets without a fixed height', () => {
  const original = Dimensions.get('window');
  try {
    Dimensions.set({ window: { ...original, width: 1024, height: 768, fontScale: 1 } });
    mockSegments = ['(tabs)', 'work'];
    renderTabLayout();
    const options = mockTabsProps.screenOptions as { tabBarStyle: Record<string, unknown> };
    expect(options).toEqual(expect.objectContaining({
      tabBarLabelPosition: 'below-icon',
      tabBarPosition: 'left',
      tabBarVariant: 'material',
    }));
    expect(options.tabBarStyle).toEqual(expect.objectContaining({ width: 112 }));
    expect(options.tabBarStyle).not.toHaveProperty('height');
    expect(options.tabBarStyle).not.toHaveProperty('minHeight');
  } finally {
    Dimensions.set({ window: original });
  }
});

test('keeps the opened vault gate mounted when unlock discovers mobile access is disabled', () => {
  mockSnapshot.phase = 'LOCKED';
  mockSegments = ['(tabs)', 'work'];
  const view = renderTabLayout();

  mockSnapshot.phase = 'ACCESS_DISABLED';
  view.rerender(<TabLayoutUnderTest />);

  expect(view.getByTestId('device-recovery-panel')).toBeOnTheScreen();
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.queryByTestId('facility-selection-gate')).toBeNull();
  expect(view.queryByTestId('device-route-back')).toBeNull();
  expect(view.getByTestId('device-recovery-sign-out')).toBeOnTheScreen();
  expect(mockRuntime.lockVault).not.toHaveBeenCalled();
});

test('keeps operational tabs closed but exposes device recovery when no facility is available', () => {
  mockSnapshot.phase = 'STALE_AUTHORIZATION';
  mockSnapshot.facilitySelection = { status: 'UNAVAILABLE' };
  mockSnapshot.errorCode = 'MOBILE_NO_FACILITY_ACCESS';
  mockSegments = ['(tabs)', 'work'];
  const view = renderTabLayout();
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.queryByTestId('primary-tabs')).toBeNull();
  expect(view.queryByTestId('facility-selection-gate')).toBeNull();
  // A reviewer or new owner with no facility must read why nothing opens, not only a device button.
  expect(view.getByTestId('facility-unavailable')).toHaveTextContent(/No active facility is assigned/);
  fireEvent.press(view.getByTestId('facility-manage-devices'));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/more/devices');
});
