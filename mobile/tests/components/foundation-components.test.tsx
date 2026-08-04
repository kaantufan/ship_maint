import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Text } from 'react-native';

import AssetsRoute from '@/app/(tabs)/assets';
import { AppScaffold } from '@/components/AppScaffold';
import { StateGallery } from '@/components/StateGallery';
import { WorkspacePreviewForm } from '@/components/WorkspacePreviewForm';
import i18n from '@/i18n';
import { useUIStore } from '@/store/uiStore';

beforeEach(async () => {
  await i18n.changeLanguage('en');
  useUIStore.setState({ themePreference: 'light' });
});

test('global chrome renders truthful unauthenticated defaults', () => {
  const view = render(
    <AppScaffold titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle">
      <Text>Test content</Text>
    </AppScaffold>
  );

  expect(within(view.getByTestId('facility-context')).getByText('No active facility')).toBeOnTheScreen();
  expect(within(view.getByTestId('identity-context')).getByText('Not signed in')).toBeOnTheScreen();
  expect(within(view.getByTestId('connection-context')).getByText('Connection unknown')).toBeOnTheScreen();
  expect(within(view.getByTestId('last-sync-context')).getByText('Never synced')).toBeOnTheScreen();
  expect(within(view.getByTestId('save-state-context')).getByText('No active record')).toBeOnTheScreen();
  expect(view.queryByText('Drydock 2')).toBeNull();
  expect(view.queryByText('Mara Chen · Technician')).toBeNull();
});

test('QR action is visibly and accessibly disabled until authorization exists', () => {
  const view = render(<AssetsRoute />);
  const qrAction = view.getByTestId('contextual-qr-action');

  expect(qrAction).toBeDisabled();
  expect(qrAction).toHaveTextContent('QR preview unavailable');
  expect(view.getByTestId('contextual-qr-explanation')).toHaveTextContent(
    'Camera and asset authorization arrive in Task 6.'
  );
});

test('state gallery actions are independent focus targets with observable local results', () => {
  const view = render(<StateGallery />);
  const card = view.getByTestId('state-card-conflict');
  const action = view.getByTestId('state-action-conflict');

  expect(card.props.accessible).not.toBe(true);
  expect(action).toBeEnabled();
  fireEvent.press(action);

  expect(view.getByTestId('state-feedback-conflict')).toHaveTextContent(
    'Preview updated locally. No server action occurred.'
  );
});

test('valid workspace submit produces a localized local-only result', async () => {
  const view = render(<WorkspacePreviewForm />);

  fireEvent.changeText(view.getByTestId('workspace-domain-input'), 'fleet.neryth.app');
  fireEvent.press(view.getByTestId('workspace-preview-submit'));

  await waitFor(() => {
    expect(view.getByTestId('workspace-preview-result')).toHaveTextContent(
      'fleet.neryth.app was validated locally. No connection was made.'
    );
  });
});
