import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { Dimensions, Linking as NativeLinking, ScrollView, Share, StyleSheet, Text } from 'react-native';

import AssetsRoute from '@/app/(tabs)/assets';
import { AssetDetail } from '@/components/AssetsBoard';
import { MobileApiError, MobileProtocolError } from '@/api/client';
import { OperationalContext } from '@/components/OperationalContext';
import { AppScaffold } from '@/components/AppScaffold';
import { InboxBoard } from '@/components/InboxBoard';
import { MorePanel, MorePrivacySection, MoreSecuritySection } from '@/components/MorePanel';
import { RequestComposer } from '@/components/RequestComposer';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { StateGallery } from '@/components/StateGallery';
import { WorkspacePreviewForm } from '@/components/WorkspacePreviewForm';
import i18n from '@/i18n';
import {
  criticalityTranslationKey,
  recoveryActionTranslationKey,
  sectorTranslationKey,
  syncStateTranslationKey,
  workStatusTranslationKey,
} from '@/i18n/fieldLabels';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';
import { MobileFieldOperationsRuntime, type MobileFieldContext } from '@/runtime/fieldOperations';
import { useDeliveryStore } from '@/store/deliveryStore';
import { useUIStore } from '@/store/uiStore';
import * as developmentE2e from '@/e2e/developmentE2e';

const mockRouter = { push: jest.fn(), replace: jest.fn(), navigate: jest.fn() };
const mockAssetTransport = {
  searchAssets: jest.fn(async () => ({ assets: [] })),
  getAsset: jest.fn(),
  authorizeQr: jest.fn(),
  inbox: jest.fn(async () => ({ items: [] })),
  recoverSyncOperation: jest.fn(),
};
let mockFieldContext: MobileFieldContext;
let mockSnapshot: MobileRuntimeSnapshot;
// The switcher (and the app bar's facility tap) exist only when the user can pick between facilities.
let mockSecondFacility = false;
const mockRuntime = {
  field: new MobileFieldOperationsRuntime({
    getApi: () => mockAssetTransport as never,
    getContext: () => mockFieldContext,
  }),
  availableFacilities: jest.fn(() => mockFieldContext.facility
    ? [mockFieldContext.facility, ...(mockSecondFacility ? [{ ...mockFieldContext.facility, id: '00000000-0000-4000-8000-0000000000f2', name: 'Vessel B' }] : [])]
    : []),
  logout: jest.fn(async () => undefined),
  listUnsentWork: jest.fn(async (): Promise<readonly any[]> => []),
  requestAccountDeletion: jest.fn(async () => undefined),
  resumeOnline: jest.fn(async () => undefined),
  recoverSyncAttention: jest.fn(),
  syncRecoveryReceipts: jest.fn(async (): Promise<readonly any[]> => []),
  prepareSyncCorrection: jest.fn(async () => undefined),
  switchFacility: jest.fn(async (selectedFacilityId: string) => ({
    outcome: 'SWITCHED', previousFacilityId: facilityId, facilityId: selectedFacilityId, revision: 2,
  })),
  enableBiometrics: jest.fn(async () => undefined),
  disableBiometrics: jest.fn(async () => undefined),
  canConfigureBiometrics: jest.fn(() => true),
};

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
}));

jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
}));

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));

const companyId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const facilityId = '00000000-0000-4000-8000-000000000003';

function setAssetScope(role: NonNullable<MobileFieldContext['principal']>['role'], assetsRead: boolean) {
  const manifest = {
    protocolVersion: 2,
    schemaVersion: 1,
    companyId,
    facilityId,
    sector: 'MARITIME',
    capabilities: { 'maintenance.read': assetsRead, 'work-orders.read': true },
    terminology: {},
    authzVersion: 7,
    issuedAt: '2026-08-05T09:00:00.000Z',
  } as const;
  mockFieldContext = {
    online: true,
    phase: 'READY',
    accountAccessMode: 'FULL',
    accountAccessRevision: 'a'.repeat(64),
    authorizationRevision: 'wire-revision-a',
    writeAuthority: 'FULL',
    deviceId: '00000000-0000-4000-8000-000000000004',
    principal: { companyId, principalId, role, authzVersion: 7 },
    facility: { id: facilityId, name: 'Vessel A', manifest },
    killSwitches: {
      mobileAccessDisabled: false,
      offlineWritesDisabled: false,
      pushRegistrationDisabled: false,
      pushDeliveryDisabled: false,
      fieldOperationsDisabled: false,
      realtimeDisabled: false,
    },
  };
  mockSnapshot = {
    phase: 'READY',
    online: true,
    principal: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId,
      principalId,
      email: 'field@example.com',
      displayName: 'Field User',
      role,
      assignedFacilityIds: [facilityId],
      authzVersion: 7,
      issuedAt: '2026-08-05T09:00:00.000Z',
    },
    activeFacility: { id: facilityId, name: 'Vessel A', manifest },
    facilitySelection: {
      status: 'SELECTED', selectedFacilityId: facilityId, pendingFacilityId: null, revision: 1,
    },
  workItems: [], selectedWorkLocalId: null, workSelectionRevision: null,
  cachedWork: null,
    draft: null,
    draftOrigin: 'NONE',
    lastSuccessfulSync: null,
    errorCode: null,
    leaseState: 'NO_LEASE', leaseExpiresAt: null,
    devices: [], deviceListState: 'IDLE', deviceActionDeviceId: null,
    accountAccess: {
      state: 'ACTIVE', mode: 'FULL', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'a'.repeat(64),
    writeAuthority: 'FULL',
    biometricState: 'OFF',
    terminalWorkReceipt: null,
    privacyStatus: null,
    logout: null,
  };
}

function setReadOnlyAccess() {
  mockFieldContext = {
    ...mockFieldContext,
    accountAccessMode: 'READ_ONLY',
    accountAccessRevision: 'b'.repeat(64),
    writeAuthority: 'FROZEN',
  };
  mockSnapshot = {
    ...mockSnapshot,
    accountAccess: {
      state: 'READ_ONLY_GRACE', mode: 'READ_ONLY', checkoutEnabled: false,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' },
      support: { email: null, url: null },
    },
    accountAccessRevision: 'b'.repeat(64),
    writeAuthority: 'FROZEN',
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity, retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  useUIStore.setState({ themePreference: 'light', motionPreference: 'system', settingsErrorCode: null });
  mockSecondFacility = false;
  mockAssetTransport.searchAssets.mockClear();
  mockAssetTransport.getAsset.mockClear();
  mockAssetTransport.authorizeQr.mockClear();
  mockAssetTransport.inbox.mockReset().mockResolvedValue({ items: [] });
  mockAssetTransport.recoverSyncOperation.mockReset().mockResolvedValue({
    operationId: '00000000-0000-4000-8000-000000000012',
    action: 'CORRECT',
    outcome: 'CORRECTION_REQUIRED',
    state: 'CONFLICT',
    baseVersion: '7',
    availableAt: '2026-08-05T10:00:00.000Z',
    processedAt: '2026-08-05T10:00:00.000Z',
    terminal: false,
    replayed: false,
  });
  mockRuntime.logout.mockReset().mockResolvedValue(undefined);
  mockRuntime.listUnsentWork.mockReset().mockResolvedValue([]);
  mockRuntime.requestAccountDeletion.mockReset().mockResolvedValue(undefined);
  mockRuntime.resumeOnline.mockReset().mockResolvedValue(undefined);
  mockRuntime.recoverSyncAttention.mockReset().mockResolvedValue({
    operationId: '00000000-0000-4000-8000-000000000012',
    action: 'CORRECT', outcome: 'CORRECTION_REQUIRED', state: 'CONFLICT', baseVersion: '7',
    availableAt: '2026-08-05T10:00:00.000Z', processedAt: '2026-08-05T10:00:00.000Z',
    terminal: false, replayed: false,
  });
  mockRuntime.syncRecoveryReceipts.mockReset().mockResolvedValue([]);
  mockRuntime.prepareSyncCorrection.mockReset().mockResolvedValue(undefined);
  mockRuntime.switchFacility.mockReset().mockResolvedValue({
    outcome: 'UNCHANGED', previousFacilityId: facilityId, facilityId, revision: 1,
  });
  mockRuntime.enableBiometrics.mockReset().mockResolvedValue(undefined);
  mockRuntime.disableBiometrics.mockReset().mockResolvedValue(undefined);
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  mockRouter.navigate.mockClear();
  setAssetScope('TECHNICIAN', true);
});

test('global chrome hides operational context before authentication', () => {
  const view = render(
    <AppScaffold titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle">
      <Text>Test content</Text>
    </AppScaffold>
  );

  expect(view.queryByTestId('operational-context')).toBeNull();
  expect(view.getByText('Test content')).toBeOnTheScreen();
  expect(view.queryByText('Drydock 2')).toBeNull();
  expect(view.queryByText('Mara Chen · Technician')).toBeNull();
});

