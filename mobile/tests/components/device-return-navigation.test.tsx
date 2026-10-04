import { Text } from 'react-native';
import { Stack, Tabs } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import DevicesRoute from '@/app/(tabs)/devices';

jest.mock('expo-router', () => {
  Object.defineProperty(global.navigator, 'product', { value: 'ReactNative', configurable: true });
  return jest.requireActual('expo-router');
});

jest.mock('@/components/RuntimeScaffold', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return { RuntimeScaffold: ({ children }: { children: import('react').ReactNode }) => React.createElement(Native.View, {}, children) };
});
jest.mock('@/components/DeviceRecoveryPanel', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return { DeviceRecoveryPanel: ({ onBack }: { onBack(): void }) => React.createElement(Native.Pressable,
    { testID: 'device-return', onPress: onBack }, React.createElement(Native.Text, {}, 'Back')) };
});

test('a restored device route returns to More without relying on discarded tab history', async () => {
  const view = renderRouter({
    _layout: () => <Stack screenOptions={{ animation: 'none' }} />,
    '(tabs)/_layout': () => <Tabs backBehavior="history" screenOptions={{ headerShown: false }} />,
    '(tabs)/index': () => <Text testID="work-route">Work</Text>,
    '(tabs)/more': () => <Text testID="more-route">More</Text>,
    '(tabs)/devices': DevicesRoute,
  }, { initialUrl: '/devices' });
  await act(async () => {});
  fireEvent.press(view.getByTestId('device-return'));
  await waitFor(() => expect(view.getByTestId('more-route')).toBeOnTheScreen());
});
