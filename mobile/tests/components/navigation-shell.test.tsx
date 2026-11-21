import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import TabLayout from '@/app/(tabs)/_layout';
import { resolveSyncPill, type OperationalContextSnapshot } from '@/components/OperationalContext';
import '@/i18n';
import { useNavigationStore } from '@/store/navigationStore';

const mockScreens: { name: string; options: Record<string, unknown> }[] = [];
let mockRole: string | null = 'TECHNICIAN';
let mockWorkWrite = true;
const mockRuntime = {
  lockVault: jest.fn(async () => undefined),
  unlock: jest.fn(async () => ({})),
  requestBiometricPasswordFallback: jest.fn(),
  field: {
    context: () => ({
      principal: mockRole ? { role: mockRole } : null,
      facility: mockRole ? { manifest: { capabilities: {
        'work-orders.write': mockWorkWrite, 'work-orders.read': true, 'maintenance.read': true,
      } } } : null,
    }),
  },
};
const mockSnapshot = { phase: 'READY', online: true, biometricState: 'OFF', principal: null, facilitySelection: { status: 'SELECTED' }, errorCode: null };

jest.mock('expo-router', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Tabs = ({ children }: { children?: import('react').ReactNode }) => React.createElement(React.Fragment, null, children);
  Tabs.Screen = function MockScreen(props: { name: string; options: Record<string, unknown> }) {
    mockScreens.push({ name: props.name, options: props.options });
    return null;
  };
  return {
    Redirect: () => null,
    Tabs,
    useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
    useSegments: () => ['(tabs)'],
  };
});
jest.mock('@/runtime/context', () => ({
  isDevelopmentPreviewEnabled: () => false,
  useMobileRuntime: () => ({ runtime: mockRuntime, snapshot: mockSnapshot }),
}));
// TabBadgeSync reads the inbox projection; stub it so the badge counts are the only input.
let mockInboxItems: { kind: string; state?: string; approvalStatus?: string | null }[] | undefined;
jest.mock('@/field/queries', () => ({
  useInbox: () => ({ query: { data: mockInboxItems ? { data: { items: mockInboxItems } } : undefined } }),
  useOperationalProjection: () => ({ query: { data: undefined } }),
}));
jest.mock('@/components/SecureUnlockGate', () => ({
  SecureUnlockGate: ({ children }: { children?: import('react').ReactNode }) => children,
}));
jest.mock('@/components/FacilitySelectionGate', () => ({
  FacilitySelectionGate: ({ children }: { children?: import('react').ReactNode }) => children,
}));

const metrics = { frame: { height: 800, width: 360, x: 0, y: 0 }, insets: { bottom: 0, left: 0, right: 0, top: 0 } };
function renderTabs(role: string | null, workWrite = true) {
  mockRole = role;
  mockWorkWrite = workWrite;
  mockScreens.length = 0;
  render(<QueryClientProvider client={new QueryClient()}><SafeAreaProvider initialMetrics={metrics}><TabLayout /></SafeAreaProvider></QueryClientProvider>);
  return Object.fromEntries(mockScreens.map((screen) => [screen.name, screen.options]));
}

describe('role-gated tabs', () => {
  test('keeps five route entries with the merged Work tab first', () => {
    const screens = renderTabs('TECHNICIAN');
    // Device recovery lives under the Account stack, so it is no longer a tab entry of its own.
    expect(Object.keys(screens)).toEqual(['(home)', 'work', 'assets', 'inbox', 'more']);
  });

  test.each(['MANAGER', 'ADMIN', 'SUPER_ADMIN'])('shows Approvals as a plain tab for %s', (role) => {
    const screens = renderTabs(role);
    // An absent href keeps the default tab button; any non-undefined href would wrap it in a Link.
    expect('href' in screens.work!).toBe(false);
  });

  test.each(['TECHNICIAN', 'VIEWER', 'REQUESTER'])('hides Approvals for %s', (role) => {
    expect(renderTabs(role).work).toEqual(expect.objectContaining({ href: null }));
  });

  test('hides Approvals for a manager without the work write capability', () => {
    expect(renderTabs('MANAGER', false).work).toEqual(expect.objectContaining({ href: null }));
  });

  test('hides Assets for a requester but keeps Work and Account', () => {
    const screens = renderTabs('REQUESTER');
    expect(screens.assets).toEqual(expect.objectContaining({ href: null }));
    expect('href' in screens['(home)']!).toBe(false);
    expect('href' in screens.more!).toBe(false);
  });
});