test.each([
  ['REQUESTER', true],
  ['TECHNICIAN', false],
] as const)('production assets fail closed for role/capability scope %s/%s', async (role, assetsRead) => {
  setAssetScope(role, assetsRead);
  const view = renderWithQuery(<AssetsRoute />);

  await waitFor(() => expect(view.getByTestId('assets-denied')).toBeOnTheScreen());
  expect(view.queryByTestId('contextual-qr-action')).toBeNull();
  expect(mockAssetTransport.searchAssets).not.toHaveBeenCalled();
});

test('authorized production assets expose contextual QR scanning without gallery fallback', async () => {
  const view = renderWithQuery(<AssetsRoute />);
  await waitFor(() => expect(view.getByTestId('assets-empty')).toBeOnTheScreen());
  expect(mockAssetTransport.searchAssets).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('contextual-qr-action')).toBeEnabled();

  fireEvent.press(view.getByTestId('contextual-qr-action'));
  await waitFor(() => expect(view.getByTestId('contextual-qr-scanner')).toBeOnTheScreen());
  expect(view.getByText('Place an authorized Neryth QR code inside the frame.')).toBeOnTheScreen();
});

test.each(['FACILITY', 'SYSTEM'] as const)(
  'a %s label scanned from Assets explains it needs an asset label and keeps the scanner open',
  async (target) => {
    const camera = jest.requireMock('expo-camera') as { CameraView: unknown };
    const originalCamera = camera.CameraView;
    let scan: (result: { data: string }) => void = () => undefined;
    const ScannerStub = (props: { onBarcodeScanned: typeof scan }) => { scan = props.onBarcodeScanned; return null; };
    ScannerStub.displayName = 'ScannerStub';
    camera.CameraView = ScannerStub;
    const assetId = '00000000-0000-4000-8000-000000000010';
    try {
      const view = renderWithQuery(<AssetsRoute />);
      await waitFor(() => expect(view.getByTestId('contextual-qr-action')).toBeEnabled());
      fireEvent.press(view.getByTestId('contextual-qr-action'));
      await waitFor(() => expect(view.getByTestId('contextual-qr-scanner')).toBeOnTheScreen());

      mockAssetTransport.authorizeQr.mockResolvedValueOnce({
        target, recordId: '00000000-0000-4000-8000-000000000011', displayName: 'Vessel A', authorized: true,
      });
      await act(async () => scan({ data: `https://app.neryth.test/scan/${target.toLowerCase()}/00000000-0000-4000-8000-000000000011` }));
      await waitFor(() => expect(view.getByText('This label is for a facility or system. Scan an asset label here.')).toBeOnTheScreen());
      expect(view.getByTestId('contextual-qr-scanner')).toBeOnTheScreen();
      expect(mockRouter.push).not.toHaveBeenCalled();

      // Cancelling and reopening starts clean rather than repeating the last message.
      fireEvent.press(view.getByTestId('qr-cancel'));
      fireEvent.press(view.getByTestId('contextual-qr-action'));
      await waitFor(() => expect(view.getByText('Place an authorized Neryth QR code inside the frame.')).toBeOnTheScreen());

      // The scanner is still live: an asset label opens the asset and closes the scanner.
      mockAssetTransport.authorizeQr.mockResolvedValueOnce({ target: 'ASSET', recordId: assetId, displayName: 'Bilge pump', authorized: true });
      await act(async () => scan({ data: `https://app.neryth.test/scan/asset/${assetId}` }));
      await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith({ pathname: '/(tabs)/assets/[recordId]', params: { recordId: assetId } }));
      expect(view.queryByTestId('contextual-qr-scanner')).toBeNull();
    } finally {
      camera.CameraView = originalCamera;
    }
  },
);

test('a QR camera permission that cannot be asked again offers Open Settings on iOS', async () => {
  const camera = jest.requireMock('expo-camera') as { useCameraPermissions: unknown };
  const original = camera.useCameraPermissions;
  camera.useCameraPermissions = () => [{ granted: false, canAskAgain: false, status: 'denied' }, jest.fn()];
  const openSettings = jest.spyOn(NativeLinking, 'openSettings').mockResolvedValue(undefined);
  try {
    const view = renderWithQuery(<AssetsRoute />);
    await waitFor(() => expect(view.getByTestId('contextual-qr-action')).toBeEnabled());
    fireEvent.press(view.getByTestId('contextual-qr-action'));
    await waitFor(() => expect(view.getByTestId('qr-permission-denied')).toBeOnTheScreen());
    expect(view.queryByTestId('qr-request-permission')).toBeNull();
    fireEvent.press(view.getByTestId('qr-open-settings'));
    expect(openSettings).toHaveBeenCalledTimes(1);
  } finally {
    camera.useCameraPermissions = original;
    openSettings.mockRestore();
  }
});

test('Account root groups settings into sections and opens security and privacy as sub-pages', () => {
  mockSecondFacility = true;
  const view = renderWithQuery(<MorePanel />);
  // Pinned Maestro anchors stay inline on the root.
  for (const testID of ['account-profile-card', 'sync-center', 'sync-now', 'facility-switcher', 'account-settings-card', 'device-recovery-guidance', 'sign-out']) {
    expect(view.getByTestId(testID)).toBeOnTheScreen();
  }
  expect(view.getByRole('radio', { name: 'Vessel A · Maritime' })).toBeOnTheScreen();
  // The security row says what it holds (biometrics and notifications), not just "biometric".
  expect(within(view.getByTestId('account-row-security')).getByText('Security & notifications')).toBeOnTheScreen();
  expect(within(view.getByTestId('device-recovery-guidance')).getByText('Unsynced work lives only on this device')).toBeOnTheScreen();
  expect(view.queryByTestId('arm-deletion')).toBeNull();
  expect(view.queryByTestId('subscription-details-card')).toBeNull();
  fireEvent.press(view.getByTestId('account-row-security'));
  fireEvent.press(view.getByTestId('account-row-privacy'));
  fireEvent.press(view.getByTestId('device-recovery-guidance'));
  expect(mockRouter.push.mock.calls.map(([path]) => path)).toEqual(['/(tabs)/more/security', '/(tabs)/more/privacy', '/(tabs)/more/devices']);
  view.unmount();
});

test('settings lay the locale choices out as a two-column grid on wide screens and one column on phones', () => {
  const original = Dimensions.get('window');
  const widthOf = (view: ReturnType<typeof renderWithQuery>) => StyleSheet.flatten(view.getByTestId('settings-locale-tr').props.style).width;
  try {
    Dimensions.set({ window: { ...original, width: 1024, height: 768, fontScale: 1 } });
    const wide = renderWithQuery(<MorePanel />);
    fireEvent.press(wide.getByTestId('settings-language-row'));
    expect(widthOf(wide)).toBe('50%');
    wide.unmount();
    Dimensions.set({ window: { ...original, width: 1024, height: 768, fontScale: 2 } });
    const large = renderWithQuery(<MorePanel />);
    fireEvent.press(large.getByTestId('settings-language-row'));
    expect(widthOf(large)).toBe('100%');
    large.unmount();
    Dimensions.set({ window: { ...original, width: 360, height: 800, fontScale: 1 } });
    const phone = renderWithQuery(<MorePanel />);
    fireEvent.press(phone.getByTestId('settings-language-row'));
    expect(widthOf(phone)).toBe('100%');
    phone.unmount();
  } finally {
    Dimensions.set({ window: original });
  }
});

test('asset detail shows a criticality chip and grouped system, part number and meter rows', async () => {
  mockAssetTransport.getAsset.mockResolvedValueOnce({
    id: '00000000-0000-4000-8000-000000000010',
    name: 'Bilge pump',
    description: 'Main bilge pump',
    lastMaintenanceDate: null,
    nextMaintenanceDate: null,
    partNumber: 'BP-1',
    criticality: 'HIGH',
    runningHoursEnabled: true,
    currentRunningHours: 1262,
    version: 1,
    updatedAt: null,
    system: { id: '00000000-0000-4000-8000-000000000011', name: 'Bilge' },
  } as never);
  const view = renderWithQuery(<AssetDetail assetId="00000000-0000-4000-8000-000000000010" />);
  await waitFor(() => expect(view.getByTestId('asset-detail')).toBeOnTheScreen());
  expect(within(view.getByTestId('asset-detail')).getByText('Criticality: High')).toBeOnTheScreen();
  expect(view.getByTestId('asset-system')).toHaveTextContent(/System:.*Bilge/);
  expect(view.getByTestId('asset-part-number')).toHaveTextContent(/Part number:.*BP-1/);
  // One format everywhere: no thousands separator (it reads as a decimal in other locales) and always the unit.
  expect(view.getByTestId('asset-meter')).toHaveTextContent(/Meter:\D*1262\D*h/);
  view.unmount();
});

