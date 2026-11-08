import { useLocalSearchParams } from 'expo-router';

import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { WorkOrderDetail } from '@/components/WorkBoard';

export default function ApprovalDetailRoute() {
  const { recordId } = useLocalSearchParams<{ recordId: string }>();
  return (
    <RuntimeScaffold presentation="stackFixed" titleKey="screens.reviewTitle" subtitleKey="screens.workSubtitle">
      <WorkOrderDetail mode="review" workOrderId={recordId} />
    </RuntimeScaffold>
  );
}
