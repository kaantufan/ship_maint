import { act, fireEvent, render } from '@testing-library/react-native';
import { Text } from 'react-native';

import {
  MobileApiError,
  MobileProtocolError,
  MobileTransportError,
} from '@/api/client';
import { FieldProjectionState } from '@/components/FieldProjectionState';
import {
  MAX_RETRY_AFTER_SECONDS,
  resolveCriticalScreenIssue,
} from '@/presentation/criticalScreenStates';
import '@/i18n';

test.each([
  [403, 'FACILITY_FORBIDDEN'],
] as const)('fails closed for HTTP %s without exposing backend copy', (status, code) => {
  const rawMessage = `private backend detail ${status}`;
  const view = render(
    <FieldProjectionState
      empty={false}
      error={new MobileApiError(status, code, rawMessage, null)}
      state={undefined}
      testID="critical-projection"
    >
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );

  const panel = view.getByTestId('critical-projection-permission-denied');
  expect(panel).toHaveProp('accessibilityLiveRegion', 'assertive');
  expect(panel).toHaveProp('accessibilityRole', 'alert');
  expect(view.queryByText(rawMessage)).toBeNull();
  expect(view.queryByText(code)).toBeNull();
  expect(view.queryByText('Must not render')).toBeNull();
});

test('classifies rate limiting with a bounded retry delay and polite announcement', () => {
  const error = new MobileApiError(429, 'RATE_LIMITED', 'private quota detail', '999999999');
  expect(resolveCriticalScreenIssue({ online: true, error })).toEqual({
    kind: 'RATE_LIMITED',
    retryable: true,
    retryAfterSeconds: MAX_RETRY_AFTER_SECONDS,
    announcement: 'polite',
    tone: 'warning',
  });

  const view = render(
    <FieldProjectionState
      empty={false}
      error={error}
      onRetry={jest.fn()}
      state={undefined}
      testID="critical-projection"
    >
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );
  const panel = view.getByTestId('critical-projection-rate-limited');
  expect(panel).toHaveProp('accessibilityLiveRegion', 'polite');
  expect(panel).toHaveProp('accessibilityRole', 'summary');
  expect(view.getByText(/3,600/)).toBeOnTheScreen();
  expect(view.queryByText('private quota detail')).toBeNull();
});

test('time-gates rate-limit retry until the normalized countdown reaches zero', () => {
  jest.useFakeTimers();
  const retry = jest.fn();
  try {
    const view = render(
      <FieldProjectionState
        empty={false}
        error={new MobileApiError(429, 'RATE_LIMITED', 'private quota detail', '2')}
        onRetry={retry}
        state={undefined}
        testID="countdown-projection"
      >
        <Text>Must not render</Text>
      </FieldProjectionState>,
    );
    expect(view.getByText(/2 seconds/)).toBeOnTheScreen();
    expect(view.getByRole('button')).toBeDisabled();
    fireEvent.press(view.getByRole('button'));
    expect(retry).not.toHaveBeenCalled();

    act(() => jest.advanceTimersByTime(1_000));
    expect(view.getByText(/1 second/)).toBeOnTheScreen();
    expect(view.getByRole('button')).toBeDisabled();

    act(() => jest.advanceTimersByTime(1_000));
    expect(view.getByText(/0 seconds/)).toBeOnTheScreen();
    expect(view.getByRole('button')).toBeEnabled();
    fireEvent.press(view.getByRole('button'));
    expect(retry).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test.each([500, 503] as const)('presents HTTP %s as a retryable server error without raw copy', (status) => {
  const rawMessage = `database shard ${status}`;
  const view = render(
    <FieldProjectionState
      empty={false}
      error={new MobileApiError(status, 'PRIVATE_SERVER_CODE', rawMessage, null)}
      onRetry={jest.fn()}
      state={undefined}
      testID="critical-projection"
    >
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );
  const panel = view.getByTestId('critical-projection-server-error');
  expect(panel).toHaveProp('accessibilityLiveRegion', 'assertive');
  expect(panel).toHaveProp('accessibilityRole', 'alert');
  expect(view.getByRole('button')).toBeOnTheScreen();
  expect(view.queryByText(rawMessage)).toBeNull();
  expect(view.queryByText('PRIVATE_SERVER_CODE')).toBeNull();
});

test.each([
  [false, 'offline-no-cache', 'polite'],
  [true, 'unavailable', 'assertive'],
] as const)('maps a transport failure with online=%s to %s', (online, suffix, announcement) => {
  const view = render(
    <FieldProjectionState
      empty={false}
      error={new MobileTransportError()}
      online={online}
      state={undefined}
      testID="critical-projection"
    >
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId(`critical-projection-${suffix}`)).toHaveProp(
    'accessibilityLiveRegion',
    announcement,
  );
  expect(view.queryByText('Mobile API transport is unavailable')).toBeNull();
  expect(view.queryByText('Must not render')).toBeNull();
});

test('keeps stale verified data for transport loss but hides it on auth or protocol failure', () => {
  const retry = jest.fn();
  const transport = render(
    <FieldProjectionState
      empty={false}
      error={new MobileTransportError()}
      onRetry={retry}
      online={false}
      state="STALE"
      testID="stale-projection"
    >
      <Text>Verified cached pump</Text>
    </FieldProjectionState>,
  );
  expect(transport.getByTestId('stale-projection-stale')).toBeOnTheScreen();
  expect(transport.getByText('Verified cached pump')).toBeOnTheScreen();
  fireEvent.press(transport.getByRole('button'));
  expect(retry).toHaveBeenCalledTimes(1);

  for (const error of [
    new MobileApiError(401, 'SIGN_IN_REQUIRED', 'private auth detail', null),
    new MobileProtocolError(),
  ]) {
    const terminal = render(
      <FieldProjectionState
        empty={false}
        error={error}
        state="STALE"
        testID="terminal-projection"
      >
        <Text>Must not survive</Text>
      </FieldProjectionState>,
    );
    expect(terminal.queryByText('Must not survive')).toBeNull();
  }
});

test('hides even fresh cached data before rendering a terminal authorization failure', () => {
  const rawMessage = 'private tenant authorization detail';
  const view = render(
    <FieldProjectionState
      empty={false}
      error={new MobileApiError(403, 'FACILITY_FORBIDDEN', rawMessage, null)}
      state="FRESH"
      testID="fresh-terminal"
    >
      <Text>Must be hidden immediately</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId('fresh-terminal-permission-denied')).toBeOnTheScreen();
  expect(view.queryByText('Must be hidden immediately')).toBeNull();
  expect(view.queryByText(rawMessage)).toBeNull();
});

test('presents 401 as localized sign-in required instead of facility permission denied', () => {
  const view = render(
    <FieldProjectionState
      empty={false}
      error={new MobileApiError(401, 'SIGN_IN_REQUIRED', 'private auth detail', null)}
      state="FRESH"
      testID="fresh-auth"
    >
      <Text>Must be hidden immediately</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId('fresh-auth-sign-in-required')).toBeOnTheScreen();
  expect(view.getByText('Sign in required')).toBeOnTheScreen();
  expect(view.queryByTestId('fresh-auth-permission-denied')).toBeNull();
  expect(view.queryByText('Must be hidden immediately')).toBeNull();
});
