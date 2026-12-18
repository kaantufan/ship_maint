import { act, fireEvent, render } from '@testing-library/react-native';
import { BackHandler, ScrollView, StyleSheet } from 'react-native';

import MyWorkRoute from '@/app/(tabs)/(home)';
import '@/i18n';
import { useNavigationStore } from '@/store/navigationStore';

const work = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  authzVersion: 7,
  facilityId: '00000000-0000-4000-8000-000000000003',
  localId: '00000000-0000-4000-8000-000000000010',
  workOrderId: '00000000-0000-4000-8000-000000000010',
  baseVersion: '1',
  title: 'Inspect emergency bilge pump',
  assetName: 'Bilge pump BP-04',
  checklistItems: [],
  meteredPartId: null,
  meterExpectedVersion: null,
  updatedAt: '2026-08-30T09:00:00.000Z',
};
const principal = {
  companyId: work.companyId, principalId: work.principalId, authzVersion: 7, role: 'TECHNICIAN',
  displayName: 'Mara', email: 'm@example.test', issuedAt: '2026-08-05T09:00:00.000Z',
};
// Task mode is work being executed: an editable local draft for the selected item.
const draft = {
  companyId: work.companyId, principalId: work.principalId, authzVersion: work.authzVersion,
  facilityId: work.facilityId, localId: work.localId, workOrderId: work.workOrderId, status: 'LOCAL_DRAFT', checklist: [] as { answer: string | null }[],
};
let mockDraft: typeof draft | null = draft;
let mockSelected: string | null = work.localId;
let mockRunnerMounts = 0;
let mockRunnerProps: { onEvidenceBusyChange?(busy: boolean): void; closeControl?: unknown } = {};

const mockRuntime = {
  availableFacilities: () => [],
  selectWork: jest.fn(async () => undefined),
  cameraCaptureOverride: undefined,
  field: {
    context: () => ({
      principal,
      facility: { manifest: { capabilities: { 'work-orders.read': true, 'work-orders.write': true } } },
    }),
  },
};
const mockBaseSnapshot = {
  phase: 'READY', online: true, principal, activeFacility: { id: work.facilityId, name: 'Vessel A', manifest: { sector: 'MARITIME' } },
  workItems: [work], cachedWork: work, draft: null, draftOrigin: 'NONE', assignedProjectionState: 'CURRENT',
  onlineSyncState: 'COMPLETE', onlineStage: 'COMPLETE', errorCode: null, lastSuccessfulSync: null,
  terminalWorkReceipt: null, accountAccess: null, writeAuthority: 'FULL', leaseState: 'VALID', leaseExpiresAt: null,
};

let mockFocused = true;
jest.mock('expo-router', () => ({
  useIsFocused: () => mockFocused,
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/runtime/context', () => ({
  isDevelopmentPreviewEnabled: () => false,
  useMobileRuntime: () => ({
    runtime: mockRuntime,
    snapshot: { ...mockBaseSnapshot, selectedWorkLocalId: mockSelected, draft: mockDraft },
  }),
}));
jest.mock('@/field/queries', () => ({ useWorkDetail: () => ({ query: { data: undefined } }) }));
jest.mock('@/components/UnsentWorkCard', () => ({ UnsentWorkCard: () => null, stuckUnsentWork: () => [], useUnsentWork: () => ({ data: undefined }) }));
jest.mock('@/components/WorkBoard', () => ({ FacilityWorkList: () => null, RequestList: () => null, WorkBoard: () => null }));
jest.mock('@/components/WorkExecutionRunner', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WorkExecutionRunner: (props: typeof mockRunnerProps) => {
      mockRunnerProps = props;
      React.useEffect(() => { mockRunnerMounts += 1; }, []);
      // The real runner hosts the close control in its top bar while a draft is being executed.
      return React.createElement(Native.View, null,
        props.closeControl as React.ReactNode,
        React.createElement(Native.Text, { testID: 'work-runner' }, 'runner'));
    },
  };
});

let backPress: (() => boolean) | null = null;
beforeEach(() => {
  mockSelected = work.localId;
  mockDraft = draft;
  mockFocused = true;
  mockRunnerMounts = 0;
  backPress = null;
  useNavigationStore.setState({ taskMode: false, workOpen: false });
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    backPress = handler as () => boolean;
    return { remove: () => { backPress = null; } };
  });
});
afterEach(() => jest.restoreAllMocks());

test('opening and closing a work item toggles task mode, and the runner is never remounted', async () => {
  const view = render(<MyWorkRoute />);
  // A selected, not-browsing work item starts in task mode: no segments, no app bar.
  expect(useNavigationStore.getState().taskMode).toBe(true);
  expect(view.queryByTestId('work-segments')).toBeNull();
  expect(view.queryByTestId('operational-context')).toBeNull();

  fireEvent.press(view.getByTestId('assigned-work-browse'));
  expect(useNavigationStore.getState().taskMode).toBe(false);
  expect(view.getByTestId('work-segments')).toBeOnTheScreen();
  expect(view.getByTestId('operational-context')).toBeOnTheScreen();

  await act(async () => fireEvent.press(view.getByTestId(`assigned-work-item-${work.workOrderId}`)));
  expect(useNavigationStore.getState().taskMode).toBe(true);
  // R1: task mode only changes styles, so the runner (and its in-flight edits) mounts exactly once.
  expect(mockRunnerMounts).toBe(1);
});

