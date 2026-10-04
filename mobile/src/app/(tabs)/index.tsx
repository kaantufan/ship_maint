import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { AppScaffold } from '@/components/AppScaffold';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import { sectorTranslationKey } from '@/i18n/fieldLabels';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';

const DevelopmentMyWorkPreview = __DEV__
  ? lazy(async () => {
    const preview = await import('@/fixtures/DevelopmentMyWorkPreview');
    return { default: preview.DevelopmentMyWorkPreview };
  })
  : null;

export default function MyWorkRoute() {
  const { t } = useTranslation();
  const { snapshot } = useMobileRuntime();
  const developmentPreview = isDevelopmentPreviewEnabled(__DEV__);

  return (
    <AppScaffold
      operationalContext={developmentPreview ? {
        facilityName: t('workExecution.preview.facility'), identityName: t('workExecution.preview.identity'),
        connection: 'offline', lastSuccessfulSync: null, saveState: 'pending',
      } : {
        facilityName: snapshot.activeFacility?.name ?? null,
        sectorName: snapshot.activeFacility?.manifest?.sector
          ? t(sectorTranslationKey(snapshot.activeFacility.manifest.sector))
          : null,
        identityName: snapshot.principal?.displayName ?? null,
        connection: snapshot.online ? 'online' : 'offline',
        lastSuccessfulSync: snapshot.lastSuccessfulSync,
        recordState: snapshot.draft?.status ?? null,
        saveState: snapshot.draft?.status === 'APPLIED' ? 'saved'
          : snapshot.draft?.status === 'CONFLICT' || snapshot.draft?.status === 'REJECTED' || snapshot.draft?.status === 'QUARANTINED'
            ? 'needsAction' : snapshot.draft ? 'pending' : null,
      }}
      showHeading={developmentPreview || !snapshot.selectedWorkLocalId}
      titleKey="screens.myWorkTitle"
      subtitleKey="screens.myWorkSubtitle"
    >
      {developmentPreview && DevelopmentMyWorkPreview
        ? <Suspense fallback={null}><DevelopmentMyWorkPreview /></Suspense>
        : <ProductionMyWork />}
    </AppScaffold>
  );
}
