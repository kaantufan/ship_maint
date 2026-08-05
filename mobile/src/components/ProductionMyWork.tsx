import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { FoundationPanel } from './FoundationPanel';
import { SecureUnlockGate } from './SecureUnlockGate';
import { WorkExecutionRunner } from './WorkExecutionRunner';
import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';

export function ProductionMyWork() {
  const { t } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const unavailable = snapshot.phase === 'ASSIGNED_WORK_UNAVAILABLE';
  const blocked = snapshot.phase === 'ACCESS_DISABLED' || snapshot.phase === 'STALE_AUTHORIZATION';
  const empty = snapshot.phase === 'READY' && !snapshot.cachedWork && !snapshot.draft;
  return (
    <SecureUnlockGate
      initialState={blocked ? 'REVOKED' : 'LOCKED'}
      lock={(session) => runtime.lockVault(session)}
      unlock={() => runtime.unlock()}
    >
      {unavailable ? (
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
            cachedWork={snapshot.cachedWork}
            initialDraft={snapshot.draft}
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
          />
        </>
      )}
    </SecureUnlockGate>
  );
}
