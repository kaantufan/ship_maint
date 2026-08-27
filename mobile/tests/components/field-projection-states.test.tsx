import { render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { MobileApiError, MobileProtocolError, MobileTransportError } from '@/api/client';
import { FieldProjectionState } from '@/components/FieldProjectionState';
import '@/i18n';

test('renders stale data with an explicit warning instead of hiding the projection', () => {
  const view = render(
    <FieldProjectionState empty={false} state="STALE" testID="assets-projection">
      <Text>Cached pump</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId('assets-projection-stale')).toBeOnTheScreen();
  expect(view.getByText('Cached pump')).toBeOnTheScreen();
});

test('keeps stale data visible while a transport retry is pending', () => {
  const view = render(
    <FieldProjectionState
      empty={false}
      error={new MobileTransportError()}
      online={false}
      pending
      state="STALE"
      testID="assets-projection"
    >
      <Text>Cached pump</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId('assets-projection-stale')).toBeOnTheScreen();
  expect(view.getByText('Cached pump')).toBeOnTheScreen();
  expect(view.queryByTestId('assets-projection-loading')).toBeNull();
});

test.each([
  ['NONE', 'offline-no-cache'],
  ['FORBIDDEN', 'permission-denied'],
] as const)('renders %s as a terminal honest state', (state, suffix) => {
  const view = render(
    <FieldProjectionState empty={false} state={state} testID="field-projection">
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId(`field-projection-${suffix}`)).toBeOnTheScreen();
  expect(view.queryByText('Must not render')).toBeNull();
});

test('distinguishes a fresh empty projection from offline NONE', () => {
  const view = render(
    <FieldProjectionState empty state="FRESH" testID="requests-projection">
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId('requests-projection-empty')).toBeOnTheScreen();
  expect(view.queryByTestId('requests-projection-offline-no-cache')).toBeNull();
});

test.each([
  [new MobileApiError(401, 'SIGN_IN_REQUIRED', 'Sign in required', null), 'permission-denied'],
  [new MobileApiError(403, 'FORBIDDEN', 'Forbidden', null), 'permission-denied'],
  [new MobileProtocolError(), 'unavailable'],
  [new Error('schema rejected'), 'unavailable'],
] as const)('renders a truthful no-cache failure for %s', (error, suffix) => {
  const view = render(
    <FieldProjectionState empty={false} error={error} state={undefined} testID="field-projection">
      <Text>Must not render</Text>
    </FieldProjectionState>,
  );
  expect(view.getByTestId(`field-projection-${suffix}`)).toBeOnTheScreen();
  expect(view.queryByTestId('field-projection-error')).toBeNull();
  expect(view.queryByText('Must not render')).toBeNull();
});
