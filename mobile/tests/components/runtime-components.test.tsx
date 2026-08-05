import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { MobileSignIn } from '@/components/MobileSignIn';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import type { PrincipalVaultSession } from '@/db/vault';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';
import i18n from '@/i18n';

const mockRuntime = {
  signIn: jest.fn(async () => undefined),
  unlock: jest.fn(async () => ({
    database: {} as never,
    databaseName: 'opaque.db',
    vaultId: '10000000-0000-4000-8000-000000000001',
    scope: {
      companyId: '00000000-0000-4000-8000-000000000001',
      principalId: '00000000-0000-4000-8000-000000000002',
    },
    lock: jest.fn(async () => undefined),
  })),
  discardEvidence: jest.fn(),
  persistDraft: jest.fn(),
  protectPhoto: jest.fn(),
  queueWork: jest.fn(),
  lockVault: jest.fn(async (session: PrincipalVaultSession) => session.lock()),
};

let mockSnapshot: MobileRuntimeSnapshot;

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
  isDevelopmentPreviewEnabled: () => false,
}));

const signedOut = (): MobileRuntimeSnapshot => ({
  phase: 'SIGNED_OUT',
  online: true,
  principal: null,
  activeFacility: null,
  cachedWork: null,
  draft: null,
  lastSuccessfulSync: null,
  errorCode: null,
});

beforeEach(async () => {
  mockSnapshot = signedOut();
  jest.clearAllMocks();
  await i18n.changeLanguage('en');
});

test('production sign-in validates and submits workspace credentials without persisting them in UI state', async () => {
  const view = render(<MobileSignIn />);
  fireEvent.changeText(view.getByTestId('sign-in-workspace'), 'acme-fleet');
  fireEvent.changeText(view.getByTestId('sign-in-identifier'), 'tech@example.com');
  fireEvent.changeText(view.getByTestId('sign-in-password'), 'private-password');
  await act(async () => { fireEvent.press(view.getByTestId('sign-in-submit')); });
  await waitFor(() => expect(mockRuntime.signIn).toHaveBeenCalledWith({
    workspace: 'acme-fleet', identifier: 'tech@example.com', password: 'private-password',
  }));
});

test.each([
  ['ASSIGNED_WORK_UNAVAILABLE', 'assigned-work-unavailable', 'Assigned work unavailable'],
  ['READY', 'assigned-work-empty', 'Nothing assigned'],
] as const)('production My Work renders honest %s state after vault unlock', async (phase, testID, text) => {
  mockSnapshot = { ...signedOut(), phase };
  const view = render(<ProductionMyWork />);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByTestId(testID)).toBeOnTheScreen());
  expect(view.getByText(text)).toBeOnTheScreen();
  expect(view.queryByText('Inspect emergency bilge pump')).toBeNull();
});

test('production My Work clears the runtime vault when the protected route unmounts', async () => {
  mockSnapshot = { ...signedOut(), phase: 'READY' };
  const view = render(<ProductionMyWork />);
  fireEvent.press(view.getByTestId('secure-unlock-action'));
  await waitFor(() => expect(view.getByTestId('assigned-work-empty')).toBeOnTheScreen());
  const session = await mockRuntime.unlock.mock.results[0]!.value;
  view.unmount();
  await waitFor(() => expect(mockRuntime.lockVault).toHaveBeenCalledWith(session));
});
