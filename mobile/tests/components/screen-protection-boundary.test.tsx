import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { ScreenProtectionBoundary } from '@/components/ScreenProtectionBoundary';
import i18n from '@/i18n';
import { SCREEN_PROTECTION_ARM_TIMEOUT_MS, ScreenProtectionController } from '@/security/screenProtection';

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

test('requires an app restart after a terminal native rejection without offering a false retry', async () => {
  const preventScreenCaptureAsync = jest.fn(async () => {
    throw new Error('private native diagnostic');
  });
  const protection = new ScreenProtectionController({
    preventScreenCaptureAsync,
    enableAppSwitcherProtectionAsync: jest.fn(async () => undefined),
  }, 'android');
  const view = render(
    <ScreenProtectionBoundary protection={protection}>
      <Text>{'PRIVATE_RUNTIME'}</Text>
    </ScreenProtectionBoundary>,
  );

  await waitFor(() => expect(view.getByText('Screen protection unavailable')).toBeOnTheScreen());
  expect(view.queryByText('PRIVATE_RUNTIME')).toBeNull();
  expect(view.queryByText(/private native diagnostic/i)).toBeNull();
  expect(view.getByText(/close Neryth completely and reopen it/i)).toBeOnTheScreen();
  expect(view.queryByTestId('screen-protection-retry')).toBeNull();
  expect(preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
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

test('offers one bounded retry that observes the same pending native flight after a timeout', async () => {
  jest.useFakeTimers();
  try {
    let release!: () => void;
    const nativeGate = new Promise<void>((resolve) => { release = resolve; });
    const preventScreenCaptureAsync = jest.fn(async () => nativeGate);
    const protection = new ScreenProtectionController({
      preventScreenCaptureAsync,
      enableAppSwitcherProtectionAsync: jest.fn(async () => undefined),
    }, 'android');
    const view = render(
      <ScreenProtectionBoundary protection={protection}>
        <Text>{'PRIVATE_RUNTIME'}</Text>
      </ScreenProtectionBoundary>,
    );
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(SCREEN_PROTECTION_ARM_TIMEOUT_MS); });

    expect(view.getByText('Screen protection is taking longer than expected')).toBeOnTheScreen();
    fireEvent.press(view.getByTestId('screen-protection-retry'));
    expect(preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });

    expect(view.getByText('PRIVATE_RUNTIME')).toBeOnTheScreen();
    expect(preventScreenCaptureAsync).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
