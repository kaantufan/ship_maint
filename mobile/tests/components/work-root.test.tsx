import { act, fireEvent, render } from '@testing-library/react-native';
import { Dimensions, RefreshControl, ScrollView } from 'react-native';

import MyWorkRoute from '@/app/(tabs)/(home)';
import '@/i18n';

let mockRole = 'TECHNICIAN';
let mockCapabilities: Record<string, boolean> = { 'work-orders.read': true, 'work-orders.write': true };
let mockMounts = 0;
const mockPush = jest.fn();
const mockResumeOnline = jest.fn<Promise<void>, []>(() => Promise.resolve());
const mockRequestsRefetch = jest.fn<Promise<unknown>, []>(() => Promise.resolve());

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn() }),
}));
jest.mock('@/runtime/context', () => ({
  isDevelopmentPreviewEnabled: () => false,
  useMobileRuntime: () => ({
    runtime: {
      availableFacilities: () => [],
      resumeOnline: () => mockResumeOnline(),
      field: {
        context: () => ({
          principal: { role: mockRole },
          facility: { manifest: { capabilities: mockCapabilities } },
        }),
      },
    },
    snapshot: {
      online: true, workItems: [{}, {}], draft: null, lastSuccessfulSync: null,
      principal: { displayName: 'Mara', role: mockRole, email: 'm@example.test', issuedAt: '2026-08-05T09:00:00.000Z' },
      activeFacility: { name: 'Vessel A', manifest: { sector: 'MARITIME' } },
    },
  }),
}));
jest.mock('@/components/ProductionMyWork', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ProductionMyWork: () => {
      React.useEffect(() => { mockMounts += 1; }, []);
      return React.createElement(Native.Text, { testID: 'production-my-work' }, 'runner');
    },
  };
});
jest.mock('@/components/WorkBoard', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Native = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    RequestDetail: ({ requestId }: { requestId: string }) => React.createElement(Native.Text, { testID: 'request-detail' }, requestId),
    WorkOrderDetail: ({ workOrderId }: { workOrderId: string }) => React.createElement(Native.Text, { testID: 'work-detail' }, workOrderId),
    FacilityWorkList: () => React.createElement(Native.Text, { testID: 'facility-list' }, 'facility'),
    RequestList: ({ onOpen }: { onOpen(id: string): void }) => {
      // Registers like the real list so the tests can see which handler owns the shared pull.
      jest.requireActual<typeof import('@/components/ScaffoldRefresh')>('@/components/ScaffoldRefresh')
        .useScaffoldRefresh(() => mockRequestsRefetch());
      return React.createElement(Native.Text, { onPress: () => onOpen('r1'), testID: 'request-list' }, 'requests');
    },
  };
});

beforeEach(() => { mockRole = 'TECHNICIAN'; mockCapabilities = { 'work-orders.read': true, 'work-orders.write': true }; mockMounts = 0; mockPush.mockClear();
  mockResumeOnline.mockReset().mockImplementation(() => Promise.resolve());
  mockRequestsRefetch.mockClear();
});

