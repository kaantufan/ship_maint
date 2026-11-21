import { Text } from 'react-native';
import { Stack } from 'expo-router';
import { act, renderRouter } from 'expo-router/testing-library';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TabLayout from '@/app/(tabs)/_layout';
import SignInRoute from '@/app/sign-in';
import '@/i18n';

// Exercise the native layout-effect path of the actual Expo Router navigators.
jest.mock('expo-router', () => {
  Object.defineProperty(global.navigator, 'product', { value: 'ReactNative', configurable: true });
  return jest.requireActual('expo-router');
});

const mockSnapshot = {
  phase: 'REAUTHENTICATION_REQUIRED',
  online: true,
  facilitySelection: { status: 'UNAVAILABLE' },
};
const mockRuntime = { signIn: jest.fn(), field: { context: () => ({ principal: null, facility: null }) } };
jest.mock('@/runtime/context', () => ({
  isDevelopmentPreviewEnabled: () => false,
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

beforeEach(() => {
  mockSnapshot.phase = 'REAUTHENTICATION_REQUIRED';
  jest.clearAllMocks();
  const error = console.error;
  jest.spyOn(console, 'error').mockImplementation((message: unknown, ...args: unknown[]) => {
    // Development React warns repeatedly; fail at the same boundary where the
    // native production renderer throws, rather than leaving Jest in a loop.
    if (typeof message === 'string' && message.includes('Maximum update depth exceeded')) {
      throw new Error('Maximum update depth exceeded');
    }
    error(message, ...args);
  });
});
afterEach(() => jest.restoreAllMocks());

// TabBadgeSync reads the inbox projection once the tab shell is unlocked.
const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });

function renderStartup(initialUrl: string) {
  return renderRouter({
    _layout: () => <QueryClientProvider client={queryClient}><Stack screenOptions={{ animation: 'none' }} /></QueryClientProvider>,
    'sign-in': SignInRoute,
    '(tabs)/_layout': TabLayout,
    '(tabs)/(home)/_layout': () => <Stack />,
    '(tabs)/(home)/index': () => <Text testID="private-work">Private work</Text>,
  }, { initialUrl });
}

test.each(['/', '/sign-in'])('startup requiring renewed authentication settles on the real sign-in route from %s without a redirect loop', async (initialUrl) => {
  const view = renderStartup(initialUrl);
  await act(async () => {});

  expect(view.getByTestId('production-sign-in')).toBeOnTheScreen();
  expect(view.queryByTestId('private-work')).toBeNull();
  expect(mockRuntime.signIn).not.toHaveBeenCalled();
});

test.each(['STARTING', 'SIGNED_OUT', 'AUTHENTICATING'].flatMap((phase) =>
  ['/', '/sign-in'].map((initialUrl) => [phase, initialUrl] as const),
))('the %s startup phase remains on sign-in from %s without exposing private tabs', async (phase, initialUrl) => {
  mockSnapshot.phase = phase;
  const view = renderStartup(initialUrl);
  await act(async () => {});
  expect(view.getByTestId('production-sign-in')).toBeOnTheScreen();
  expect(view.queryByTestId('private-work')).toBeNull();
  expect(mockRuntime.signIn).not.toHaveBeenCalled();
});

test('an authenticated READY startup still leaves sign-in and requires the real secure-unlock gate', async () => {
  mockSnapshot.phase = 'READY';
  const view = renderStartup('/sign-in');
  await act(async () => {});
  expect(view.getByTestId('secure-unlock-action')).toBeOnTheScreen();
  expect(view.queryByTestId('production-sign-in')).toBeNull();
  expect(view.queryByTestId('private-work')).toBeNull();
  expect(mockRuntime.signIn).not.toHaveBeenCalled();
});
