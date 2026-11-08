import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { useInbox, useOperationalProjection } from '@/field/queries';
import { useMobileRuntime } from '@/runtime/context';
import { useNavigationStore } from '@/store/navigationStore';

// Publishes tab badge counts from the existing inbox and operations projections; renders nothing.
function TabBadgeSyncReady() {
  const setBadges = useNavigationStore((state) => state.setBadges);
  const queryClient = useQueryClient();
  const { snapshot } = useMobileRuntime();
  // This component subscribes to the inbox from sign-in onwards, so screens opened later reuse its cache.
  // Refresh sync attention and recovery history whenever a sync settles or the local draft changes state,
  // otherwise a conflict created after sign-in stays invisible until the cache happens to be refetched.
  const syncKey = `${snapshot.onlineSyncState}:${snapshot.lastSuccessfulSync ?? ''}:${snapshot.draft?.status ?? ''}`;
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ['mobile-field', 'inbox'] });
    void queryClient.invalidateQueries({ queryKey: ['mobile-field', 'sync-recovery-receipts'] });
  }, [queryClient, syncKey]);
  const inbox = useInbox();
  const operations = useOperationalProjection();
  const items = inbox.query.data?.data?.items;
  const notifications = items ? items.filter((item) => item.kind === 'SYNC_ATTENTION').length : null;
  // The pending-approval count is only projected for ADMIN/SUPER_ADMIN; other reviewers get no number.
  const approvals = operations.query.data?.pendingApprovals ?? null;
  useEffect(() => {
    setBadges({ approvals, notifications });
    return () => setBadges({ approvals: null, notifications: null });
  }, [approvals, notifications, setBadges]);
  return null;
}

export function TabBadgeSync() {
  const { snapshot } = useMobileRuntime();
  return snapshot.phase === 'READY' || snapshot.phase === 'OFFLINE_READY' ? <TabBadgeSyncReady /> : null;
}
