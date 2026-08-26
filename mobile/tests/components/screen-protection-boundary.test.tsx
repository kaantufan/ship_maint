import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { ScreenProtectionBoundary } from '@/components/ScreenProtectionBoundary';
import i18n from '@/i18n';

let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
const remove = jest.fn();

beforeEach(async () => {
  await i18n.changeLanguage('en');
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  onAppStateChange = undefined;
  remove.mockClear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    onAppStateChange = listener;
    return { remove } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => jest.restoreAllMocks());

test('withholds every child until native screen protection is armed', async () => {
  let release!: () => void;
  const arm = jest.fn(() => new Promise<void>((resolve) => { release = resolve; }));
  const view = render(
    <ScreenProtectionBoundary protection={{ arm }}>
      <Text>{'PRIVATE_RUNTIME'}</Text>
    </ScreenProtectionBoundary>,
  );

  await waitFor(() => expect(arm).toHaveBeenCalledTimes(1));
  expect(view.queryByText('PRIVATE_RUNTIME')).toBeNull();
  expect(view.getByText('Protecting this screen')).toBeOnTheScreen();

  await act(async () => { release(); });
  expect(view.getByText('PRIVATE_RUNTIME')).toBeOnTheScreen();
});

test('fails closed with reviewed localized copy and no raw native error', async () => {
  const arm = jest.fn(async () => { throw new Error('private native diagnostic'); });
  const view = render(
    <ScreenProtectionBoundary protection={{ arm }}>
      <Text>{'PRIVATE_RUNTIME'}</Text>
    </ScreenProtectionBoundary>,
  );

  await waitFor(() => expect(view.getByText('Screen protection unavailable')).toBeOnTheScreen());
  expect(view.queryByText('PRIVATE_RUNTIME')).toBeNull();
  expect(view.queryByText(/private native diagnostic/i)).toBeNull();
  expect(view.getByTestId('screen-protection-retry').props.disabled).not.toBe(true);
});

test('shields and hides the mounted tree in background until foreground rearm succeeds', async () => {
  let releaseRearm!: () => void;
  const rearmGate = new Promise<void>((resolve) => { releaseRearm = resolve; });
  const arm = jest.fn()
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async () => rearmGate);
  const view = render(
    <ScreenProtectionBoundary protection={{ arm }}>
      <Text>{'PRIVATE_RUNTIME'}</Text>
    </ScreenProtectionBoundary>,
  );
  await waitFor(() => expect(view.getByText('PRIVATE_RUNTIME')).toBeOnTheScreen());

  act(() => onAppStateChange?.('background'));
  const hiddenContent = view.UNSAFE_getByProps({ testID: 'screen-protection-content' });
  expect(hiddenContent.props.accessibilityElementsHidden).toBe(true);
  expect(hiddenContent.props.importantForAccessibility).toBe('no-hide-descendants');
  expect(view.UNSAFE_getByProps({ testID: 'screen-protection-shield' })).toBeTruthy();
  expect(view.queryByText('PRIVATE_RUNTIME')).toBeNull();

  act(() => onAppStateChange?.('active'));
  expect(arm).toHaveBeenCalledTimes(2);
  expect(view.UNSAFE_getByProps({ testID: 'screen-protection-shield' })).toBeTruthy();
  await act(async () => { releaseRearm(); });

  expect(view.UNSAFE_queryByProps({ testID: 'screen-protection-shield' })).toBeNull();
  expect(view.getByText('PRIVATE_RUNTIME')).toBeOnTheScreen();
  expect(view.getByTestId('screen-protection-content')).toHaveProp('accessibilityElementsHidden', false);
  expect(view.getByTestId('screen-protection-content')).toHaveProp('importantForAccessibility', 'auto');
});

test('offers one bounded retry action after a transient arm failure', async () => {
  const arm = jest.fn()
    .mockRejectedValueOnce(new Error('SCREEN_PROTECTION_UNAVAILABLE'))
    .mockResolvedValueOnce(undefined);
  const view = render(
    <ScreenProtectionBoundary protection={{ arm }}>
      <Text>{'PRIVATE_RUNTIME'}</Text>
    </ScreenProtectionBoundary>,
  );
  await waitFor(() => expect(view.getByTestId('screen-protection-retry')).toBeOnTheScreen());

  fireEvent.press(view.getByTestId('screen-protection-retry'));
  await waitFor(() => expect(view.getByText('PRIVATE_RUNTIME')).toBeOnTheScreen());
  expect(arm).toHaveBeenCalledTimes(2);
});
