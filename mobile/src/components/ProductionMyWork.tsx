import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { FoundationPanel } from './FoundationPanel';
import { WorkExecutionRunner } from './WorkExecutionRunner';
import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import { useWorkDetail } from '@/field/queries';
import { WorkBoard } from './WorkBoard';
import { SubscriptionStatusCard } from './SubscriptionStatusCard';
import { AssignedWorkList } from './AssignedWorkList';
import { FieldStatePanel } from './FieldStatePanel';

export function ProductionMyWork() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const selectedWork = snapshot.selectedWorkLocalId === null
    ? null
    : snapshot.workItems.find((work) => work.localId === snapshot.selectedWorkLocalId) ?? null;
  const selectedDraft = selectedWork && snapshot.draft
    && snapshot.draft.companyId === selectedWork.companyId
    && snapshot.draft.principalId === selectedWork.principalId
    && snapshot.draft.authzVersion === selectedWork.authzVersion
    && snapshot.draft.facilityId === selectedWork.facilityId
    && snapshot.draft.localId === selectedWork.localId
    && snapshot.draft.workOrderId === selectedWork.workOrderId
    ? snapshot.draft
    : null;
  const detail = useWorkDetail(selectedWork?.workOrderId ?? null);
  const unavailable = snapshot.phase === 'ASSIGNED_WORK_UNAVAILABLE';
  const blocked = snapshot.phase === 'ACCESS_DISABLED' || snapshot.phase === 'STALE_AUTHORIZATION';
  const loading = snapshot.phase === 'STARTING' || snapshot.phase === 'UNLOCKING';
  const stale = snapshot.phase === 'OFFLINE_NO_CACHE';
  const requester = snapshot.principal?.role === 'REQUESTER';
  const writeEnabled = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const cameraCaptureOverride = runtime.cameraCaptureOverride?.();
  return (
    <>
      <SubscriptionStatusCard access={snapshot.accountAccess} />
      {requester ? (
        <WorkBoard />
      ) : unavailable ? (
        <FoundationPanel
          descriptionKey="runtime.assignedWorkUnavailable.description"
          titleKey="runtime.assignedWorkUnavailable.title"
          testID="assigned-work-unavailable"
        />
      ) : blocked ? (
        <FoundationPanel
          descriptionKey="runtime.authorizationBlocked.description"
          titleKey="runtime.authorizationBlocked.title"
          testID="runtime-authorization-blocked"
        />
      ) : (
        <>
          {snapshot.phase === 'OFFLINE_READY' ? (
            <Text accessibilityRole="alert" style={{ color: palette.warning }} testID="offline-cached-work-label">
              {t('runtime.offlineCachedWork')}
            </Text>
          ) : null}
          <AssignedWorkList
            loading={loading}
            onSelect={(localId) => runtime.selectWork(localId)}
            selectedWorkLocalId={snapshot.selectedWorkLocalId}
            stale={stale}
            workItems={snapshot.workItems}
          />
          {selectedWork ? (
            <>
              {selectedDraft && snapshot.draftOrigin === 'RESTORED' ? (
                <FieldStatePanel state="interruptedDraft" testID="work-interrupted-draft" />
              ) : null}
              <WorkExecutionRunner
                {...(cameraCaptureOverride ? { captureOverride: cameraCaptureOverride } : {})}
                cachedWork={selectedWork}
                initialDraft={selectedDraft}
                inventoryItems={detail.query.data?.inventoryItems ?? []}
                onCaptureCleanupFailure={async () => { throw new Error('CAPTURE_PLAINTEXT_DELETE_FAILED'); }}
                onDiscardEvidence={(evidence) => runtime.discardEvidence(evidence)}
                onDraftChange={(draft, expected) => runtime.persistDraft(draft, expected)}
                onProtectPhoto={(uri) => runtime.protectPhoto(uri, selectedWork.workOrderId, selectedWork.facilityId)}
                onProtectDocument={() => runtime.protectDocument(selectedWork.workOrderId, selectedWork.facilityId)}
                onProtectSignature={(target) => runtime.protectSignature(target, selectedWork.workOrderId, selectedWork.facilityId)}
                onQueue={(draft) => runtime.queueWork(draft)}
                role={(snapshot.principal?.role ?? 'VIEWER')}
                writeEnabled={writeEnabled}
              />
            </>
          ) : null}
        </>
      )}
    </>
  );
}
