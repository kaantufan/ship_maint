import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { useInbox } from '@/field/queries';
import { useMobileRuntime } from '@/runtime/context';
import { canReviewWork } from '@/runtime/fieldOperations';
import { approvalQueueItems } from './WorkBoard';
import { useNavigationStore } from '@/store/navigationStore';

// Publishes tab badge counts from the existing inbox projection; renders nothing.
function TabBadgeSyncReady() {
  const setBadges = useNavigationStore((state) => state.setBadges);
  const queryClient = useQueryClient();
  const { runtime, snapshot } = useMobileRuntime();
  // This component subscribes to the inbox from sign-in onwards, so screens opened later reuse its cache.
  // Refresh sync attention and recovery history whenever a sync settles or the local draft changes state,
  // otherwise a conflict created after sign-in stays invisible until the cache happens to be refetched.
  const syncKey = `${snapshot.onlineSyncState}:${snapshot.lastSuccessfulSync ?? ''}:${snapshot.draft?.status ?? ''}`;
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ['mobile-field', 'inbox'] });
    void queryClient.invalidateQueries({ queryKey: ['mobile-field', 'sync-recovery-receipts'] });
  }, [queryClient, syncKey]);
  const inbox = useInbox();
  const items = inbox.query.data?.data?.items;
  const notifications = items ? items.filter((item) => item.kind === 'SYNC_ATTENTION').length : null;
  // Every reviewer role counts what the Approvals list shows (same inbox, same filter), so badge and list cannot disagree.
  // shortcut: the inbox carries at most 50 items, so the badge undercounts beyond that; add a projected count then.
  const approvals = items && canReviewWork(runtime.field.context()) ? approvalQueueItems(items).length : null;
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