test('the keyboard search key on the asset search field runs the search like the magnifier', async () => {
  mockAssetTransport.searchAssets.mockResolvedValue({ assets: [] } as never);
  const view = renderWithQuery(<AssetsRoute />);
  await waitFor(() => expect(mockAssetTransport.searchAssets).toHaveBeenCalled());
  mockAssetTransport.searchAssets.mockClear();
  fireEvent.changeText(view.getByLabelText('Search assets'), '  pump ');
  expect(mockAssetTransport.searchAssets).not.toHaveBeenCalled();
  fireEvent(view.getByLabelText('Search assets'), 'submitEditing');
  await waitFor(() => expect(mockAssetTransport.searchAssets).toHaveBeenCalledWith(expect.anything(), 'pump', 50, expect.anything()));
  view.unmount();
});

test('field cards localize known server enums and fail closed for unknown values', async () => {
  mockAssetTransport.searchAssets.mockResolvedValueOnce({ assets: [{
    id: '00000000-0000-4000-8000-000000000010',
    name: 'Bilge pump',
    partNumber: 'BP-1',
    criticality: 'CRITICAL',
    runningHoursEnabled: true,
    currentRunningHours: 123,
    version: 1,
    updatedAt: null,
    system: { id: '00000000-0000-4000-8000-000000000011', name: 'Bilge' },
  }] } as never);
  const view = renderWithQuery(<AssetsRoute />);
  await waitFor(() => expect(view.getByTestId('asset-00000000-0000-4000-8000-000000000010')).toBeOnTheScreen());
  expect(view.getByText('Criticality: Critical')).toBeOnTheScreen();
  expect(view.queryByText('CRITICAL')).toBeNull();
  expect(workStatusTranslationKey('FUTURE_STATUS')).toBe('field.status.unknown');
  expect(criticalityTranslationKey('FUTURE_CRITICALITY')).toBe('field.criticality.unknown');
  expect(syncStateTranslationKey('FUTURE_SYNC_STATE')).toBe('field.syncState.unknown');
  expect(sectorTranslationKey('FUTURE_SECTOR')).toBe('field.sectors.unknown');
  expect(recoveryActionTranslationKey('FUTURE_ACTION')).toBeNull();
});

test('runtime and facility settings show localized sectors and honest device recovery limits', () => {
  const runtimeView = render(
    <RuntimeScaffold titleKey="screens.workTitle" subtitleKey="screens.workSubtitle">
      <Text>Content</Text>
    </RuntimeScaffold>
  );
  expect(within(runtimeView.getByTestId('facility-context')).getByText('Vessel A')).toBeOnTheScreen();
  expect(within(runtimeView.getByTestId('facility-context')).getByText('Maritime')).toBeOnTheScreen();
  expect(runtimeView.queryByText('MARITIME')).toBeNull();
  runtimeView.unmount();

  mockSecondFacility = true;
  const more = renderWithQuery(<MorePanel />);
  expect(more.getByText('Vessel A · Maritime')).toBeOnTheScreen();
  expect(within(more.getByTestId('device-recovery-guidance')).getByText('Offline recovery limits')).toBeOnTheScreen();
  expect(within(more.getByTestId('device-recovery-guidance')).getByText(/only on this device/)).toBeOnTheScreen();
});

test('More renders only the reviewed profile fields and marks an offline snapshot as cached', () => {
  mockSnapshot = { ...mockSnapshot, online: false };
  mockFieldContext = { ...mockFieldContext, online: false };
  const view = renderWithQuery(<MorePanel />);
  const card = within(view.getByTestId('account-profile-card'));

  expect(card.getByText('Field User')).toBeOnTheScreen();
  expect(card.getByText('field@example.com')).toBeOnTheScreen();
  expect(card.getByText('Technician')).toBeOnTheScreen();
  expect(card.getByText('Vessel A')).toBeOnTheScreen();
  expect(card.getByText(/Offline cached identity details/)).toBeOnTheScreen();
  const serialized = JSON.stringify(view.toJSON());
  expect(serialized).not.toContain(companyId);
  expect(serialized).not.toContain(principalId);
  expect(serialized).not.toContain('TECHNICIAN');
  view.unmount();
});

test('reconnect-equivalent online presentation keeps issuedAt provenance without claiming latest authority', () => {
  mockSnapshot = {
    ...mockSnapshot,
    online: true,
    principal: { ...mockSnapshot.principal!, issuedAt: '2026-01-02T03:04:05.000Z' },
  };
  const view = renderWithQuery(<MorePanel />);
  const profile = within(view.getByTestId('account-profile-card'));

  expect(profile.getByTestId('account-profile-verified')).toBeOnTheScreen();
  expect(profile.queryByText(/latest|current/i)).toBeNull();
  expect(profile.queryByText(/offline cached/i)).toBeNull();
  view.unmount();
});

test.each([
  ['TRIAL', {
    state: 'TRIAL', mode: 'FULL', checkoutEnabled: false,
    dates: { trialStartedAt: '2026-08-01T00:00:00.000Z', trialEndsAt: '2026-08-31T00:00:00.000Z', readOnlyEndsAt: null },
    support: { email: null, url: null },
  }, ['subscription-trial-start', 'subscription-trial-end']],
  ['READ_ONLY_GRACE', {
    state: 'READ_ONLY_GRACE', mode: 'READ_ONLY', checkoutEnabled: false,
    dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' },
    support: { email: null, url: null },
  }, ['subscription-read-only-end']],
] as const)('More shows honest %s dates without commercial actions', (_state, accountAccess, dateTestIds) => {
  mockSnapshot = { ...mockSnapshot, accountAccess } as MobileRuntimeSnapshot;
  const view = renderWithQuery(<MorePrivacySection />);

  for (const testID of dateTestIds) expect(view.getByTestId(testID)).toBeOnTheScreen();
  const serialized = JSON.stringify(view.toJSON());
  expect(serialized).not.toMatch(/checkout|purchase|price|renewal|subscribe/i);
  view.unmount();
});

test('More opens the in-app privacy and account-deletion copies in the app language and has no terms link', async () => {
  const view = renderWithQuery(<MorePrivacySection />);
  expect(view.queryByTestId('open-terms')).toBeNull();
  for (const [testID, path] of [
    ['open-privacy', '/en/legal/app/privacy/'],
    ['open-account-deletion', '/en/legal/app/account-deletion/'],
  ] as const) {
    fireEvent.press(view.getByTestId(testID));
    await waitFor(() => expect(Linking.openURL).toHaveBeenLastCalledWith(`https://neryth.com${path}`));
  }
  view.unmount();

  await act(async () => { await i18n.changeLanguage('tr'); });
  const turkish = renderWithQuery(<MorePrivacySection />);
  fireEvent.press(turkish.getByTestId('open-account-deletion'));
  await waitFor(() => expect(Linking.openURL).toHaveBeenLastCalledWith('https://neryth.com/tr/legal/app/hesap-silme/'));
});

test('More deletion form requires the current password, clears secrets and fences double taps', async () => {
  let resolveRequest: (() => void) | undefined;
  mockRuntime.requestAccountDeletion.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
    resolveRequest = () => resolve(undefined);
  }));
  const view = renderWithQuery(<MorePrivacySection />);

  fireEvent.press(view.getByTestId('arm-deletion'));
  expect(view.getByTestId('confirm-deletion')).toBeDisabled();
  fireEvent.changeText(view.getByTestId('deletion-current-password'), 'private-password');
  fireEvent.changeText(view.getByTestId('deletion-reason'), '  leaving vessel  ');
  fireEvent.press(view.getByTestId('confirm-deletion'));
  fireEvent.press(view.getByTestId('confirm-deletion'));

  expect(mockRuntime.requestAccountDeletion).toHaveBeenCalledTimes(1);
  expect(mockRuntime.requestAccountDeletion).toHaveBeenCalledWith('private-password', 'leaving vessel');
  expect(view.getByTestId('deletion-current-password')).toHaveProp('value', '');
  expect(view.getByTestId('deletion-reason')).toHaveProp('value', '');
  expect(JSON.stringify(view.toJSON())).not.toContain('private-password');

  await act(async () => resolveRequest?.());
  await waitFor(() => expect(view.getByTestId('deletion-accepted')).toBeOnTheScreen());
  view.unmount();
});

