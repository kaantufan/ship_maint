import { lazy, Suspense, useState } from 'react';
import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { AppScaffold } from '@/components/AppScaffold';
import { Button } from '@/components/Button';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import { useRuntimeAppBar } from '@/components/RuntimeScaffold';
import { SegmentedControl } from '@/components/SegmentedControl';
import { FacilityWorkList, RequestList } from '@/components/WorkBoard';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { canCreateRequest, canReadWork } from '@/runtime/fieldOperations';
import { useNavigationStore } from '@/store/navigationStore';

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
  // Set by ProductionMyWork while a work item is open full screen: no app bar, segments or tab bar.
  const taskMode = useNavigationStore((state) => state.taskMode);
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
  const active = taskMode || !segments.some((item) => item.value === segment) ? 'assigned' : segment;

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
      presentation={taskMode ? 'task' : 'tab'}
      showHeading={false}
      titleKey="screens.myWorkTitle"
      subtitleKey="screens.myWorkSubtitle"
    >
      {segmented && !taskMode ? <SegmentedControl<WorkSegment> onChange={setSegment} segments={segments} testID="work-segments" value={active} /> : null}
      {/* Always mounted: unmounting would drop the runner's in-flight edits and evidence lock. */}
      <View style={[segmented && active !== 'assigned' && styles.hidden, taskMode && styles.fill]}>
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

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
});
