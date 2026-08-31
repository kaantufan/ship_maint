import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { StyleSheet, Text } from 'react-native';
import type { FacilityCapabilityManifest } from '@neryth/shared/mobile';

import { FacilitySelectionGate } from '@/components/FacilitySelectionGate';
import i18n from '@/i18n';
import type { MobileRuntimeSnapshot } from '@/runtime/composition';

const companyId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const facilityA = '00000000-0000-4000-8000-000000000003';
const facilityB = '00000000-0000-4000-8000-000000000004';
const facilities: { id: string; name: string; manifest: FacilityCapabilityManifest }[] = [
  {
    id: facilityA,
    name: 'Vessel A',
    manifest: {
      protocolVersion: 2 as const,
      schemaVersion: 1,
      companyId,
      facilityId: facilityA,
      sector: 'MARITIME' as const,
      capabilities: {},
      terminology: {},
      authzVersion: 7,
      issuedAt: '2026-08-27T00:00:00.000Z',
    },
  },
  {
    id: facilityB,
    name: 'Hangar B',
    manifest: {
      protocolVersion: 2 as const,
      schemaVersion: 1,
      companyId,
      facilityId: facilityB,
      sector: 'AVIATION' as const,
      capabilities: {},
      terminology: {},
      authzVersion: 7,
      issuedAt: '2026-08-27T00:00:00.000Z',
    },
  },
];
let availableFacilities = facilities;

let mockSnapshot: MobileRuntimeSnapshot;
const switchFacility = jest.fn(async () => ({
  outcome: 'SWITCHED' as const,
  previousFacilityId: null,
  facilityId: facilityB,
  revision: 1,
}));
const mockRuntime = {
  availableFacilities: () => availableFacilities,
  switchFacility,
};

jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));

function requiredSnapshot(): MobileRuntimeSnapshot {
  return {
    phase: 'FACILITY_SELECTION_REQUIRED',
    online: true,
    principal: {
      protocolVersion: 2,
      schemaVersion: 1,
      companyId,
      principalId,
      email: 'crew@example.test',
      displayName: 'Crew',
      role: 'TECHNICIAN',
      assignedFacilityIds: [facilityA, facilityB],
      authzVersion: 7,
      issuedAt: '2026-08-27T00:00:00.000Z',
    },
    activeFacility: null,
    facilitySelection: {
      status: 'REQUIRED', selectedFacilityId: null, pendingFacilityId: null, revision: null,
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
    writeAuthority: 'FROZEN',
    biometricState: 'OFF',
    terminalWorkReceipt: null,
    privacyStatus: null,
    logout: null,
  };
}

beforeEach(async () => {
  mockSnapshot = requiredSnapshot();
  availableFacilities = facilities;
  switchFacility.mockClear();
  await i18n.changeLanguage('en');
});

test('blocks operational children until a facility is explicitly chosen and confirmed', async () => {
  const view = render(
    <FacilitySelectionGate><Text>SECRET_OPERATIONAL_TABS</Text></FacilitySelectionGate>,
  );

  expect(view.queryByText('SECRET_OPERATIONAL_TABS')).toBeNull();
  expect(view.getByText('Select a facility')).toBeOnTheScreen();
  expect(view.getByText('Vessel A · Maritime')).toBeOnTheScreen();
  expect(view.getByText('Hangar B · Aviation')).toBeOnTheScreen();
  expect(view.getByTestId('facility-selection-confirm')).toBeDisabled();

  fireEvent.press(view.getByTestId(`facility-selection-option-${facilityB}`));
  expect(view.getByTestId('facility-selection-confirm')).toBeEnabled();
  fireEvent.press(view.getByTestId('facility-selection-confirm'));

  await waitFor(() => expect(switchFacility).toHaveBeenCalledWith(facilityB));
  expect(switchFacility).toHaveBeenCalledTimes(1);
});

test('shows a localized retry-safe failure without exposing runtime codes or opening children', async () => {
  switchFacility.mockRejectedValueOnce(new Error('MOBILE_FACILITY_TARGET_AUTHORIZATION_UNAVAILABLE'));
  const view = render(
    <FacilitySelectionGate><Text>SECRET_OPERATIONAL_TABS</Text></FacilitySelectionGate>,
  );
  fireEvent.press(view.getByTestId(`facility-selection-option-${facilityB}`));
  await act(async () => { fireEvent.press(view.getByTestId('facility-selection-confirm')); });

  await waitFor(() => expect(view.getByText(/no facility data was opened/i)).toBeOnTheScreen());
  expect(view.queryByText('SECRET_OPERATIONAL_TABS')).toBeNull();
  expect(JSON.stringify(view.toJSON())).not.toContain('MOBILE_FACILITY');
});

test('keeps the prior operational view mounted while an already-selected facility is switching', () => {
  mockSnapshot = {
    ...requiredSnapshot(),
    phase: 'READY',
    activeFacility: facilities[0]!,
    facilitySelection: {
      status: 'SWITCHING', selectedFacilityId: facilityA, pendingFacilityId: facilityB, revision: 1,
    },
    writeAuthority: 'VERIFYING',
  };
  const view = render(
    <FacilitySelectionGate><Text>PRIOR_FACILITY_VIEW</Text></FacilitySelectionGate>,
  );
  expect(view.getByText('PRIOR_FACILITY_VIEW')).toBeOnTheScreen();
  expect(view.queryByTestId('facility-selection-gate')).toBeNull();
});

test('keeps a long RTL facility list usable at 200% text on a small screen', async () => {
  availableFacilities = Array.from({ length: 30 }, (_, index) => {
    const suffix = String(index + 10).padStart(12, '0');
    const id = `00000000-0000-4000-8000-${suffix}`;
    return {
      ...facilities[index % facilities.length]!,
      id,
      name: `Facility ${index + 1}`,
      manifest: { ...facilities[index % facilities.length]!.manifest, facilityId: id },
    };
  });
  mockSnapshot = {
    ...requiredSnapshot(),
    principal: {
      ...requiredSnapshot().principal!,
      assignedFacilityIds: availableFacilities.map(({ id }) => id),
    },
  };
  await i18n.changeLanguage('ar');
  const view = render(
    <FacilitySelectionGate><Text>SECRET_OPERATIONAL_TABS</Text></FacilitySelectionGate>,
  );

  const scroll = view.getByTestId('facility-selection-scroll');
  expect(view.getByTestId('facility-selection-gate').props.accessibilityRole).toBeUndefined();
  expect(view.getByTestId('facility-selection-safe-area')).toBeOnTheScreen();
  expect(view.getByTestId('facility-selection-keyboard-boundary')).toBeOnTheScreen();
  expect(within(scroll).queryByTestId('facility-selection-confirm')).toBeNull();
  expect(view.getAllByRole('radio')).toHaveLength(30);
  expect(view.getAllByTestId('account-state-heading')).toHaveLength(1);

  const target = availableFacilities.at(-1)!;
  const option = view.getByTestId(`facility-selection-option-${target.id}`);
  expect(StyleSheet.flatten(option.props.style).minHeight).toBeGreaterThanOrEqual(48);
  expect(within(option).getByText(/Facility 30/).props.maxFontSizeMultiplier).toBeGreaterThanOrEqual(2);
  fireEvent.press(option);
  expect(view.getByTestId('facility-selection-confirm')).toBeEnabled();
});
