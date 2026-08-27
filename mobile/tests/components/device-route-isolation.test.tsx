import { fireEvent, render } from '@testing-library/react-native';

import TabLayout from '@/app/(tabs)/_layout';
import '@/i18n';

let mockSegments: string[] = ['(tabs)', 'devices'];
const mockBack = jest.fn();
const mockPush = jest.fn();
const mockRuntime = {
  lockVault: jest.fn(async () => undefined),
  unlock: jest.fn(async () => ({})),
  requestBiometricPasswordFallback: jest.fn(),
};
const mockSnapshot = {
  phase: 'FACILITY_SELECTION_REQUIRED',
  online: true,
  biometricState: 'OFF',
  principal: { principalId: '00000000-0000-4000-8000-000000000002' },
  facilitySelection: { status: 'REQUIRED' },
  errorCode: null as string | null,
};

beforeEach(() => {
  mockSegments = ['(tabs)', 'devices'];
  mockSnapshot.phase = 'FACILITY_SELECTION_REQUIRED';
  mockSnapshot.facilitySelection = { status: 'REQUIRED' };
  mockSnapshot.errorCode = null;
  mockBack.mockClear();
  mockPush.mockClear();
  mockRuntime.lockVault.mockClear();
  mockRuntime.unlock.mockClear();
});

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  const MockTabs = ({ children }: { children?: import('react').ReactNode }) => React.createElement(
    Native.View,
    { testID: 'primary-tabs' },
    children,
  );
  MockTabs.Screen = function MockTabScreen() { return null; };
  return {
    Redirect: () => React.createElement(Native.View, { testID: 'redirect' }),
    Tabs: MockTabs,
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
  const view = render(<TabLayout />);
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.getByTestId('device-recovery-panel')).toBeOnTheScreen();
  expect(view.queryByTestId('facility-selection-gate')).toBeNull();
  expect(view.queryByTestId('primary-tabs')).toBeNull();
  fireEvent.press(view.getByTestId('device-route-back'));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

test('keeps operational routes behind facility selection with the same five-tab shell', () => {
  mockSegments = ['(tabs)', 'work'];
  const view = render(<TabLayout />);
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.getByTestId('facility-selection-gate')).toBeOnTheScreen();
  expect(view.getByTestId('primary-tabs')).toBeOnTheScreen();
  expect(view.queryByTestId('device-recovery-panel')).toBeNull();
  fireEvent.press(view.getByTestId('facility-manage-devices'));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/devices');
});

test('keeps the opened vault gate mounted when unlock discovers mobile access is disabled', () => {
  mockSnapshot.phase = 'LOCKED';
  mockSegments = ['(tabs)', 'work'];
  const view = render(<TabLayout />);

  mockSnapshot.phase = 'ACCESS_DISABLED';
  view.rerender(<TabLayout />);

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
  const view = render(<TabLayout />);
  expect(view.getByTestId('secure-gate')).toBeOnTheScreen();
  expect(view.queryByTestId('primary-tabs')).toBeNull();
  expect(view.queryByTestId('facility-selection-gate')).toBeNull();
  fireEvent.press(view.getByTestId('facility-manage-devices'));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/devices');
});
