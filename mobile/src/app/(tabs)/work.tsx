import { AppScaffold } from '@/components/AppScaffold';
import { FoundationPanel } from '@/components/FoundationPanel';

export default function WorkRoute() {
  return (
    <AppScaffold titleKey="screens.workTitle" subtitleKey="screens.workSubtitle">
      <FoundationPanel descriptionKey="states.stale.description" titleKey="states.stale.title" testID="work-foundation" />
    </AppScaffold>
  );
}
