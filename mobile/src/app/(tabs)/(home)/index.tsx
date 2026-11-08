import { lazy, Suspense, useState } from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { AppScaffold } from '@/components/AppScaffold';
import { Button } from '@/components/Button';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import { useRuntimeAppBar } from '@/components/RuntimeScaffold';
import { SegmentedControl } from '@/components/SegmentedControl';
import { FacilityWorkList, RequestList } from '@/components/WorkBoard';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { canCreateRequest, canReadWork } from '@/runtime/fieldOperations';

const DevelopmentMyWorkPreview = __DEV__
  ? lazy(async () => {
    const preview = await import('@/fixtures/DevelopmentMyWorkPreview');
    return { default: preview.DevelopmentMyWorkPreview };
  })
  : null;

type WorkSegment = 'assigned' | 'facility' | 'requests';

export default function MyWorkRoute() {
  const { t } = useTranslation();
  const router = useRouter();
  const { runtime, snapshot } = useMobileRuntime();
  const developmentPreview = isDevelopmentPreviewEnabled(__DEV__);
  const appBar = useRuntimeAppBar();
  const [segment, setSegment] = useState<WorkSegment>('assigned');
  const context = runtime.field.context();
  const role = context.principal?.role;
  const requester = role === 'REQUESTER';
  const segments: { value: WorkSegment; label: string; count?: number }[] = [
    ...(requester ? [] : [{ value: 'assigned' as const, label: t('field.work.segments.assigned'), count: snapshot.workItems.length }]),
    ...(['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(role ?? '') && canReadWork(context)
      ? [{ value: 'facility' as const, label: t('field.work.segments.facility') }] : []),
    { value: 'requests', label: t('field.work.segments.requests') },
  ];
  // Requesters have no assigned work: ProductionMyWork owns their request board.
  const segmented = !developmentPreview && segments.length > 1;
  const active = segments.some((item) => item.value === segment) ? segment : 'assigned';

  return (
    <AppScaffold
      {...appBar}
      operationalContext={developmentPreview ? {
        facilityName: t('workExecution.preview.facility'), identityName: t('workExecution.preview.identity'),
        connection: 'offline', lastSuccessfulSync: null, saveState: 'pending',
      } : appBar.operationalContext}
      appBarTrailing={!developmentPreview && canCreateRequest(context) ? (
        <Button
          icon="add"
          iconOnly
          label={t('field.work.newRequest')}
          onPress={() => router.push('/(tabs)/(home)/request/new')}
          testID="work-new-request"
        />
      ) : null}
      showHeading={false}
      titleKey="screens.myWorkTitle"
      subtitleKey="screens.myWorkSubtitle"
    >
      {segmented ? <SegmentedControl<WorkSegment> onChange={setSegment} segments={segments} testID="work-segments" value={active} /> : null}
      {/* Always mounted: unmounting would drop the runner's in-flight edits and evidence lock. */}
      <View style={segmented && active !== 'assigned' ? { display: 'none' } : undefined}>
        {developmentPreview && DevelopmentMyWorkPreview
          ? <Suspense fallback={null}><DevelopmentMyWorkPreview /></Suspense>
          : <ProductionMyWork />}
      </View>
      {segmented && active === 'facility' ? (
        <FacilityWorkList onOpen={(recordId) => router.push({ pathname: '/(tabs)/(home)/work-order/[recordId]', params: { recordId } })} />
      ) : null}
      {segmented && active === 'requests' ? (
        <RequestList onOpen={(recordId) => router.push({ pathname: '/(tabs)/(home)/request/[recordId]', params: { recordId } })} />
      ) : null}
    </AppScaffold>
  );
}
