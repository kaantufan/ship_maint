import { AppScaffold } from '@/components/AppScaffold';
import { StateGallery } from '@/components/StateGallery';
import { WorkspacePreviewForm } from '@/components/WorkspacePreviewForm';

export default function MoreRoute() {
  return (
    <AppScaffold titleKey="screens.moreTitle" subtitleKey="screens.moreSubtitle">
      <WorkspacePreviewForm />
      <StateGallery />
    </AppScaffold>
  );
}
