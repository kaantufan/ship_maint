import { AssistantPanel } from '@/components/AssistantPanel';
import { RuntimeScaffold } from '@/components/RuntimeScaffold';

export default function MoreAssistantRoute() {
  return (
    <RuntimeScaffold presentation="stack" titleKey="screens.assistantTitle" subtitleKey="screens.moreSubtitle">
      <AssistantPanel />
    </RuntimeScaffold>
  );
}
