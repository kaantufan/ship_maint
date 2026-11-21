import { Text } from 'react-native';
import { Stack, Tabs } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { act } from '@testing-library/react-native';
import DevicesRoute from '@/app/(tabs)/more/devices';

jest.mock('expo-router', () => {
  Object.defineProperty(global.navigator, 'product', { value: 'ReactNative', configurable: true });
  return jest.requireActual('expo-router');
});

jest.mock('@/components/RuntimeScaffold', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return { RuntimeScaffold: ({ children, presentation }: { children: import('react').ReactNode; presentation?: string }) => React.createElement(Native.View, { testID: `scaffold-${presentation}` }, children) };
});
jest.mock('@/components/DeviceRecoveryPanel', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return { DeviceRecoveryPanel: ({ onBack }: { onBack?(): void }) => React.createElement(Native.Text,
    { testID: 'device-panel' }, onBack ? 'in-content-back' : 'native-header-back') };
});

test('the device screen lives in the account stack and leaves going back to the native header', async () => {
  const view = renderRouter({
    _layout: () => <Stack screenOptions={{ animation: 'none' }} />,
    '(tabs)/_layout': () => <Tabs backBehavior="history" screenOptions={{ headerShown: false }} />,
    '(tabs)/index': () => <Text testID="work-route">Work</Text>,
    '(tabs)/more/_layout': () => <Stack screenOptions={{ animation: 'none' }} />,
    '(tabs)/more/index': () => <Text testID="more-route">More</Text>,
    '(tabs)/more/devices': DevicesRoute,
  }, { initialUrl: '/more/devices' });
  await act(async () => {});
  expect(view.getByTestId('scaffold-stack')).toBeOnTheScreen();
  expect(view.getByTestId('device-panel')).toHaveTextContent('native-header-back');
});
