import { createContext, use, useEffect, useRef } from 'react';
import { RefreshControl, type RefreshControlProps } from 'react-native';

import { useAppTheme } from '@/design/theme';

type Refresh = () => Promise<unknown>;

// How the scaffold's pull-to-refresh learns what to refetch: the list or detail on screen registers its
// query refetch while mounted. The scaffold's refresh control is always present (adding one later would change
// the element tree around mounted children) and is simply a no-op when nothing is registered.
export const ScaffoldRefreshContext = createContext<{ set(refresh: Refresh): void; clear(refresh: Refresh): void }>({
  set: () => undefined,
  clear: () => undefined,
});

// Pull-to-refresh must not bypass a query's `enabled` gate: refetch() runs even when the query is disabled
// (offline, missing capability), and an online-only fetch would then fail and replace the data on screen.
export function refetchIfEnabled(query: { isEnabled: boolean; refetch(): Promise<unknown> }): Promise<unknown> {
  return query.isEnabled ? query.refetch() : Promise.resolve();
}

export function useScaffoldRefresh(refresh: Refresh): void {
  const registry = use(ScaffoldRefreshContext);
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; });
  useEffect(() => {
    const handler = () => latest.current();
    registry.set(handler);
    return () => registry.clear(handler);
  }, [registry]);
}

// What the scaffold's refresh control shows and runs; provided above the ScrollView because RN renders the
// control from inside it.
export const ScaffoldPullContext = createContext<{ refreshing: boolean; onRefresh(): void }>({
  refreshing: false,
  onRefresh: () => undefined,
});

function PullToRefresh(props: Partial<RefreshControlProps>) {
  const { palette } = useAppTheme();
  const { refreshing, onRefresh } = use(ScaffoldPullContext);
  return <RefreshControl {...props} colors={[palette.action]} onRefresh={onRefresh} refreshing={refreshing} tintColor={palette.action} />;
}

// Created once at module scope, not per render: its props never change (state flows through context), and an
// element made during a render carries its owner fiber, which makes the host props impossible to serialize.
export const PULL_TO_REFRESH = <PullToRefresh />;
