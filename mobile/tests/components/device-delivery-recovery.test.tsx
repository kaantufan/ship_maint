import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';

import { DeviceRecoveryPanel } from '@/components/DeviceRecoveryPanel';
import { DeliveryNotice } from '@/components/DeliveryNotice';
import i18n from '@/i18n';
import { useDeliveryStore } from '@/store/deliveryStore';

const currentDevice = {
  deviceId: '00000000-0000-4000-8000-000000000004',
  deviceName: 'Bridge iPhone',
  platform: 'IOS' as const,
  osVersion: '18.0',
  appVersion: '2.0.0',
  registeredAt: '2026-08-20T10:00:00.000Z',
  lastSeenAt: '2026-08-27T10:00:00.000Z',
  isCurrent: true,
  status: 'ACTIVE' as const,
};
const remoteDevice = {
  ...currentDevice,
  deviceId: '00000000-0000-4000-8000-000000000005',
  deviceName: 'Engine Room iPad',
  isCurrent: false,
};

let mockSnapshot: Record<string, unknown>;
const mockRuntime = {
  listDevices: jest.fn(async () => [currentDevice, remoteDevice]),
  revokeDevice: jest.fn(async () => undefined),
  logout: jest.fn(async () => undefined),
};

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mockSnapshot = {
    online: true,
    devices: [currentDevice, remoteDevice],
    deviceListState: 'READY',
    deviceActionDeviceId: null,
    leaseState: 'VALID',
    leaseExpiresAt: '2026-08-28T10:00:00.000Z',
  };
  mockRuntime.listDevices.mockClear();
  mockRuntime.revokeDevice.mockClear();
  mockRuntime.logout.mockClear();
  useDeliveryStore.getState().reset();
});

test.each([
  ['LOADING', 'Loading your devices'],
  ['OFFLINE', 'Connect to verify and manage devices'],
  ['EMPTY', 'No active devices were returned'],
  ['ERROR', 'Devices could not be verified'],
] as const)('renders truthful %s device list state', (deviceListState, expected) => {
  mockSnapshot = {
    ...mockSnapshot,
    devices: [],
    deviceListState,
    online: deviceListState !== 'OFFLINE',
  };
  const view = render(<DeviceRecoveryPanel />);
  expect(view.getByText(new RegExp(expected, 'i'))).toBeOnTheScreen();
  if (deviceListState === 'OFFLINE') {
    expect(view.getByText(/unsynced work cannot be recovered/i)).toBeOnTheScreen();
  }
});

test('shows the platform in its own spelling, not the wire value', () => {
  const view = render(<DeviceRecoveryPanel />);
  const current = within(view.getByTestId(`device-${currentDevice.deviceId}`));
  expect(current.getByText('Platform: iOS')).toBeOnTheScreen();
  expect(current.queryByText(/IOS/)).toBeNull();
});

test('labels lastSeenAt as last verification and remotely revokes only after confirmation', async () => {
  const view = render(<DeviceRecoveryPanel />);
  const remote = within(view.getByTestId(`device-${remoteDevice.deviceId}`));
  expect(remote.getByText(/Last verified:/)).toBeOnTheScreen();
  expect(remote.queryByText(/online/i)).toBeNull();

  fireEvent.press(remote.getByTestId(`arm-device-revoke-${remoteDevice.deviceId}`));
  expect(mockRuntime.revokeDevice).not.toHaveBeenCalled();
  await waitFor(() => expect(remote.getByTestId(`confirm-device-revoke-${remoteDevice.deviceId}`)).toBeOnTheScreen());
  fireEvent.press(remote.getByTestId(`confirm-device-revoke-${remoteDevice.deviceId}`));
  await waitFor(() => expect(mockRuntime.revokeDevice).toHaveBeenCalledWith(remoteDevice.deviceId));
});

test('retains an enabled sign-out action after the confirmed remote device is removed from the list', async () => {
  const view = render(<DeviceRecoveryPanel />);
  fireEvent.press(view.getByTestId(`arm-device-revoke-${remoteDevice.deviceId}`));
  await waitFor(() => expect(view.getByTestId(`confirm-device-revoke-${remoteDevice.deviceId}`)).toBeOnTheScreen());
  fireEvent.press(view.getByTestId(`confirm-device-revoke-${remoteDevice.deviceId}`));
  await waitFor(() => expect(mockRuntime.revokeDevice).toHaveBeenCalledWith(remoteDevice.deviceId));
  mockSnapshot = { ...mockSnapshot, devices: [currentDevice], deviceActionDeviceId: null, deviceListState: 'READY' };
  view.rerender(<DeviceRecoveryPanel />);
  expect(view.queryByTestId(`device-${remoteDevice.deviceId}`)).toBeNull();
  expect(view.getByTestId(`device-${currentDevice.deviceId}`)).toBeOnTheScreen();
  expect(view.getByTestId('device-recovery-sign-out')).toBeEnabled();
  expect(mockRuntime.logout).not.toHaveBeenCalled();
});

