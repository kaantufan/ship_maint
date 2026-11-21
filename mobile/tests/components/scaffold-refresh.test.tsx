import { render } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ScaffoldRefreshContext, refetchIfEnabled, useScaffoldRefresh } from '@/components/ScaffoldRefresh';

function Registered({ query }: { query: { isEnabled: boolean; refetch(): Promise<unknown> } }) {
  useScaffoldRefresh(() => refetchIfEnabled(query));
  return null;
}

function withRegistry(children: ReactNode) {
  let handler: (() => Promise<unknown>) | null = null;
  const registry = { set: (next: () => Promise<unknown>) => { handler = next; }, clear: () => { handler = null; } };
  const view = render(<ScaffoldRefreshContext.Provider value={registry}>{children}</ScaffoldRefreshContext.Provider>);
  return { view, pull: () => handler?.() };
}

test('pull-to-refresh never runs a disabled (offline or unauthorized) query, so the data on screen is kept', async () => {
  const refetch = jest.fn(async () => undefined);
  const offline = withRegistry(<Registered query={{ isEnabled: false, refetch }} />);
  await offline.pull();
  expect(refetch).not.toHaveBeenCalled();
  offline.view.unmount();

  const online = withRegistry(<Registered query={{ isEnabled: true, refetch }} />);
  await online.pull();
  expect(refetch).toHaveBeenCalledTimes(1);
});
