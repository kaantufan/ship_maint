import { useRouter } from 'expo-router';

import { RuntimeScaffold } from '@/components/RuntimeScaffold';
import { ApprovalsList } from '@/components/WorkBoard';

export default function ApprovalsRoute() {
  const router = useRouter();
  return (
    <RuntimeScaffold titleKey="screens.workTitle" subtitleKey="screens.workSubtitle">
      <ApprovalsList onOpen={(recordId) => router.push({ pathname: '/(tabs)/work/[recordId]', params: { recordId } })} />
    </RuntimeScaffold>
  );
}
