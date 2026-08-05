import { MorePanel } from '@/components/MorePanel';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function MoreRoute() {
  return (
    <RuntimeScaffold titleKey="screens.moreTitle" subtitleKey="screens.moreSubtitle">
      <MorePanel />
    </RuntimeScaffold>
  );
}
