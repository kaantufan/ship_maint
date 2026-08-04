import { AppScaffold } from '@/components/AppScaffold';
import { FoundationPanel } from '@/components/FoundationPanel';

export default function InboxRoute() {
  return (
    <AppScaffold titleKey="screens.inboxTitle" subtitleKey="screens.inboxSubtitle">
      <FoundationPanel
        descriptionKey="states.permissionDenied.description"
        titleKey="states.permissionDenied.title"
        testID="inbox-foundation"
      />
    </AppScaffold>
  );
}