test('current-device confirmation names full local closure and stays online-only', async () => {
  const view = render(<DeviceRecoveryPanel />);
  const current = within(view.getByTestId(`device-${currentDevice.deviceId}`));
  fireEvent.press(current.getByTestId(`arm-device-revoke-${currentDevice.deviceId}`));
  await waitFor(() => expect(current.getByText(/sign you out, lock this device vault, and stop pending sync/i)).toBeOnTheScreen());

  mockSnapshot = { ...mockSnapshot, online: false, deviceListState: 'OFFLINE' };
  view.rerender(<DeviceRecoveryPanel />);
  await waitFor(() => expect(view.getByTestId(`arm-device-revoke-${currentDevice.deviceId}`).props.accessibilityState)
    .toEqual(expect.objectContaining({ disabled: true })));
});

test('presents one localized live denial notice and dismisses it without duplicate focus', async () => {
  useDeliveryStore.getState().showNotice('MOBILE_DEEP_LINK_OFFLINE');
  const view = render(<DeliveryNotice />);
  const notice = view.getByTestId('delivery-notice');
  expect(notice.props.accessibilityState).toEqual({ busy: false });
  expect(within(notice).getByText(/Connect before opening this link/i)).toBeOnTheScreen();
  fireEvent.press(within(notice).getByTestId('dismiss-delivery-notice'));
  await waitFor(() => expect(view.queryByTestId('delivery-notice')).toBeNull());
});

test('renders Turkish recovery copy without truncating the canonical device name', async () => {
  await act(async () => i18n.changeLanguage('tr'));
  const view = render(<DeviceRecoveryPanel />);
  expect(view.getByText('Bridge iPhone')).toBeOnTheScreen();
  expect(view.getAllByText(/Son doğrulama:/)).toHaveLength(2);
  expect(view.getByText(/kurtarılamaz/)).toBeOnTheScreen();
});

test('keeps the device route readable at 200 percent text scale in RTL', async () => {
  await act(async () => i18n.changeLanguage('ar'));
  const view = render(<DeviceRecoveryPanel />);
  const name = view.getByText('Bridge iPhone');
  expect(name.props.maxFontSizeMultiplier).toBe(2);
  expect(name).toHaveStyle({ textAlign: 'auto', writingDirection: 'auto' });
  expect(view.getByTestId(`arm-device-revoke-${currentDevice.deviceId}`)).toHaveStyle({ minHeight: 48 });
  expect(view.getByText('هذا الجهاز')).toBeOnTheScreen();
});

test('keeps localized back and logout recovery actions available when device loading fails', async () => {
  mockSnapshot = { ...mockSnapshot, deviceListState: 'ERROR' };
  let finishLogout!: () => void;
  mockRuntime.logout.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
    finishLogout = () => resolve(undefined);
  }));
  const onBack = jest.fn();
  const view = render(<DeviceRecoveryPanel onBack={onBack} />);
  fireEvent.press(view.getByTestId('device-recovery-back'));
  fireEvent.press(view.getByTestId('device-recovery-sign-out'));
  await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockRuntime.logout).toHaveBeenCalledTimes(1));
  expect(view.getByTestId('device-recovery-sign-out')).toBeDisabled();
  expect(view.getByTestId('device-recovery-sign-out').props.accessibilityState)
    .toEqual({ busy: true, disabled: true });
  act(() => finishLogout());
  await waitFor(() => expect(view.getByTestId('device-recovery-sign-out')).toBeEnabled());
});

test('starts exactly one fresh list after an authority fence returns READY state to IDLE', async () => {
  const view = render(<DeviceRecoveryPanel />);
  await waitFor(() => expect(mockRuntime.listDevices).toHaveBeenCalledTimes(1));

  mockSnapshot = { ...mockSnapshot, devices: [], deviceListState: 'IDLE' };
  view.rerender(<DeviceRecoveryPanel />);
  await waitFor(() => expect(mockRuntime.listDevices).toHaveBeenCalledTimes(2));

  view.rerender(<DeviceRecoveryPanel />);
  await waitFor(() => expect(mockRuntime.listDevices).toHaveBeenCalledTimes(2));
});