test('More binds accessible 200-percent-safe theme and motion radios to durable settings', () => {
  const previous = useUIStore.getState();
  const setThemePreference = jest.fn((themePreference: 'system' | 'light' | 'dark') => {
    useUIStore.setState({ themePreference });
    return { ok: true, settings: { locale: 'en', themePreference, motionPreference: useUIStore.getState().motionPreference } } as const;
  });
  const setMotionPreference = jest.fn((motionPreference: 'system' | 'reduce') => {
    useUIStore.setState({ motionPreference });
    return { ok: true, settings: { locale: 'en', themePreference: useUIStore.getState().themePreference, motionPreference } } as const;
  });
  useUIStore.setState({ setThemePreference, setMotionPreference });
  let view: ReturnType<typeof renderWithQuery> | null = null;
  try {
    view = renderWithQuery(<MorePanel />);
    const dark = view.getByTestId('settings-theme-dark');
    const reduce = view.getByTestId('settings-motion-reduce');

    expect(StyleSheet.flatten(dark.props.style).minHeight).toBeGreaterThanOrEqual(48);
    expect(within(dark).getByText('Dark')).toHaveProp('maxFontSizeMultiplier', 2);
    fireEvent.press(dark);
    fireEvent.press(reduce);

    expect(setThemePreference).toHaveBeenCalledWith('dark');
    expect(setMotionPreference).toHaveBeenCalledWith('reduce');
    expect(view.getByTestId('settings-theme-dark').props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true, disabled: false }),
    );
    expect(view.getByTestId('settings-motion-reduce').props.accessibilityState).toEqual(
      expect.objectContaining({ checked: true, disabled: false }),
    );
  } finally {
    view?.unmount();
    act(() => {
      useUIStore.setState({
        setThemePreference: previous.setThemePreference,
        setMotionPreference: previous.setMotionPreference,
      });
    });
  }
});

test('More keeps requested theme and motion unpublished and alerts when either durable write fails', () => {
  const previous = useUIStore.getState();
  const failure = { ok: false, error: { code: 'SETTINGS_WRITE_FAILED', translationKey: 'field.more.actionFailed' } } as const;
  const setThemePreference = jest.fn(() => failure);
  const setMotionPreference = jest.fn(() => failure);
  useUIStore.setState({ setThemePreference, setMotionPreference });
  let view: ReturnType<typeof renderWithQuery> | null = null;
  try {
    view = renderWithQuery(<MorePanel />);
    fireEvent.press(view.getByTestId('settings-theme-dark'));
    expect(view.getByTestId('account-settings-error')).toHaveProp('accessibilityRole', 'alert');
    expect(useUIStore.getState().themePreference).toBe('light');

    fireEvent.press(view.getByTestId('settings-motion-reduce'));
    expect(view.getByTestId('account-settings-error')).toBeOnTheScreen();
    expect(useUIStore.getState().motionPreference).toBe('system');
    expect(setThemePreference).toHaveBeenCalledWith('dark');
    expect(setMotionPreference).toHaveBeenCalledWith('reduce');
  } finally {
    view?.unmount();
    act(() => {
      useUIStore.setState({
        setThemePreference: previous.setThemePreference,
        setMotionPreference: previous.setMotionPreference,
      });
    });
  }
});

test('More routes facility choices through the atomic switch receipt and fences double taps', async () => {
  mockSecondFacility = true;
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { gcTime: Infinity, retry: false } },
  });
  const panel = () => <QueryClientProvider client={client}><MorePanel /></QueryClientProvider>;
  const view = render(panel());
  await act(async () => {
    fireEvent.press(view.getByTestId(`facility-switch-option-${facilityId}`));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(mockRuntime.switchFacility).toHaveBeenCalledWith(facilityId));

  mockSnapshot = {
    ...mockSnapshot,
    facilitySelection: {
      status: 'SWITCHING', selectedFacilityId: facilityId, pendingFacilityId: facilityId, revision: 1,
    },
    writeAuthority: 'VERIFYING',
  };
  view.rerender(panel());
  expect(view.getByRole('radio', { name: 'Vessel A · Maritime' })).toBeDisabled();
  expect(view.getByTestId(`facility-switch-option-${facilityId}`)).toBeDisabled();
  view.unmount();
  client.clear();
});

test('More keeps biometrics opt-in and sends only localized prompt copy after an explicit action', async () => {
  mockSnapshot = { ...mockSnapshot, biometricState: 'OFF' } as MobileRuntimeSnapshot;
  const root = renderWithQuery(<MorePanel />);
  // The Account root only links to the security sub-page; the controls live there.
  expect(root.getByTestId('account-row-security')).toBeOnTheScreen();
  expect(root.queryByTestId('enable-biometrics')).toBeNull();
  root.unmount();
  const view = renderWithQuery(<MoreSecuritySection />);

  expect(mockRuntime.enableBiometrics).not.toHaveBeenCalled();
  expect(within(view.getByTestId('biometric-settings')).getByText('Biometric offline unlock')).toBeOnTheScreen();
  expect(view.getByTestId('enable-biometrics')).toBeEnabled();
  fireEvent.press(view.getByTestId('enable-biometrics'));

  await waitFor(() => expect(mockRuntime.enableBiometrics).toHaveBeenCalledWith({
    promptMessage: 'Unlock Neryth offline work',
    promptDescription: 'Confirm your identity to protect offline work on this device.',
    promptSubtitle: 'Neryth CMMS',
    cancelLabel: 'Cancel',
  }));
});

test('More presents invalidated biometrics without deleting or hiding read-only work', () => {
  setReadOnlyAccess();
  mockSnapshot = { ...mockSnapshot, biometricState: 'INVALIDATED' } as MobileRuntimeSnapshot;
  const view = renderWithQuery(<MoreSecuritySection />);

  expect(within(view.getByTestId('biometric-settings')).getByText(/Sign in with your password again/)).toBeOnTheScreen();
  expect(view.getByTestId('reenable-biometrics')).toBeEnabled();
  expect(view.queryByTestId('disable-biometrics')).toBeNull();
  view.unmount();
  const root = renderWithQuery(<MorePanel />);
  expect(within(root.getByTestId('account-row-security')).getByText('Needs action')).toBeOnTheScreen();
  expect(root.getByTestId('sign-out')).toBeEnabled();
});

test('More shows authoritative low-storage guidance and contains rejected actions', async () => {
  mockSnapshot = {
    ...mockSnapshot,
    draft: { status: 'LOCAL_DRAFT', evidence: { state: 'LOW_STORAGE' } } as never,
  };
  mockRuntime.resumeOnline.mockRejectedValueOnce(new Error('hostile native detail'));
  const view = renderWithQuery(<MorePanel />);
  expect(within(view.getByTestId('low-storage-guidance')).getByText('Low device storage')).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('sync-now'));
  await waitFor(() => expect(view.getByTestId('more-action-error')).toBeOnTheScreen());
  expect(view.getByTestId('more-action-error')).not.toHaveTextContent('hostile native detail');
});

test('sign-out distinguishes press-in from delivered press and records one successful logout in order', async () => {
  const enabled = jest.spyOn(developmentE2e, 'isDisposableMobileE2eEnabled').mockReturnValue(true);
  const diagnostic = jest.spyOn(developmentE2e, 'recordDevelopmentE2eSettingsDiagnostic').mockImplementation(() => undefined);
  const view = renderWithQuery(<MorePanel />);
  diagnostic.mockClear();
  fireEvent(view.getByTestId('sign-out'), 'pressIn');
  expect(diagnostic.mock.calls.map(([entry]) => (entry as { event: string }).event)).toEqual(['LOGOUT_PRESS_IN']);
  expect(mockRuntime.logout).not.toHaveBeenCalled();

  fireEvent.press(view.getByTestId('sign-out'));
  await waitFor(() => expect(diagnostic.mock.calls.map(([entry]) => (entry as { event: string }).event)).toEqual([
    'LOGOUT_PRESS_IN', 'LOGOUT_PRESS', 'LOGOUT_INVOKED', 'LOGOUT_RESOLVED',
  ]));
  expect(mockRuntime.logout).toHaveBeenCalledTimes(1);
  diagnostic.mockRestore();
  enabled.mockRestore();
  view.unmount();
});

test('sign-out rejection records a fixed event and preserves the existing action error', async () => {
  const enabled = jest.spyOn(developmentE2e, 'isDisposableMobileE2eEnabled').mockReturnValue(true);
  const diagnostic = jest.spyOn(developmentE2e, 'recordDevelopmentE2eSettingsDiagnostic').mockImplementation(() => undefined);
  mockRuntime.logout.mockRejectedValueOnce(new Error('private runtime detail'));
  const view = renderWithQuery(<MorePanel />);
  diagnostic.mockClear();
  fireEvent.press(view.getByTestId('sign-out'));
  await waitFor(() => expect(view.getByTestId('more-action-error')).toBeOnTheScreen());
  expect(diagnostic.mock.calls.map(([entry]) => (entry as { event: string }).event)).toEqual([
    'LOGOUT_PRESS', 'LOGOUT_INVOKED', 'LOGOUT_REJECTED',
  ]);
  expect(mockRuntime.logout).toHaveBeenCalledTimes(1);
  expect(view.getByTestId('more-action-error')).not.toHaveTextContent('private runtime detail');
  diagnostic.mockRestore();
  enabled.mockRestore();
  view.unmount();
});