describe('tab badges', () => {
  beforeEach(() => { mockInboxItems = undefined; });

  test('Notifications counts sync items needing action and Approvals counts the list the admin sees', () => {
    mockInboxItems = [
      { kind: 'SYNC_ATTENTION' }, { kind: 'SYNC_ATTENTION' },
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'PENDING' },
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'PENDING' },
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'PENDING' },
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'APPROVED' },
    ];
    const screens = renderTabs('ADMIN');
    expect(screens.inbox).toEqual(expect.objectContaining({ tabBarBadge: 2 }));
    expect(screens.inbox!.tabBarAccessibilityLabel).toMatch(/^Open Notifications tab, .*2.* items need attention$/);
    expect(screens.work).toEqual(expect.objectContaining({ tabBarBadge: 3 }));
    expect(screens.work!.tabBarAccessibilityLabel).toMatch(/^Open Approvals tab, .*3/);
    expect(screens.assets).not.toHaveProperty('tabBarBadge');
    expect(screens['(home)']).not.toHaveProperty('tabBarBadge');
  });

  test('no badge without a count', () => {
    mockInboxItems = [{ kind: 'WORK_ORDER' }, { kind: 'WORK_ORDER', approvalStatus: 'APPROVED' }];
    const screens = renderTabs('MANAGER');
    expect(screens.inbox).not.toHaveProperty('tabBarBadge');
    expect(screens.inbox!.tabBarAccessibilityLabel).toBe('Open Notifications tab');
    expect(screens.work).not.toHaveProperty('tabBarBadge');
  });

  test('every reviewer role counts the Approvals list from the inbox; non-reviewers get none', () => {
    mockInboxItems = [
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'PENDING' },
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'PENDING' },
      // Reopened work keeps its pending record but is not in the Approvals list, so it is not counted.
      { kind: 'WORK_ORDER', state: 'IN_PROGRESS', approvalStatus: 'PENDING' },
      { kind: 'WORK_ORDER', state: 'COMPLETED', approvalStatus: 'REJECTED' },
      { kind: 'SYNC_ATTENTION' },
    ];
    expect(renderTabs('MANAGER').work).toEqual(expect.objectContaining({ tabBarBadge: 2 }));
    expect(renderTabs('ADMIN').work).toEqual(expect.objectContaining({ tabBarBadge: 2 }));
    expect(renderTabs('MANAGER', false).work).not.toHaveProperty('tabBarBadge');
    expect(renderTabs('TECHNICIAN').work).not.toHaveProperty('tabBarBadge');
  });
});

describe('task mode', () => {
  afterEach(() => useNavigationStore.setState({ taskMode: false, workOpen: false }));

  test('hides the tab bar for the Work route only while a task is open', () => {
    expect(renderTabs('MANAGER')['(home)']).not.toHaveProperty('tabBarStyle');
    useNavigationStore.setState({ taskMode: true });
    const screens = renderTabs('MANAGER');
    expect(screens['(home)']).toEqual(expect.objectContaining({ tabBarStyle: { display: 'none' } }));
    // Other tabs keep the navigator-level bar, which only the focused route's options can hide.
    for (const name of ['work', 'assets', 'inbox', 'more']) expect(screens[name]).not.toHaveProperty('tabBarStyle');
  });
});

describe('resolveSyncPill', () => {
  const base: OperationalContextSnapshot = {
    facilityName: 'F', identityName: 'N', connection: 'online',
    lastSuccessfulSync: '2026-08-05T10:00:00.000Z', saveState: null,
  };
  test.each([
    ['needs action beats everything', { saveState: 'needsAction', syncing: true, connection: 'offline' }, 'critical', 'states.needsAction.label'],
    ['syncing flag', { syncing: true }, 'active', 'states.syncing.label'],
    ['syncing save state', { saveState: 'syncing' }, 'active', 'states.syncing.label'],
    ['offline with a pending draft', { connection: 'offline', saveState: 'pending' }, 'warning', 'context.offlineWaiting'],
    ['offline', { connection: 'offline' }, 'neutral', 'context.offline'],
    ['unknown connection', { connection: 'unknown' }, 'neutral', 'context.connectionUnknown'],
    ['online and synced', {}, 'success', 'context.syncedAt'],
    ['online, never synced', { lastSuccessfulSync: null }, 'neutral', 'context.neverSynced'],
    ['online, unreadable sync time', { lastSuccessfulSync: 'yesterday' }, 'neutral', 'context.neverSynced'],
  ] as const)('%s', (_name, patch, tone, labelKey) => {
    const pill = resolveSyncPill({ ...base, ...patch } as OperationalContextSnapshot, 'en');
    expect(pill).toEqual(expect.objectContaining({ tone, labelKey }));
  });

  test('shows the time only for a sync today and the date with the time for an earlier day (device timezone)', () => {
    const synced = new Date(2026, 7, 5, 10, 0, 0);
    const context = { ...base, lastSuccessfulSync: synced.toISOString() };
    const timeOnly = new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(synced);
    const dateAndTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(synced);
    expect(resolveSyncPill(context, 'en', new Date(2026, 7, 5, 23, 59)).params?.time).toBe(timeOnly);
    expect(resolveSyncPill(context, 'en', new Date(2026, 7, 6, 0, 1)).params?.time).toBe(dateAndTime);
    expect(timeOnly).not.toBe(dateAndTime);
  });

  test('marks only a sync today as time-only, so the visible pill drops the "Synced" word', () => {
    const synced = new Date(2026, 7, 5, 10, 0, 0);
    const context = { ...base, lastSuccessfulSync: synced.toISOString() };
    expect(resolveSyncPill(context, 'en', new Date(2026, 7, 5, 23, 59)).timeOnly).toBe(true);
    expect(resolveSyncPill(context, 'en', new Date(2026, 7, 6, 0, 1)).timeOnly).toBeUndefined();
    expect(resolveSyncPill({ ...context, connection: 'offline' }, 'en').timeOnly).toBeUndefined();
  });

  test('carries the localized time only for the synced state', () => {
    expect(resolveSyncPill(base, 'en').params?.time).toEqual(expect.any(String));
    expect(resolveSyncPill({ ...base, connection: 'offline' }, 'en').params).toBeUndefined();
  });
});
