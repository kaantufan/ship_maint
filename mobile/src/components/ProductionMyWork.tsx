import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { FoundationPanel } from './FoundationPanel';
import { WorkExecutionRunner } from './WorkExecutionRunner';
import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import { useWorkDetail } from '@/field/queries';
import { WorkBoard } from './WorkBoard';
import { SubscriptionStatusCard } from './SubscriptionStatusCard';

export function ProductionMyWork() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const detail = useWorkDetail(snapshot.cachedWork?.workOrderId ?? null);
  const unavailable = snapshot.phase === 'ASSIGNED_WORK_UNAVAILABLE';
  const blocked = snapshot.phase === 'ACCESS_DISABLED' || snapshot.phase === 'STALE_AUTHORIZATION';
  const empty = snapshot.phase === 'READY' && !snapshot.cachedWork && !snapshot.draft;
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
      ) : empty ? (
        <FoundationPanel descriptionKey="states.empty.description" titleKey="states.empty.title" testID="assigned-work-empty" />
      ) : (
        <>
          {snapshot.phase === 'OFFLINE_READY' ? (
            <Text accessibilityRole="alert" style={{ color: palette.warning }} testID="offline-cached-work-label">
              {t('runtime.offlineCachedWork')}
            </Text>
          ) : null}
          <WorkExecutionRunner
            {...(cameraCaptureOverride ? { captureOverride: cameraCaptureOverride } : {})}
            cachedWork={snapshot.cachedWork}
            initialDraft={snapshot.draft}
            inventoryItems={detail.query.data?.inventoryItems ?? []}
            onCaptureCleanupFailure={async () => { throw new Error('CAPTURE_PLAINTEXT_DELETE_FAILED'); }}
            onDiscardEvidence={(evidence) => runtime.discardEvidence(evidence)}
            onDraftChange={(draft) => runtime.persistDraft(draft)}
            onProtectPhoto={(uri) => {
              const work = snapshot.draft ?? snapshot.cachedWork;
              if (!work) throw new Error('ASSIGNED_WORK_PROJECTION_UNAVAILABLE');
              return runtime.protectPhoto(uri, work.workOrderId, work.facilityId);
            }}
            onQueue={(draft) => runtime.queueWork(draft)}
            role={(snapshot.principal?.role ?? 'VIEWER')}
            writeEnabled={writeEnabled}
          />
        </>
      )}
    </>
  );
}
