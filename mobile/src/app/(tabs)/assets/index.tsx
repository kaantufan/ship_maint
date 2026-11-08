import { AssetsBoard } from '@/components/AssetsBoard';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function AssetsRoute() {
  return (
    <RuntimeScaffold titleKey="screens.assetsTitle" subtitleKey="screens.assetsSubtitle">
      <AssetsBoard />
    </RuntimeScaffold>
  );
}
