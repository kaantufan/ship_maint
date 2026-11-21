import { useLocalSearchParams } from 'expo-router';

import { AssetDetail } from '@/components/AssetsBoard';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function AssetDetailRoute() {
  const { recordId } = useLocalSearchParams<{ recordId: string }>();
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.assetsTitle" subtitleKey="screens.assetsSubtitle">
      <AssetDetail assetId={recordId} />
    </RuntimeScaffold>
  );
}