test('technicians get assigned and request segments and ProductionMyWork stays mounted across segments', () => {
  const view = render(<MyWorkRoute />);
  expect(view.getByTestId('work-segments-assigned')).toBeOnTheScreen();
  expect(view.getByTestId('work-segments-requests')).toBeOnTheScreen();
  expect(view.queryByTestId('work-segments-facility')).toBeNull();
  expect(view.getByTestId('work-segments-assigned')).toHaveProp('accessibilityLabel', 'Assigned 2');

  fireEvent.press(view.getByTestId('work-segments-requests'));
  expect(view.getByTestId('request-list')).toBeOnTheScreen();
  expect(view.getByTestId('work-segments-requests')).toHaveProp('accessibilityState', expect.objectContaining({ selected: true }));
  // Hidden, not unmounted: unmounting would drop in-flight edits and the evidence lock.
  expect(view.getByTestId('production-my-work', { includeHiddenElements: true })).toBeOnTheScreen();
  fireEvent.press(view.getByTestId('work-segments-assigned'));
  expect(view.queryByTestId('request-list')).toBeNull();
  expect(mockMounts).toBe(1);

  fireEvent.press(view.getByTestId('work-segments-requests'));
  fireEvent.press(view.getByTestId('request-list'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/(home)/request/[recordId]', params: { recordId: 'r1' } });
});

test.each(['MANAGER', 'ADMIN', 'SUPER_ADMIN'])('%s also gets the facility segment', (role) => {
  mockRole = role;
  const view = render(<MyWorkRoute />);
  fireEvent.press(view.getByTestId('work-segments-facility'));
  expect(view.getByTestId('facility-list')).toBeOnTheScreen();
});

test('a manager without work-orders.read does not see the Facility segment', () => {
  mockRole = 'MANAGER';
  mockCapabilities = { 'work-orders.read': false, 'work-orders.write': true };
  const view = render(<MyWorkRoute />);
  expect(view.getByTestId('work-segments-assigned')).toBeOnTheScreen();
  expect(view.getByTestId('work-segments-requests')).toBeOnTheScreen();
  expect(view.queryByTestId('work-segments-facility')).toBeNull();
});

test('reviewers get the segments in the order assigned, facility, requests', () => {
  mockRole = 'MANAGER';
  const rendered = JSON.stringify(render(<MyWorkRoute />).toJSON());
  const at = (id: string) => rendered.indexOf(`"testID":"work-segments-${id}"`);
  expect(at('assigned')).toBeGreaterThanOrEqual(0);
  expect(at('assigned')).toBeLessThan(at('facility'));
  expect(at('facility')).toBeLessThan(at('requests'));
});

test('requesters get no segment control and only the request board owner', () => {
  mockRole = 'REQUESTER';
  const view = render(<MyWorkRoute />);
  expect(view.queryByTestId('work-segments')).toBeNull();
  expect(view.getByTestId('production-my-work')).toBeOnTheScreen();
});

test('the new-request action opens the composer screen and is absent for viewers', () => {
  const view = render(<MyWorkRoute />);
  fireEvent.press(view.getByTestId('work-new-request'));
  expect(mockPush).toHaveBeenCalledWith('/(tabs)/(home)/request/new');
  view.unmount();
  mockRole = 'VIEWER';
  const viewer = render(<MyWorkRoute />);
  expect(viewer.queryByTestId('work-new-request')).toBeNull();
});

test('tablets open requests beside the list without pushing a route or remounting ProductionMyWork', () => {
  const original = Dimensions.get('window');
  try {
    Dimensions.set({ window: { ...original, width: 1024, height: 768, fontScale: 1 } });
    const view = render(<MyWorkRoute />);
    expect(view.UNSAFE_getAllByType(ScrollView)[0]!.props.scrollEnabled).toBe(true);
    fireEvent.press(view.getByTestId('work-segments-requests'));
    // The segment body owns its panes, so the page itself stops scrolling.
    expect(view.UNSAFE_getAllByType(ScrollView)[0]!.props.scrollEnabled).toBe(false);
    expect(view.getByTestId('work-requests-split-placeholder')).toBeOnTheScreen();
    fireEvent.press(view.getByTestId('request-list'));
    expect(view.getByTestId('request-detail')).toHaveTextContent('r1');
    expect(mockPush).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('work-segments-assigned'));
    expect(view.UNSAFE_getAllByType(ScrollView)[0]!.props.scrollEnabled).toBe(true);
    expect(mockMounts).toBe(1);
  } finally {
    Dimensions.set({ window: original });
  }
});

const pull = async (view: ReturnType<typeof render>) => {
  await act(async () => { view.UNSAFE_getByType(RefreshControl).props.onRefresh(); });
};

test('pulling on the Assigned segment runs one sync flight and the spinner lasts for it', async () => {
  let finish!: () => void;
  mockResumeOnline.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  const view = render(<MyWorkRoute />);
  const control = () => view.UNSAFE_getByType(RefreshControl);
  act(() => control().props.onRefresh());
  expect(mockResumeOnline).toHaveBeenCalledTimes(1);
  expect(control().props.refreshing).toBe(true);
  await act(async () => { finish(); });
  expect(control().props.refreshing).toBe(false);
  expect(mockRequestsRefetch).not.toHaveBeenCalled();
});

test('a failed sync flight ends the spinner without an unhandled rejection', async () => {
  mockResumeOnline.mockRejectedValueOnce(new Error('MOBILE_ONLINE_FAILED'));
  const view = render(<MyWorkRoute />);
  await pull(view);
  expect(mockResumeOnline).toHaveBeenCalledTimes(1);
  expect(view.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(false);
});

test('Assigned -> Requests -> Assigned hands the pull to the right handler each time', async () => {
  const view = render(<MyWorkRoute />);
  await pull(view);
  expect([mockResumeOnline.mock.calls.length, mockRequestsRefetch.mock.calls.length]).toEqual([1, 0]);

  fireEvent.press(view.getByTestId('work-segments-requests'));
  await pull(view);
  expect([mockResumeOnline.mock.calls.length, mockRequestsRefetch.mock.calls.length]).toEqual([1, 1]);

  fireEvent.press(view.getByTestId('work-segments-assigned'));
  await pull(view);
  expect([mockResumeOnline.mock.calls.length, mockRequestsRefetch.mock.calls.length]).toEqual([2, 1]);
});

test('requesters keep their request board refresh instead of a work sync', async () => {
  mockRole = 'REQUESTER';
  const view = render(<MyWorkRoute />);
  await pull(view);
  expect(mockResumeOnline).not.toHaveBeenCalled();
});
