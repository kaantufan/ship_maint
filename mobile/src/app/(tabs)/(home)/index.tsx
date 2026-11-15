import { lazy, Suspense, useState } from 'react';
import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { AppScaffold } from '@/components/AppScaffold';
import { Button } from '@/components/Button';
import { ProductionMyWork } from '@/components/ProductionMyWork';
import { useRuntimeAppBar } from '@/components/RuntimeScaffold';
import { useScaffoldRefresh } from '@/components/ScaffoldRefresh';
import { SegmentedControl } from '@/components/SegmentedControl';
import { WorkHomeHeader } from '@/components/WorkHome';
import { ListDetailLayout, useIsListDetail, useListSelection } from '@/components/ListDetailLayout';
import { FacilityWorkList, RequestDetail, RequestList, WorkOrderDetail } from '@/components/WorkBoard';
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

// The scaffold keeps a single pull-to-refresh handler, so this is mounted only while the Assigned segment is
// active: the Facility and Requests lists register theirs on mount and the registry clears on unmount.
// Same call as the More tab's "Sync now"; resumeOnline resolves at once when offline or backgrounded, and the
// scaffold swallows a rejection, so the spinner always ends.
function AssignedPullRefresh() {
  const { runtime } = useMobileRuntime();
  useScaffoldRefresh(() => runtime.resumeOnline());
  return null;
}

export default function MyWorkRoute() {
  const { t } = useTranslation();
  const router = useRouter();
  const { runtime, snapshot } = useMobileRuntime();
  const developmentPreview = isDevelopmentPreviewEnabled(__DEV__);
  const appBar = useRuntimeAppBar();
  // Set by ProductionMyWork while a work item is open full screen: no app bar, segments or tab bar.
  const taskMode = useNavigationStore((state) => state.taskMode);
  // An open (not yet started or submitted) item keeps the app bar and tab bar but fixes the body so
  // its pinned primary action stays on screen.
  const workOpen = useNavigationStore((state) => state.workOpen);
  const [segment, setSegment] = useState<WorkSegment>('assigned');
  const listDetail = useIsListDetail();
  const [openWorkId, setOpenWorkId] = useListSelection();
  const [openRequestId, setOpenRequestId] = useListSelection();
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
  // Tablet list-detail owns its panes (no outer scroll); the assigned list still scrolls with the page.
  const fixedPanes = listDetail && segmented && active !== 'assigned';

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
      presentation={taskMode ? 'task' : fixedPanes || (workOpen && active === 'assigned') ? 'tabFixed' : 'tab'}
      showHeading={false}
      titleKey="screens.myWorkTitle"
      subtitleKey="screens.myWorkSubtitle"
    >
      {/* Requesters' board (inside ProductionMyWork) registers its own refresh; this would override it. */}
      {!developmentPreview && !requester && active === 'assigned' ? <AssignedPullRefresh /> : null}
      {!developmentPreview && !taskMode && !workOpen ? <WorkHomeHeader /> : null}
      {segmented && !taskMode && !workOpen ? <SegmentedControl<WorkSegment> onChange={setSegment} segments={segments} testID="work-segments" value={active} /> : null}
      {/* Always mounted: unmounting would drop the runner's in-flight edits and evidence lock. */}
      <View style={[segmented && active !== 'assigned' && styles.hidden, (taskMode || workOpen) && styles.fill]}>
        {developmentPreview && DevelopmentMyWorkPreview
          ? <Suspense fallback={null}><DevelopmentMyWorkPreview /></Suspense>
          : <ProductionMyWork />}
      </View>
      {segmented && active === 'facility' ? (listDetail ? (
        <ListDetailLayout
          detail={openWorkId ? <WorkOrderDetail workOrderId={openWorkId} /> : null}
          list={<FacilityWorkList onOpen={setOpenWorkId} selectedId={openWorkId} />}
          placeholder={t('field.listDetail.placeholder')}
          testID="work-facility-split"
        />
      ) : (
        <FacilityWorkList onOpen={(recordId) => router.push({ pathname: '/(tabs)/(home)/work-order/[recordId]', params: { recordId } })} />
      )) : null}
      {segmented && active === 'requests' ? (listDetail ? (
        <ListDetailLayout
          detail={openRequestId ? <RequestDetail requestId={openRequestId} /> : null}
          list={<RequestList onOpen={setOpenRequestId} selectedId={openRequestId} />}
          placeholder={t('field.listDetail.placeholder')}
          testID="work-requests-split"
        />
      ) : (
        <RequestList onOpen={(recordId) => router.push({ pathname: '/(tabs)/(home)/request/[recordId]', params: { recordId } })} />
      )) : null}
    </AppScaffold>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
});