test('an open work item that is not being executed also hides the segments', () => {
  mockDraft = null;
  const view = render(<MyWorkRoute />);
  expect(useNavigationStore.getState()).toEqual(expect.objectContaining({ taskMode: false, workOpen: true }));
  expect(view.queryByTestId('work-segments')).toBeNull();
  fireEvent.press(view.getByTestId('assigned-work-browse'));
  expect(useNavigationStore.getState().workOpen).toBe(false);
  expect(view.getByTestId('work-segments')).toBeOnTheScreen();
});

test('leaving the screen clears task mode so the tab bar returns', () => {
  const view = render(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(true);
  view.unmount();
  expect(useNavigationStore.getState().taskMode).toBe(false);
});

test('hardware back closes task mode, but is consumed without effect while evidence is being written', () => {
  const view = render(<MyWorkRoute />);
  expect(backPress).not.toBeNull();
  act(() => mockRunnerProps.onEvidenceBusyChange?.(true));
  expect(backPress!()).toBe(true);
  expect(useNavigationStore.getState().taskMode).toBe(true);
  expect(view.getByTestId('assigned-work-browse')).toBeDisabled();

  act(() => mockRunnerProps.onEvidenceBusyChange?.(false));
  let consumed = false;
  act(() => { consumed = backPress!(); });
  expect(consumed).toBe(true);
  expect(useNavigationStore.getState().taskMode).toBe(false);
  // Back is only intercepted while a task is open.
  expect(backPress).toBeNull();
});

test('no work selected means no task mode', () => {
  mockSelected = null;
  render(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(false);
});

test('blurring the (home) root releases Back and the tab bar without remounting, and refocusing restores them', () => {
  const view = render(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(true);
  expect(backPress).not.toBeNull();

  // A pushed detail screen (or another tab) is now on top: the hidden-mounted root must not swallow Back.
  mockFocused = false;
  view.rerender(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(false);
  expect(backPress).toBeNull();

  mockFocused = true;
  view.rerender(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(true);
  expect(backPress).not.toBeNull();
  // R1: focus changes never remount the runner.
  expect(mockRunnerMounts).toBe(1);
});

test('task mode bounds the scaffold content to the viewport so the pinned footer is not pushed off screen', () => {
  const view = render(<MyWorkRoute />);
  const scroll = () => view.UNSAFE_getAllByType(ScrollView)[0]!;
  const content = () => StyleSheet.flatten(scroll().props.contentContainerStyle);
  // The viewport itself is sized by the screen (flexBasis 0), never by its content.
  expect(StyleSheet.flatten(scroll().props.style)).toEqual(expect.objectContaining({ flex: 1 }));
  // Before the first layout the container falls back to flex: 1.
  expect(content()).toEqual(expect.objectContaining({ flex: 1 }));
  // A content container's main axis is unbounded, so once measured it gets the viewport height explicitly.
  fireEvent(scroll(), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 771 } } });
  expect(content()).toEqual(expect.objectContaining({ height: 771 }));
  expect(content()).not.toHaveProperty('flex');
  expect(content()).not.toHaveProperty('flexGrow');
  // Every wrapper down to the runner fills the remaining height.
  expect(StyleSheet.flatten(view.getByTestId('work-navigation-surface').props.style)).toEqual(expect.objectContaining({ flex: 1 }));

  fireEvent.press(view.getByTestId('assigned-work-browse'));
  const list = StyleSheet.flatten(view.UNSAFE_getAllByType(ScrollView)[0]!.props.contentContainerStyle);
  expect(list).not.toHaveProperty('flex');
  expect(list).not.toHaveProperty('height');
  expect(view.UNSAFE_getAllByType(ScrollView)[0]!.props.scrollEnabled).toBe(true);
});

test('the not-started overview and submitted receipts keep the tab bar: only an editable draft is task mode', () => {
  mockDraft = null;
  const view = render(<MyWorkRoute />);
  expect(view.getByTestId('work-runner')).toBeOnTheScreen();
  expect(useNavigationStore.getState().taskMode).toBe(false);

  mockDraft = { ...draft, status: 'QUEUED' };
  view.rerender(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(false);

  mockDraft = draft;
  view.rerender(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(true);
  expect(mockRunnerMounts).toBe(1);
});

test('hardware Back closes an open not-started item even though it is not task mode', () => {
  mockDraft = null;
  const view = render(<MyWorkRoute />);
  expect(useNavigationStore.getState().taskMode).toBe(false);
  // The open item keeps the app bar and tab bar, but its body is fixed so the start action stays pinned.
  expect(view.getByTestId('operational-context')).toBeOnTheScreen();
  expect(view.UNSAFE_getAllByType(ScrollView)[0]!.props.scrollEnabled).toBe(false);
  expect(backPress).not.toBeNull();
  act(() => { backPress!(); });
  expect(view.getByTestId(`assigned-work-item-${work.workOrderId}`)).toBeOnTheScreen();
});
