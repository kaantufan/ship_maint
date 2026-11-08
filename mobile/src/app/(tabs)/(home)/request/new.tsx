import { RequestComposer } from '@/components/RequestComposer';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function NewRequestRoute() {
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.newRequestTitle" subtitleKey="screens.myWorkSubtitle">
      <RequestComposer />
    </RuntimeScaffold>
  );
}