test('sign-out with unsent work names the jobs and signs out only after an explicit confirmation', async () => {
  const unsent = (localId: string, title: string, reason: string) => ({
    localId, facilityId, workOrderId: null, title, assetName: null, status: 'QUEUED', reason,
    completedAt: null, checklist: [], meterValue: null, comment: '', evidenceCount: 1,
  });
  mockRuntime.logout.mockClear();
  mockRuntime.listUnsentWork.mockResolvedValue([
    unsent('local-a', 'Bilge pump check', 'WAITING'),
    unsent('local-b', 'Old frozen job', 'FROZEN'),
  ]);
  const view = renderWithQuery(<MorePanel />);
  fireEvent.press(view.getByTestId('sign-out'));
  await waitFor(() => expect(view.getByTestId('sign-out-unsent')).toBeOnTheScreen());
  expect(view.getByTestId('sign-out-unsent-body')).toHaveTextContent(/Bilge pump check/);
  expect(view.getByTestId('sign-out-unsent-body')).not.toHaveTextContent(/Old frozen job/);
  expect(mockRuntime.logout).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('sign-out-unsent-cancel'));
  await waitFor(() => expect(view.getByTestId('sign-out')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('sign-out'));
  await waitFor(() => expect(view.getByTestId('sign-out-confirm')).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('sign-out-confirm'));
  await waitFor(() => expect(mockRuntime.logout).toHaveBeenCalledTimes(1));
  // Frozen work cannot be lost by signing out, so it alone never asks.
  mockRuntime.listUnsentWork.mockResolvedValue([unsent('local-b', 'Old frozen job', 'FROZEN')]);
  view.unmount();
  const frozenOnly = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(within(frozenOnly.getByTestId('unsent-work')).getByText('Old frozen job')).toBeOnTheScreen());
  fireEvent.press(frozenOnly.getByTestId('sign-out'));
  await waitFor(() => expect(mockRuntime.logout).toHaveBeenCalledTimes(2));
  frozenOnly.unmount();
});

test('sign-out warns when unsent work cannot be checked, and sharing a frozen job asks first', async () => {
  mockRuntime.logout.mockClear();
  mockRuntime.listUnsentWork.mockRejectedValue(new Error('MOBILE_UNSENT_WORK_UNAVAILABLE'));
  const unchecked = renderWithQuery(<MorePanel />);
  fireEvent.press(unchecked.getByTestId('sign-out'));
  await waitFor(() => expect(unchecked.getByTestId('sign-out-unsent-body'))
    .toHaveTextContent(i18n.t('field.more.signOutCheckFailed')));
  expect(mockRuntime.logout).not.toHaveBeenCalled();
  unchecked.unmount();

  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
  mockRuntime.listUnsentWork.mockResolvedValue([
    {
      localId: 'local-f', facilityId, workOrderId: null, title: 'Frozen pump job', assetName: null, status: 'QUEUED',
      reason: 'FROZEN', completedAt: null, checklist: [], meterValue: null, comment: '', evidenceCount: 2,
    },
    {
      localId: 'local-w', facilityId, workOrderId: null, title: 'Still sending', assetName: null, status: 'QUEUED',
      reason: 'WAITING', completedAt: null, checklist: [], meterValue: null, comment: '', evidenceCount: 1,
    },
  ]);
  const view = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(view.getByTestId('unsent-work-share-local-f')).toBeOnTheScreen());
  // Work that can still be sent is never offered for sharing.
  expect(view.queryByTestId('unsent-work-share-local-w')).toBeNull();
  fireEvent.press(view.getByTestId('unsent-work-share-local-f'));
  await waitFor(() => expect(view.getByTestId('unsent-work-share-notice-local-f'))
    .toHaveTextContent(i18n.t('unsentWork.shareLeavesApp')));
  expect(share).not.toHaveBeenCalled();
  fireEvent.press(view.getByTestId('unsent-work-share-confirm-local-f'));
  await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({
    title: 'Frozen pump job', message: expect.stringContaining('Frozen pump job'),
  })));
  share.mockRestore();
  view.unmount();
});

test('delivery card reserves its needs-action row so a status flap never reflows the controls below it', () => {
  const view = renderWithQuery(<MoreSecuritySection />);
  const card = within(view.getByTestId('delivery-settings'));
  // Healthy: the row is laid out but hidden from the accessibility tree.
  expect(card.queryByText('Needs action')).toBeNull();
  expect(card.getAllByText('Needs action', { includeHiddenElements: true })).toHaveLength(1);
  act(() => { useDeliveryStore.getState().setRealtime('connecting', 'MOBILE_REALTIME_DISCONNECTED'); });
  // Failing: the real label takes the reserved slot instead of adding a second row.
  expect(card.getAllByText('Needs action', { includeHiddenElements: true })).toHaveLength(1);
  expect(card.getByText('Needs action')).toBeOnTheScreen();
  act(() => { useDeliveryStore.getState().reset(); });
  view.unmount();
});

test('throwing sign-out diagnostics cannot prevent logout delivery or alter rejection handling', async () => {
  const enabled = jest.spyOn(developmentE2e, 'isDisposableMobileE2eEnabled').mockReturnValue(true);
  const diagnostic = jest.spyOn(developmentE2e, 'recordDevelopmentE2eSettingsDiagnostic').mockImplementation(() => {
    throw new Error('private diagnostic failure');
  });
  mockRuntime.logout.mockRejectedValueOnce(new Error('private runtime detail'));
  const view = renderWithQuery(<MorePanel />);
  fireEvent.press(view.getByTestId('sign-out'));
  await waitFor(() => expect(view.getByTestId('more-action-error')).toBeOnTheScreen());
  expect(mockRuntime.logout).toHaveBeenCalledTimes(1);
  diagnostic.mockRestore();
  enabled.mockRestore();
  view.unmount();
});

test('sign-out diagnostics stay disabled outside disposable E2E while logout still runs', async () => {
  const enabled = jest.spyOn(developmentE2e, 'isDisposableMobileE2eEnabled').mockReturnValue(false);
  const diagnostic = jest.spyOn(developmentE2e, 'recordDevelopmentE2eSettingsDiagnostic').mockImplementation(() => undefined);
  const view = renderWithQuery(<MorePanel />);
  diagnostic.mockClear();
  fireEvent.press(view.getByTestId('sign-out'));
  await waitFor(() => expect(mockRuntime.logout).toHaveBeenCalledTimes(1));
  expect(diagnostic).not.toHaveBeenCalled();
  diagnostic.mockRestore();
  enabled.mockRestore();
  view.unmount();
});

