import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';

import { TabBadgeSync } from '@/components/TabBadgeSync';
import { useNavigationStore } from '@/store/navigationStore';

let mockSnapshot: Record<string, unknown> = {
  phase: 'READY', onlineSyncState: 'RUNNING', lastSuccessfulSync: null, draft: { status: 'LOCAL_DRAFT' },
};
jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: { field: { context: () => ({ principal: null, facility: null }) } }, snapshot: mockSnapshot }),
}));
let mockItems: unknown[] | undefined;
let mockPendingApprovals: number | undefined;
jest.mock('@/field/queries', () => ({
  useInbox: () => ({ query: { data: mockItems ? { data: { items: mockItems } } : undefined } }),
  useOperationalProjection: () => ({ query: { data: mockPendingApprovals === undefined ? undefined : { pendingApprovals: mockPendingApprovals } } }),
}));
jest.mock('@/runtime/fieldOperations', () => ({
  ...jest.requireActual('@/runtime/fieldOperations'),
  canReviewWork: () => true,
}));

test('a settled sync or draft state change refreshes sync attention and recovery history', () => {
  const client = new QueryClient();
  const invalidate = jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
  const tree = () => <QueryClientProvider client={client}><TabBadgeSync /></QueryClientProvider>;
  const view = render(tree());
  invalidate.mockClear();

  view.rerender(tree());
  expect(invalidate).not.toHaveBeenCalled();

  mockSnapshot = { ...mockSnapshot, onlineSyncState: 'COMPLETE', draft: { status: 'CONFLICT' } };
  view.rerender(tree());
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mobile-field', 'inbox'] });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mobile-field', 'sync-recovery-receipts'] });
});

describe('approvals badge', () => {
  const approval = (n: number) => ({ kind: 'WORK_ORDER', recordId: `w${n}`, state: 'COMPLETED', approvalStatus: 'PENDING' });
  const badge = () => {
    const client = new QueryClient();
    jest.spyOn(client, 'invalidateQueries').mockResolvedValue(undefined);
    const view = render(<QueryClientProvider client={client}><TabBadgeSync /></QueryClientProvider>);
    const value = useNavigationStore.getState().badges.approvals;
    view.unmount();
    return value;
  };
  afterEach(() => { mockItems = undefined; mockPendingApprovals = undefined; });

  test('shows no count until the inbox has loaded', () => {
    mockPendingApprovals = 3;
    expect(badge()).toBeNull();
  });

  test('matches the list for small counts', () => {
    mockItems = [approval(1), approval(2)];
    mockPendingApprovals = 2;
    expect(badge()).toBe(2);
    mockPendingApprovals = undefined;
    expect(badge()).toBe(2);
  });

  test('never under-reports beyond the 50-item inbox cap', () => {
    mockItems = Array.from({ length: 50 }, (_, index) => approval(index));
    mockPendingApprovals = 73;
    expect(badge()).toBe(73);
  });
});
