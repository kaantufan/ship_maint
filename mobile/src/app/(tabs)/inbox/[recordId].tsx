import { useLocalSearchParams } from 'expo-router';

import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { RequestDetail, WorkOrderDetail } from '@/components/WorkBoard';

// kind=REQUEST opens an own request; anything else is a work order.
export default function NotificationDetailRoute() {
  const { recordId, kind } = useLocalSearchParams<{ recordId: string; kind?: string }>();
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.inboxTitle" subtitleKey="screens.inboxSubtitle">
      {kind === 'REQUEST' ? <RequestDetail requestId={recordId} /> : <WorkOrderDetail workOrderId={recordId} />}
    </RuntimeScaffold>
  );
}
