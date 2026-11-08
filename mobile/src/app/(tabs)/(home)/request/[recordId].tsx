import { useLocalSearchParams } from 'expo-router';

import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { RequestDetail } from '@/components/WorkBoard';

export default function RequestRoute() {
  const { recordId } = useLocalSearchParams<{ recordId: string }>();
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle">
      <RequestDetail requestId={recordId} />
    </RuntimeScaffold>
  );
}