test('Sync Center renders and filters every attention item with retry timing and recovered receipts', async () => {
  const attention = (suffix: number, state: 'RETRYABLE' | 'CONFLICT' | 'REJECTED' | 'QUARANTINED') => ({
    kind: 'SYNC_ATTENTION' as const,
    recordId: `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`,
    entityType: 'WorkOrder',
    entityId: `10000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`,
    state,
    baseVersion: '7',
    errorCode: 'PRIVATE_SERVER_DETAIL',
    retryAt: state === 'RETRYABLE' ? '2026-08-05T11:00:00.000Z' : null,
    updatedAt: '2026-08-05T10:00:00.000Z',
    allowedActions: state === 'RETRYABLE' ? ['RETRY', 'DEFER'] as const : ['OMIT'] as const,
  });
  const items = [
    attention(21, 'RETRYABLE'), attention(22, 'CONFLICT'),
    attention(23, 'REJECTED'), attention(24, 'QUARANTINED'),
  ];
  mockAssetTransport.inbox.mockResolvedValue({ items } as never);
  const receiptResponse = {
    operationId: items[0]!.recordId,
    action: 'RETRY', outcome: 'REQUEUED', state: 'RETRYABLE', baseVersion: '7',
    availableAt: '2026-08-05T10:00:00.000Z', processedAt: '2026-08-05T10:00:00.000Z',
    terminal: false, replayed: false,
  } as const;
  const durableReceipts: any[] = [];
  mockRuntime.recoverSyncAttention.mockImplementationOnce(async () => {
    durableReceipts.push({
      receiptHash: 'a'.repeat(64), requestHash: 'b'.repeat(64), responseHash: 'c'.repeat(64),
      receivedAt: '2026-08-05T10:00:01.000Z', response: receiptResponse,
    });
    return receiptResponse;
  });
  mockRuntime.syncRecoveryReceipts.mockImplementation(async () => [...durableReceipts]);

  const view = renderWithQuery(<MorePanel />);
  for (const item of items) {
    await waitFor(() => expect(view.getByTestId(`sync-attention-${item.recordId}`)).toBeOnTheScreen());
  }
  expect(view.getByTestId(`sync-attention-retry-at-${items[0]!.recordId}`)).toHaveTextContent(/Retry after/);
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_SERVER_DETAIL');

  fireEvent.press(view.getByTestId('sync-filter-review-conflict'));
  expect(view.getByTestId(`sync-attention-${items[1]!.recordId}`)).toBeOnTheScreen();
  expect(view.queryByTestId(`sync-attention-${items[0]!.recordId}`)).toBeNull();

  fireEvent.press(view.getByTestId('sync-filter-all'));
  fireEvent.press(view.getByTestId(`recovery-${items[0]!.recordId}-retry-local`));
  await waitFor(() => expect(view.getByTestId(`sync-receipt-${'a'.repeat(64)}`)).toBeOnTheScreen());
  fireEvent.press(view.getByTestId('sync-filter-recovered'));
  expect(view.getByTestId(`sync-receipt-${'a'.repeat(64)}`)).toBeOnTheScreen();
  expect(view.queryByTestId(`sync-attention-${items[1]!.recordId}`)).toBeNull();
  view.unmount();

  durableReceipts.push({
    receiptHash: 'd'.repeat(64), requestHash: 'e'.repeat(64), responseHash: 'f'.repeat(64),
    receivedAt: '2026-08-05T10:01:01.000Z',
    response: { ...receiptResponse, processedAt: '2026-08-05T10:01:00.000Z' },
  });
  const remounted = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(remounted.getByTestId(`sync-receipt-${'a'.repeat(64)}`)).toBeOnTheScreen());
  expect(remounted.getByTestId(`sync-receipt-${'d'.repeat(64)}`)).toBeOnTheScreen();
  remounted.unmount();
});

test('Sync Center fails closed with localized copy when durable recovery history is corrupt', async () => {
  mockRuntime.syncRecoveryReceipts.mockRejectedValueOnce(new Error('PRIVATE_SQLITE_CORRUPTION_DETAIL'));
  const view = renderWithQuery(<MorePanel />);

  await waitFor(() => expect(view.getByTestId('sync-recovery-history-error')).toBeOnTheScreen());
  expect(view.getByTestId('sync-recovery-history-error')).toHaveTextContent(
    'The action could not be completed. No local data was silently removed.',
  );
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_SQLITE_CORRUPTION_DETAIL');
});

test('More waits for the real inbox query before reporting an empty sync queue', async () => {
  let resolveInbox!: (value: { items: [] }) => void;
  const pending = new Promise<{ items: [] }>((resolve) => { resolveInbox = resolve; });
  mockAssetTransport.inbox.mockImplementationOnce(() => pending);
  const view = renderWithQuery(<MorePanel />);
  try {
    expect(view.queryByTestId('sync-center-empty')).toBeNull();
    await waitFor(() => expect(view.getByTestId('sync-inbox-loading')).toBeOnTheScreen());
    await act(async () => { resolveInbox({ items: [] }); });
    await waitFor(() => expect(view.getByTestId('sync-center-empty')).toBeOnTheScreen());
  } finally {
    await act(async () => { resolveInbox({ items: [] }); });
    view.unmount();
  }
});

test('More waits for durable recovery history before reporting an empty sync queue', async () => {
  let resolveHistory!: (value: readonly never[]) => void;
  const pending = new Promise<readonly never[]>((resolve) => { resolveHistory = resolve; });
  mockRuntime.syncRecoveryReceipts.mockImplementationOnce(() => pending);
  const view = renderWithQuery(<MorePanel />);
  try {
    expect(view.queryByTestId('sync-center-empty')).toBeNull();
    await waitFor(() => expect(view.getByTestId('sync-recovery-history-loading')).toBeOnTheScreen());
    await act(async () => { resolveHistory([]); });
    await waitFor(() => expect(view.getByTestId('sync-center-empty')).toBeOnTheScreen());
  } finally {
    await act(async () => { resolveHistory([]); });
    view.unmount();
  }
});

test('More presents disabled queries as unknown instead of an empty queue or permanent loading', () => {
  mockFieldContext = { ...mockFieldContext, facility: null };
  mockSnapshot = { ...mockSnapshot, activeFacility: null };
  const view = renderWithQuery(<MorePanel />);
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(view.queryByTestId('sync-inbox-loading')).toBeNull();
  expect(view.getByTestId('sync-inbox-unavailable')).toBeOnTheScreen();
  expect(view.getByTestId('sync-recovery-history-unknown')).toBeOnTheScreen();
  expect(mockAssetTransport.inbox).not.toHaveBeenCalled();
  expect(mockRuntime.syncRecoveryReceipts).not.toHaveBeenCalled();
});

test.each([
  [new MobileProtocolError(), 'unavailable'],
  [new MobileApiError(403, 'PRIVATE_DENIAL', 'PRIVATE_DENIAL_DETAIL', null), 'permission-denied'],
] as const)('More preserves query failure %s instead of reporting a verified empty queue', async (error, suffix) => {
  mockAssetTransport.inbox.mockRejectedValueOnce(error);
  const view = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(view.getByTestId(`sync-inbox-${suffix}`)).toBeOnTheScreen());
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_DENIAL');
});

test('More keeps an offline inbox without cache distinct from a verified empty queue', async () => {
  mockFieldContext = { ...mockFieldContext, phase: 'OFFLINE_READY', online: false };
  mockSnapshot = { ...mockSnapshot, phase: 'OFFLINE_READY', online: false };
  const view = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(view.getByTestId('sync-inbox-offline-no-cache')).toBeOnTheScreen());
  expect(view.queryByTestId('sync-center-empty')).toBeNull();
  expect(mockAssetTransport.inbox).not.toHaveBeenCalled();
});

test('More inbox retry only refetches the read query and never starts sync or recovery', async () => {
  mockAssetTransport.inbox.mockRejectedValueOnce(new MobileApiError(503, 'PRIVATE_SERVER', 'PRIVATE_SERVER_DETAIL', null));
  const view = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(view.getByTestId('sync-inbox-server-error')).toBeOnTheScreen());
  expect(JSON.stringify(view.toJSON())).not.toContain('PRIVATE_SERVER');
  fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(view.getByTestId('sync-center-empty')).toBeOnTheScreen());
  expect(mockAssetTransport.inbox).toHaveBeenCalledTimes(2);
  expect(mockRuntime.resumeOnline).not.toHaveBeenCalled();
  expect(mockRuntime.recoverSyncAttention).not.toHaveBeenCalled();
});

test('read-only access keeps review and self-service available while every owned mutation control is fenced', async () => {
  setReadOnlyAccess();
  mockAssetTransport.inbox.mockResolvedValueOnce({ items: [{
    kind: 'SYNC_ATTENTION',
    recordId: '00000000-0000-4000-8000-000000000012',
    entityType: 'WorkOrder',
    entityId: '00000000-0000-4000-8000-000000000013',
    state: 'CONFLICT',
    baseVersion: '7',
    errorCode: 'SECRET_INTERNAL_SYNC_CODE',
    retryAt: null,
    updatedAt: null,
    allowedActions: ['CORRECT', 'OMIT'],
  }] } as never);

  const request = renderWithQuery(<RequestComposer />);
  expect(request.getByTestId('request-read-only')).toBeOnTheScreen();
  expect(request.queryByTestId('request-submit')).toBeNull();
  expect(request.queryByTestId('request-title')).toBeNull();
  request.unmount();

  const more = renderWithQuery(<MorePanel />);
  await waitFor(() => expect(more.getByTestId('sync-attention-state-00000000-0000-4000-8000-000000000012')).toBeOnTheScreen());
  expect(more.getByTestId('sync-now')).toBeDisabled();
  expect(more.queryByTestId('recovery-00000000-0000-4000-8000-000000000012-correct-local')).toBeNull();
  expect(more.getByTestId('sign-out')).toBeEnabled();
  expect(JSON.stringify(more.toJSON())).not.toContain('SECRET_INTERNAL_SYNC_CODE');
  more.unmount();
  const security = renderWithQuery(<MoreSecuritySection />);
  expect(security.getByTestId('enable-push')).toBeDisabled();
  security.unmount();
  const privacy = renderWithQuery(<MorePrivacySection />);
  expect(privacy.getByTestId('arm-deletion')).toBeEnabled();
});

