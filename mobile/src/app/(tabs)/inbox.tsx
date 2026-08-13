import { InboxBoard } from '@/components/InboxBoard';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function InboxRoute() {
  return (
    <RuntimeScaffold titleKey="screens.inboxTitle" subtitleKey="screens.inboxSubtitle">
      <InboxBoard />
    </RuntimeScaffold>
  );
}
