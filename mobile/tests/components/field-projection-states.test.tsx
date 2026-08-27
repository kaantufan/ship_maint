import { render } from '@testing-library/react-native';
import { Text } from 'react-native';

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
