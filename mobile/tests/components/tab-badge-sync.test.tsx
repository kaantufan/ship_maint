import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';

import { TabBadgeSync } from '@/components/TabBadgeSync';

let mockSnapshot: Record<string, unknown> = {
  phase: 'READY', onlineSyncState: 'RUNNING', lastSuccessfulSync: null, draft: { status: 'LOCAL_DRAFT' },
};
jest.mock('@/runtime/context', () => ({
  useMobileRuntime: () => ({ runtime: { field: { context: () => ({ principal: null, facility: null }) } }, snapshot: mockSnapshot }),
}));
jest.mock('@/field/queries', () => ({
  useInbox: () => ({ query: { data: undefined } }),
  useOperationalProjection: () => ({ query: { data: undefined } }),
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