test('Inbox hides raw sync errors and localizes recovery actions and states', async () => {
  mockAssetTransport.inbox.mockResolvedValueOnce({ items: [{
    kind: 'SYNC_ATTENTION',
    recordId: '00000000-0000-4000-8000-000000000012',
    entityType: 'WorkOrder',
    entityId: '00000000-0000-4000-8000-000000000013',
    state: 'CONFLICT',
    baseVersion: '7',
    errorCode: 'SECRET_INTERNAL_SYNC_CODE',
    retryAt: null,
    updatedAt: null,
    allowedActions: ['CORRECT', 'OMIT'],
  }] } as never);
  const view = renderWithQuery(<InboxBoard />);
  const card = await waitFor(() => view.getByTestId('inbox-00000000-0000-4000-8000-000000000012'));
  expect(within(card).getByText('This device operation needs review before it can continue syncing.')).toBeOnTheScreen();
  expect(within(card).getByText('Review required')).toBeOnTheScreen();
  expect(within(card).getByText('Correct local change')).toBeOnTheScreen();
  expect(within(card).getByText('Omit local change')).toBeOnTheScreen();
  expect(card).not.toHaveTextContent('SECRET_INTERNAL_SYNC_CODE');
  expect(card).not.toHaveTextContent('CORRECT');
  expect(card).not.toHaveTextContent('OMIT');
  expect(card).not.toHaveTextContent('CONFLICT');
  await act(async () => {
    fireEvent.press(view.getByTestId('recovery-00000000-0000-4000-8000-000000000012-correct-local'));
  });
  await waitFor(() => expect(mockRuntime.recoverSyncAttention).toHaveBeenCalledWith(
    expect.objectContaining({
      recordId: '00000000-0000-4000-8000-000000000012',
      state: 'CONFLICT',
      baseVersion: '7',
    }),
    'CORRECT',
  ));
  await waitFor(() => expect(mockRuntime.prepareSyncCorrection).toHaveBeenCalledWith(
    '00000000-0000-4000-8000-000000000012',
    'CONFLICT',
  ));
  expect(mockRouter.navigate).toHaveBeenCalledWith('/(tabs)');
});

test('Notifications split action-needed sync items from recently updated work and open work rows', async () => {
  const workId = '00000000-0000-4000-8000-000000000020';
  mockAssetTransport.inbox.mockResolvedValueOnce({ items: [
    { kind: 'WORK_ORDER', recordId: workId, title: 'Inspect pump', state: 'IN_PROGRESS', priority: 'HIGH',
      updatedAt: '2026-08-05T10:00:00.000Z', allowedActions: ['OPEN'] },
    { kind: 'SYNC_ATTENTION', recordId: '00000000-0000-4000-8000-000000000021', entityType: 'WorkOrder',
      entityId: '00000000-0000-4000-8000-000000000022', state: 'RETRYABLE', baseVersion: '7',
      errorCode: 'X', retryAt: null, updatedAt: null, allowedActions: [] },
  ] } as never);
  const view = renderWithQuery(<InboxBoard />);
  const attention = await waitFor(() => view.getByTestId('inbox-action-needed'));
  expect(within(attention).getByText('Action needed')).toBeOnTheScreen();
  expect(within(attention).getByTestId('inbox-00000000-0000-4000-8000-000000000021')).toBeOnTheScreen();
  const recent = view.getByTestId('inbox-recent');
  expect(within(recent).getByText('Recently updated')).toBeOnTheScreen();
  expect(within(recent).queryByTestId('inbox-00000000-0000-4000-8000-000000000021')).toBeNull();
  fireEvent.press(within(recent).getByTestId(`inbox-${workId}`));
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: '/(tabs)/inbox/[recordId]', params: { recordId: workId, kind: 'WORK_ORDER' },
  });
});

test('Inbox delegates ambiguous remount recovery to the durable runtime coordinator', async () => {
  const operationId = '00000000-0000-4000-8000-000000000014';
  const inboxResponse = { items: [{
    kind: 'SYNC_ATTENTION',
    recordId: operationId,
    entityType: 'WorkOrder',
    entityId: '00000000-0000-4000-8000-000000000015',
    state: 'RETRYABLE',
    baseVersion: '7',
    errorCode: 'MOBILE_ATTACHMENT_NOT_CLEARED',
    retryAt: '2026-08-05T10:00:00.000Z',
    updatedAt: null,
    allowedActions: ['RETRY', 'DEFER'],
  }] } as never;
  mockAssetTransport.inbox.mockResolvedValue(inboxResponse);
  mockRuntime.recoverSyncAttention
    .mockRejectedValueOnce(new Error('ambiguous transport loss'))
    .mockResolvedValueOnce({
      operationId, action: 'DEFER', outcome: 'DEFERRED', state: 'RETRYABLE', baseVersion: '7',
      availableAt: '2026-08-06T10:00:00.000Z', processedAt: '2026-08-05T10:00:00.000Z',
      terminal: false, replayed: true,
    });
  const view = renderWithQuery(<InboxBoard />);
  const action = await waitFor(() => view.getByTestId(`recovery-${operationId}-defer-local`));

  await act(async () => { fireEvent.press(action); });
  await waitFor(() => expect(view.getByTestId(`recovery-${operationId}-error`)).toBeOnTheScreen());
  view.unmount();
  const remounted = renderWithQuery(<InboxBoard />);
  const remountedAction = await waitFor(() => remounted.getByTestId(`recovery-${operationId}-defer-local`));
  await act(async () => { fireEvent.press(remountedAction); });
  await waitFor(() => expect(mockRuntime.recoverSyncAttention).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mockRuntime.resumeOnline).toHaveBeenCalledTimes(1));

  expect(mockRuntime.recoverSyncAttention.mock.calls[1])
    .toEqual(mockRuntime.recoverSyncAttention.mock.calls[0]);
  expect(mockRuntime.recoverSyncAttention.mock.calls[1]).toEqual([
    expect.objectContaining({ recordId: operationId, state: 'RETRYABLE', baseVersion: '7' }),
    'DEFER',
  ]);
  remounted.unmount();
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


test('app bar keeps identity, role and one sync pill visible without a details toggle', async () => {
  const onSyncPress = jest.fn();
  const onFacilityPress = jest.fn();
  const view = render(<OperationalContext
    context={{
      facilityName: 'Facility A', sectorName: 'Maritime', identityName: 'Technician A', connection: 'offline',
      lastSuccessfulSync: null, saveState: 'pending',
    }}
    onFacilityPress={onFacilityPress}
    onSyncPress={onSyncPress}
    roleName="Technician"
  />);
  expect(within(view.getByTestId('facility-context')).getByText('Facility A')).toBeOnTheScreen();
  expect(within(view.getByTestId('facility-context')).getByText('Maritime')).toBeOnTheScreen();
  // The avatar shows the initials; the full identity (name and role) is its accessible name.
  expect(view.getByTestId('identity-context')).toHaveProp('accessibilityLabel', 'Signed in: Technician A · Technician');
  expect(within(view.getByTestId('identity-context')).getByText('TA', { includeHiddenElements: true })).toBeTruthy();
  expect(view.getByTestId('connection-context')).toBeOnTheScreen();
  expect(within(view.getByTestId('last-sync-context')).getByText('Offline · waiting to send')).toBeOnTheScreen();
  expect(view.getByTestId('save-state-context')).toBeOnTheScreen();
  expect(view.queryByTestId('operational-context-details-toggle')).toBeNull();
  fireEvent.press(view.getByTestId('sync-pill'));
  expect(onSyncPress).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByTestId('facility-context'));
  expect(onFacilityPress).toHaveBeenCalledTimes(1);
});

const syncedToday = { facilityName: 'Facility A', identityName: 'Technician A', connection: 'online' as const, lastSuccessfulSync: new Date().toISOString(), saveState: 'saved' as const };

test('on a narrow screen a sync from today shows the time alone in the pill while the accessibility label stays the full sentence', () => {
  const original = Dimensions.get('window');
  try {
    Dimensions.set({ window: { ...original, width: 360, height: 800, fontScale: 1 } });
    const view = render(<OperationalContext context={syncedToday} />);
    const pill = view.getByTestId('last-sync-context');
    expect(within(pill).getByText(/^\d{1,2}:\d{2}/)).toBeOnTheScreen();
    expect(within(pill).queryByText(/Last updated/)).toBeNull();
    expect(pill).toHaveProp('accessibilityLabel', expect.stringMatching(/^Last updated \d{1,2}:\d{2}/));
  } finally {
    Dimensions.set({ window: original });
  }
});

test('drops to the bare time when a save or record status shares the row, so the bar stays on one line', () => {
  const view = render(<OperationalContext context={syncedToday} />);
  expect(within(view.getByTestId('last-sync-context')).getByText(/^\d{1,2}:\d{2}( [AP]M)?$/)).toBeOnTheScreen();
});

