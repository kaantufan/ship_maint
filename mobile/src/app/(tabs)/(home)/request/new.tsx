import { useLocalSearchParams } from 'expo-router';

import { RequestComposer } from '@/components/RequestComposer';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function NewRequestRoute() {
  const { assetId, assetName } = useLocalSearchParams<{ assetId?: string; assetName?: string }>();
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.newRequestTitle" subtitleKey="screens.myWorkSubtitle">
      <RequestComposer assetId={typeof assetId === 'string' ? assetId : null} assetName={typeof assetName === 'string' ? assetName : null} />
    </RuntimeScaffold>
  );
}
