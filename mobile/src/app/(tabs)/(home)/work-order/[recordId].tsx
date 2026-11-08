import { useLocalSearchParams } from 'expo-router';

import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { WorkOrderDetail } from '@/components/WorkBoard';

export default function WorkOrderRoute() {
  const { recordId } = useLocalSearchParams<{ recordId: string }>();
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle">
      <WorkOrderDetail workOrderId={recordId} />
    </RuntimeScaffold>
  );
}