test('when the width allows, the pill says what the time is instead of showing a bare clock', () => {
  const original = Dimensions.get('window');
  try {
    Dimensions.set({ window: { ...original, width: 430, height: 900, fontScale: 1 } });
    const view = render(<OperationalContext context={{ ...syncedToday, saveState: null }} />);
    expect(within(view.getByTestId('last-sync-context')).getByText(/^Last updated \d{1,2}:\d{2}/)).toBeOnTheScreen();
  } finally {
    Dimensions.set({ window: original });
  }
});

test('the app bar facility capsule is a tappable switcher only when there is more than one facility', () => {
  const bar = () => render(<RuntimeScaffold titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle"><Text>Content</Text></RuntimeScaffold>);
  const single = bar();
  expect(single.getByTestId('facility-context')).not.toHaveProp('accessibilityHint');
  fireEvent.press(single.getByTestId('facility-context'));
  expect(mockRouter.navigate).not.toHaveBeenCalled();
  single.unmount();

  mockSecondFacility = true;
  const several = bar();
  expect(several.getByTestId('facility-context')).toHaveProp('accessibilityHint', 'Change facility');
  fireEvent.press(several.getByTestId('facility-context'));
  expect(mockRouter.navigate).toHaveBeenCalledWith('/(tabs)/more');
  several.unmount();
});

test('Account hides the facility switcher when the user has a single facility', () => {
  const view = renderWithQuery(<MorePanel />);
  expect(view.queryByTestId('facility-switcher')).toBeNull();
  expect(view.getByTestId('account-settings-card')).toBeOnTheScreen();
  view.unmount();
});

test('Account shows the language as one row with the current language and opens the choices on demand', () => {
  const view = renderWithQuery(<MorePanel />);
  expect(within(view.getByTestId('settings-language-row')).getByText('English')).toBeOnTheScreen();
  expect(view.queryByTestId('settings-locale-tr')).toBeNull();
  fireEvent.press(view.getByTestId('settings-language-row'));
  expect(view.getByTestId('settings-locale-tr')).toBeOnTheScreen();
  view.unmount();
});

test('asset detail offers to report a problem for this asset and carries the asset into the request composer', async () => {
  const assetId = '00000000-0000-4000-8000-000000000010';
  const asset = {
    id: assetId, name: 'Bilge pump', description: null, lastMaintenanceDate: null, nextMaintenanceDate: null,
    partNumber: null, criticality: 'HIGH', runningHoursEnabled: false, currentRunningHours: 0, version: 1, updatedAt: null,
    system: { id: '00000000-0000-4000-8000-000000000011', name: 'Bilge' },
  };
  mockAssetTransport.getAsset.mockResolvedValueOnce(asset as never);
  const view = renderWithQuery(<AssetDetail assetId={assetId} />);
  await waitFor(() => expect(view.getByTestId('asset-create-request')).toBeOnTheScreen());
  expect(within(view.getByTestId('asset-create-request')).getByText('Create a request for this asset')).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('asset-create-request'));
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: '/(tabs)/(home)/request/new', params: { assetId, assetName: 'Bilge pump' },
  });
  view.unmount();

  setAssetScope('VIEWER', true);
  mockAssetTransport.getAsset.mockResolvedValueOnce(asset as never);
  const viewer = renderWithQuery(<AssetDetail assetId={assetId} />);
  await waitFor(() => expect(viewer.getByTestId('asset-detail')).toBeOnTheScreen());
  expect(viewer.queryByTestId('asset-create-request')).toBeNull();
  viewer.unmount();
});

test('Notifications show no banner until the push permission has been read, then offer Open Settings for a denied permission', async () => {
  const openSettings = jest.spyOn(NativeLinking, 'openSettings').mockResolvedValue(undefined);
  const view = renderWithQuery(<InboxBoard />);
  expect(view.queryByTestId('inbox-push-banner')).toBeNull();
  act(() => { useDeliveryStore.getState().setPush('needsAction', 'MOBILE_PUSH_PERMISSION_DENIED'); });
  const banner = await waitFor(() => view.getByTestId('inbox-push-banner'));
  expect(within(banner).getByText('Open Settings')).toBeOnTheScreen();
  fireEvent.press(within(banner).getByTestId('inbox-enable-push'));
  expect(openSettings).toHaveBeenCalledTimes(1);
  act(() => { useDeliveryStore.getState().reset(); });
  openSettings.mockRestore();
  view.unmount();
});

test('Notifications show a banner while push is off, with a way to turn it on, and drop it once push is ready', async () => {
  act(() => { useDeliveryStore.getState().markPushChecked(); });
  const view = renderWithQuery(<InboxBoard />);
  const banner = await waitFor(() => view.getByTestId('inbox-push-banner'));
  expect(within(banner).getByText("Notifications are off. Don't miss new work.")).toBeOnTheScreen();
  expect(within(banner).getByTestId('inbox-enable-push')).toBeEnabled();
  fireEvent.press(within(banner).getByTestId('inbox-enable-push'));
  await waitFor(() => expect(useDeliveryStore.getState().push).not.toBe('disabled'));
  act(() => { useDeliveryStore.getState().setPush('ready'); });
  expect(view.queryByTestId('inbox-push-banner')).toBeNull();
  act(() => { useDeliveryStore.getState().reset(); });
  view.unmount();
});

test('Notifications cannot turn push on while offline', async () => {
  mockSnapshot = { ...mockSnapshot, online: false };
  act(() => { useDeliveryStore.getState().markPushChecked(); });
  const view = renderWithQuery(<InboxBoard />);
  expect(view.getByTestId('inbox-enable-push')).toBeDisabled();
  act(() => { useDeliveryStore.getState().reset(); });
  view.unmount();
});

test('Notifications rows carry a priority chip and a state chip in the state tone', async () => {
  const workId = '00000000-0000-4000-8000-000000000020';
  mockAssetTransport.inbox.mockResolvedValueOnce({ items: [
    { kind: 'WORK_ORDER', recordId: workId, title: 'Inspect pump', state: 'COMPLETED', priority: 'CRITICAL',
      updatedAt: '2026-08-05T10:00:00.000Z', allowedActions: ['OPEN'] },
  ] } as never);
  const view = renderWithQuery(<InboxBoard />);
  const row = await waitFor(() => within(view.getByTestId(`inbox-${workId}`)));
  expect(row.getByText('Critical')).toBeOnTheScreen();
  expect(row.getByText('Completed')).toBeOnTheScreen();
  view.unmount();
});

test('the pre-login theme button steps through device, light and dark instead of pinning light', () => {
  const previous = useUIStore.getState();
  useUIStore.setState({
    themePreference: 'system',
    setThemePreference: (themePreference) => {
      useUIStore.setState({ themePreference });
      return { ok: true, settings: { locale: 'en', themePreference, motionPreference: 'system' } } as const;
    },
  });
  const view = render(<AppScaffold titleKey="runtime.signIn.title" subtitleKey="runtime.signIn.description"><Text>Body</Text></AppScaffold>);
  const button = () => view.getByLabelText(/^Change color theme/);
  expect(button()).toHaveProp('accessibilityLabel', expect.stringContaining('Use device setting'));
  fireEvent.press(button());
  expect(useUIStore.getState().themePreference).toBe('light');
  fireEvent.press(button());
  expect(useUIStore.getState().themePreference).toBe('dark');
  fireEvent.press(button());
  expect(useUIStore.getState().themePreference).toBe('system');
  view.unmount();
  useUIStore.setState({ setThemePreference: previous.setThemePreference });
});

test('the app bar is fixed above the body, but scrolls with it at large text so it never covers content', () => {
  const original = Dimensions.get('window');
  const context = { facilityName: 'Vessel A', identityName: 'Mara', connection: 'online' as const, lastSuccessfulSync: null, saveState: null };
  const appBarScrolls = (view: ReturnType<typeof render>) => {
    const scroll = view.UNSAFE_getAllByType(ScrollView)[0]!;
    return within(scroll).queryByTestId('operational-context') !== null;
  };
  try {
    Dimensions.set({ window: { ...original, width: 402, height: 874, fontScale: 1 } });
    const regular = render(<AppScaffold operationalContext={context} titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle"><Text>Body</Text></AppScaffold>);
    expect(regular.getByTestId('operational-context')).toBeOnTheScreen();
    expect(appBarScrolls(regular)).toBe(false);
    regular.unmount();
    Dimensions.set({ window: { ...original, width: 402, height: 874, fontScale: 2 } });
    const large = render(<AppScaffold operationalContext={context} titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle"><Text>Body</Text></AppScaffold>);
    expect(appBarScrolls(large)).toBe(true);
    large.unmount();
  } finally {
    Dimensions.set({ window: original });
  }
});
