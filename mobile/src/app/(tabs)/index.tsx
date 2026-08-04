import { AppScaffold } from '@/components/AppScaffold';
import { FoundationPanel } from '@/components/FoundationPanel';
import { StatusLabel } from '@/components/StatusLabel';
import { useTranslation } from 'react-i18next';

export default function MyWorkRoute() {
  const { t } = useTranslation();

  return (
    <AppScaffold titleKey="screens.myWorkTitle" subtitleKey="screens.myWorkSubtitle">
      <FoundationPanel descriptionKey="states.queued.description" titleKey="states.queued.title" testID="my-work-foundation">
        <StatusLabel label={t('states.pending.label')} tone="warning" />
      </FoundationPanel>
    </AppScaffold>
  );
}
