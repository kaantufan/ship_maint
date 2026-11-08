import { useEffect } from 'react';

import { useInbox, useOperationalProjection } from '@/field/queries';
import { useMobileRuntime } from '@/runtime/context';
import { useNavigationStore } from '@/store/navigationStore';

// Publishes tab badge counts from the existing inbox and operations projections; renders nothing.
function TabBadgeSyncReady() {
  const setBadges = useNavigationStore((state) => state.setBadges);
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
