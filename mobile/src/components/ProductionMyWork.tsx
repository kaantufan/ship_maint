import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useIsFocused } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { FoundationPanel } from './FoundationPanel';
import { WorkExecutionRunner } from './WorkExecutionRunner';
import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import { useConnectivityRecheck } from '@/runtime/connectivity';
import { useWorkDetail } from '@/field/queries';
import { WorkBoard } from './WorkBoard';
import { SubscriptionStatusCard } from './SubscriptionStatusCard';
import { AssignedWorkList } from './AssignedWorkList';
import { FieldStatePanel } from './FieldStatePanel';
import { SyncCenter } from './SyncCenter';
import { UnsentWorkCard, stuckUnsentWork, useUnsentWork } from './UnsentWorkCard';
import { canExecuteAssignedWork } from '@/features/work-execution';
import { ContainerTransition } from './motion';
import { useNavigationStore } from '@/store/navigationStore';

const ONLINE_SYNC_STATES = ['IDLE', 'RUNNING', 'COMPLETE', 'FAILED', 'BLOCKED', 'CANCELLED_STALE'] as const;
const ONLINE_SYNC_STAGES = [
  'AUTHORITATIVE_SESSION',
  'CACHE_PRE_LEASE',
  'FACILITY_RESOLVE',
  'LEASE_REFRESH',
  'CACHE_POST_LEASE',
  'AUTHORIZATION_LOAD',
  'ASSIGNED_PULL',
  'HYDRATE',
  'EVIDENCE',
  'SYNC_DRAIN',
  'RECEIPT',
  'COMPLETE',
] as const;

function diagnosticSegment(value: string | null | undefined, allowlist: readonly string[], fallback: string): string {
  if (!value || !allowlist.includes(value)) return fallback;
  return value.toLowerCase().replace(/_/g, '-');
}

function onlineSyncDiagnosticTestID(
  onlineSyncState: string | undefined,
  onlineStage: string | null | undefined,
): string {
  const state = diagnosticSegment(onlineSyncState, ONLINE_SYNC_STATES, 'unknown');
  const stage = diagnosticSegment(onlineStage, ONLINE_SYNC_STAGES, 'none');
  return `mobile-online-sync-state-${state}-stage-${stage}`;
}

async function rejectCaptureCleanupFailure(): Promise<void> {
  throw new Error('CAPTURE_PLAINTEXT_DELETE_FAILED');
}

export function ProductionMyWork() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [browseFocused, setBrowseFocused] = useState(false);
  const { runtime, snapshot } = useMobileRuntime();
  const recheckConnectivity = useConnectivityRecheck();
  const selectedWork = snapshot.selectedWorkLocalId === null
    ? null
    : snapshot.workItems.find((work) => work.localId === snapshot.selectedWorkLocalId) ?? null;
  const selectedScope = selectedWork
    ? `${selectedWork.companyId}:${selectedWork.principalId}:${selectedWork.authzVersion}:${selectedWork.facilityId}:${selectedWork.localId}`
    : null;
  const [navigation, setNavigation] = useState({ scope: selectedScope, browsing: false, evidenceBusy: false });
  if (navigation.scope !== selectedScope) {
    setNavigation({ scope: selectedScope, browsing: false, evidenceBusy: false });
  }
  const evidenceNavigationOwner = useMemo(() => ({ scope: selectedScope }), [selectedScope]);
  const evidenceNavigation = useRef({ owner: evidenceNavigationOwner, blocked: false });
  useLayoutEffect(() => {
    evidenceNavigation.current = { owner: evidenceNavigationOwner, blocked: false };
  }, [evidenceNavigationOwner]);
  const onEvidenceBusyChange = useCallback((blocked: boolean) => {
    if (evidenceNavigation.current.owner !== evidenceNavigationOwner) return;
    evidenceNavigation.current.blocked = blocked;
    setNavigation((current) => current.scope === selectedScope ? { ...current, evidenceBusy: blocked } : current);
  }, [evidenceNavigationOwner, selectedScope]);
  const browsingAssignedWork = selectedScope === null
    || (navigation.scope === selectedScope && navigation.browsing);
  const selectedDraft = selectedWork && snapshot.draft
    && snapshot.draft.companyId === selectedWork.companyId
    && snapshot.draft.principalId === selectedWork.principalId
    && snapshot.draft.authzVersion === selectedWork.authzVersion
    && snapshot.draft.facilityId === selectedWork.facilityId
    && snapshot.draft.localId === selectedWork.localId
    && snapshot.draft.workOrderId === selectedWork.workOrderId
    ? snapshot.draft
    : null;
  const assignedProjectionState = snapshot.assignedProjectionState;
  const requester = snapshot.principal?.role === 'REQUESTER';
  // UNCONFIRMED/LOADING are presentation states only while the online runtime
  // is actively reconciling. A facility switch can leave either value behind
  // for an offline target; that target must remain visibly stale/unavailable,
  // never an endless spinner or an inferred empty projection.
  const onlineReconciliation = snapshot.online && snapshot.onlineSyncState === 'RUNNING';
  const projectionReconciling = onlineReconciliation
    && (assignedProjectionState === 'UNCONFIRMED' || assignedProjectionState === 'LOADING');
  const projectionLoading = (snapshot.workItems.length === 0 || requester) && projectionReconciling;
  const loading = snapshot.phase === 'STARTING'
    || snapshot.phase === 'UNLOCKING'
    || projectionLoading;
  // A failed online attempt can leave a more specific terminal/stale phase.
  // Keep that phase's truthful presentation instead of replacing it with a
  // generic retry panel; only unclassified failures use runtimeError.
  const runtimeError = snapshot.phase === 'ERROR'
    || ((snapshot.onlineSyncState === 'FAILED' || snapshot.onlineSyncState === 'BLOCKED')
      && snapshot.phase !== 'STARTING'
      && snapshot.phase !== 'UNLOCKING'
      && snapshot.phase !== 'ASSIGNED_WORK_UNAVAILABLE'
      && snapshot.phase !== 'OFFLINE_NO_CACHE'
      && snapshot.phase !== 'OFFLINE_READY'
      && snapshot.phase !== 'ACCESS_DISABLED'
      && snapshot.phase !== 'STALE_AUTHORIZATION');
  const assignedProjectionUnavailable = snapshot.phase === 'ASSIGNED_WORK_UNAVAILABLE'
    || (snapshot.phase === 'READY' && snapshot.online && assignedProjectionState === 'UNAVAILABLE');
  const unavailable = !runtimeError
    && !loading
    && assignedProjectionUnavailable;
  const blocked = snapshot.phase === 'ACCESS_DISABLED' || snapshot.phase === 'STALE_AUTHORIZATION';
  const stale = snapshot.phase === 'OFFLINE_READY'
    || snapshot.phase === 'OFFLINE_NO_CACHE'
    || assignedProjectionState === 'STALE'
    || (!snapshot.online && assignedProjectionState !== 'CURRENT');
  // Keep intermediate/security diagnostics fully hidden.  The completed
  // marker is a one-pixel, non-interactive near-transparent surface so native
  // automation can wait for durable sync completion without exposing a
  // runtime identifier or changing the user-facing layout.
  const onlineSyncDiagnosticReady = snapshot.phase === 'READY'
    && snapshot.online
    && snapshot.principal !== null
    && snapshot.activeFacility !== null
    && snapshot.assignedProjectionState === 'CURRENT'
    && snapshot.lastSuccessfulSync !== null
    && snapshot.errorCode === null
    && snapshot.onlineSyncState === 'COMPLETE'
    && snapshot.onlineStage === 'COMPLETE';
  const requesterBoardAllowed = requester
    && snapshot.activeFacility !== null
    && !runtimeError
    && !blocked
    && !loading
    && !unavailable
    && (
      (snapshot.phase === 'READY' && snapshot.online && assignedProjectionState === 'CURRENT')
      || (
        (snapshot.phase === 'READY'
          || snapshot.phase === 'OFFLINE_READY'
          || snapshot.phase === 'OFFLINE_NO_CACHE')
        && !snapshot.online
      )
    );
  const accountWriteEnabled = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const onlineWriteAllowed = snapshot.phase === 'READY'
    && snapshot.online
    && assignedProjectionState === 'CURRENT'
    && !runtimeError
    && !blocked
    && !loading
    && !unavailable;
  // The runtime's offline mutation guard requires OFFLINE_READY and a valid
  // device lease. STALE is expected for an offline retained projection, while
  // UNAVAILABLE means the active facility has no trusted writable projection.
  const offlineWriteAllowed = snapshot.phase === 'OFFLINE_READY'
    && !snapshot.online
    && snapshot.leaseState === 'VALID'
    && snapshot.leaseExpiresAt !== null
    && (assignedProjectionState === 'STALE' || assignedProjectionState === 'CURRENT')
    && !runtimeError
    && !blocked
    && !loading
    && !unavailable;
  const writeEnabled = accountWriteEnabled && (onlineWriteAllowed || offlineWriteAllowed);
  const terminalReceipt = snapshot.terminalWorkReceipt;
  const terminalReceiptScopeMatches = terminalReceipt !== null
    && snapshot.principal !== null
    && snapshot.activeFacility !== null
    && terminalReceipt.companyId === snapshot.principal.companyId
    && terminalReceipt.principalId === snapshot.principal.principalId
    && terminalReceipt.authzVersion === snapshot.principal.authzVersion
    && terminalReceipt.facilityId === snapshot.activeFacility.id;
  // A terminal completion is a read-only, scope-bound success surface. It is
  // intentionally independent of assigned rows, but must never become a
  // fallback that bypasses an unsafe runtime or an unexecutable role.
  const terminalReceiptSurfaceAllowed = terminalReceiptScopeMatches
    && snapshot.workItems.length === 0
    && snapshot.principal !== null
    && canExecuteAssignedWork(snapshot.principal.role)
    && (snapshot.phase === 'READY' || snapshot.phase === 'OFFLINE_READY')
    && snapshot.errorCode === null
    && snapshot.onlineSyncState !== 'RUNNING'
    && (snapshot.phase !== 'READY' || assignedProjectionState !== 'STALE')
    && snapshot.selectedWorkLocalId === null
    && snapshot.cachedWork === null
    && snapshot.draft === null
    && !runtimeError
    && !loading
    && !unavailable
    && !blocked;
  const terminalReceiptSurface = terminalReceiptSurfaceAllowed
    ? <SyncCenter state="APPLIED" />
    : null;
  const retainedWorkStale = snapshot.workItems.length > 0 && (
    runtimeError
    || snapshot.phase === 'ASSIGNED_WORK_UNAVAILABLE'
    // Every online flight starts the projection at LOADING, so the retained list is not stale while one runs
    // (the Syncing chip shows that); a failed or cancelled flight leaves STALE/UNAVAILABLE and warns.
    || (snapshot.online && assignedProjectionState !== 'CURRENT' && !projectionReconciling)
  );
  // Do not even hand a hidden/requester/blocked selection to the detail query.
  // The query has its own role/phase guard, but this boundary keeps a future
  // query implementation from fetching data for a runner that is not mounted.
  const selectedWorkRunnerAllowed = !requester && selectedWork !== null && !blocked && !loading;
  const detail = useWorkDetail(selectedWorkRunnerAllowed ? selectedWork!.workOrderId : null);
  const unsentWork = useUnsentWork();
  // Frozen or removed rows belong to another authorization or no longer to this list.
  const localStates = useMemo(() => Object.fromEntries((unsentWork.data ?? [])
    .filter((work) => work.facilityId === snapshot.activeFacility?.id && work.reason !== 'FROZEN' && work.reason !== 'REMOVED')
    .map((work) => [work.localId, work.status])), [snapshot.activeFacility?.id, unsentWork.data]);
  const cameraCaptureOverride = runtime.cameraCaptureOverride?.();
  // Task mode: work being executed (an editable local draft) fills the screen (tab bar hidden, dock
  // pinned). The not-started overview and submitted receipts keep the tab bar. Presentation only;
  // the runner stays mounted whether or not it is shown, so no state is lost when this flips.
  const taskMode = !requester && selectedWork !== null && !browsingAssignedWork
    && selectedDraft?.status === 'LOCAL_DRAFT'
    && (runtimeError || (!blocked && !loading));
  const setTaskMode = useNavigationStore((state) => state.setTaskMode);
  const setWorkOpen = useNavigationStore((state) => state.setWorkOpen);
  const workOpen = !requester && selectedWork !== null && !browsingAssignedWork
    && (runtimeError || (!blocked && !loading));
  // Back handling and the hidden tab bar belong to the (home) root only. When another tab or a pushed
  // detail screen is on top, this stays mounted (R1) but must not swallow Back or hide the tab bar.
  const rootFocused = useIsFocused();
  const taskModeActive = taskMode && rootFocused;
  // Hardware Back closes any open work item (overview, task or receipt), not only task mode.
  const openWorkActive = rootFocused && workOpen;
  useEffect(() => {
    setTaskMode(taskModeActive);
    return () => setTaskMode(false);
  }, [setTaskMode, taskModeActive]);
  useEffect(() => {
    setWorkOpen(openWorkActive);
    return () => setWorkOpen(false);
  }, [openWorkActive, setWorkOpen]);
  useEffect(() => {
    if (!openWorkActive) return undefined;
    // Same rule as the close button: never leave while an evidence write is in flight.
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!evidenceNavigation.current.blocked) {
        setNavigation({ scope: selectedScope, browsing: true, evidenceBusy: false });
      }
      return true;
    });
    return () => subscription.remove();
  }, [openWorkActive, selectedScope]);
  const assignedWorkList = !requester ? (
    <AssignedWorkList
      onSelect={async (localId) => {
        // Returning to the already-mounted work is navigation only. Reloading it
        // could replace an in-flight local edit with an older durable snapshot.
        if (localId !== selectedWork?.localId) await runtime.selectWork(localId);
        setNavigation({ scope: selectedScope, browsing: false, evidenceBusy: false });
      }}
      lastSuccessfulSync={snapshot.lastSuccessfulSync}
      localStates={localStates}
      selectedDraft={selectedDraft}
      selectedWorkLocalId={snapshot.selectedWorkLocalId}
      stale={stale || retainedWorkStale}
      showSelectionHint={false}
      workItems={snapshot.workItems}
    />
  ) : null;
  // The round neutral close button (36pt disc, 48pt target). The labelled form leads the overview and receipts.
  const closeControl = (iconOnly: boolean) => (
    <Pressable accessibilityRole="button"
      accessibilityLabel={t('workExecution.task.close')}
      accessibilityState={{ disabled: navigation.evidenceBusy, busy: navigation.evidenceBusy }}
      disabled={navigation.evidenceBusy}
      onFocus={() => setBrowseFocused(true)} onBlur={() => setBrowseFocused(false)}
      onPress={() => {
        if (evidenceNavigation.current.blocked) return;
        setNavigation({ scope: selectedScope, browsing: true, evidenceBusy: false });
      }}
      accessibilityHint={t('workExecution.task.closeHint')}
      style={({ pressed }) => [styles.browseAction, {
        borderColor: browseFocused ? palette.focus : 'transparent',
        borderWidth: tokens.accessibility.focusIndicatorWidth,
        minHeight: tokens.size.minimumTouchTarget,
        minWidth: tokens.size.minimumTouchTarget,
        opacity: pressed ? 0.7 : 1,
      }]} testID="assigned-work-browse">
      <View style={[styles.closeDisc, { backgroundColor: palette.fill }]}>
        <Ionicons accessible={false} name="close" size={18} color={palette.neutralText} />
      </View>
      {iconOnly ? null : (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.browseLabel, { color: palette.actionText }]}>
          {t('workExecution.task.close')}
        </Text>
      )}
    </Pressable>
  );
  const selectedWorkRunner = !requester && selectedWork ? (
    <>
      {selectedDraft && snapshot.draftOrigin === 'RESTORED' ? (
        <FieldStatePanel state="interruptedDraft" testID="work-interrupted-draft" />
      ) : null}
      <WorkExecutionRunner
        {...(cameraCaptureOverride ? { captureOverride: cameraCaptureOverride } : {})}
        {...(taskMode ? { closeControl: closeControl(true) } : {})}
        cachedWork={selectedWork}
        presentationActive={!browsingAssignedWork}
        // Online detail is fresher; the cached snapshot keeps these visible offline.
        previousMeterReading={detail.query.data?.workOrder.asset?.meterReading ?? selectedWork.meterReading ?? null}
        meterUnit={selectedWork.meterUnit ?? (detail.query.data?.workOrder.asset?.metered ? 'HOURS' : null)}
        summary={detail.query.data ? {
          priority: detail.query.data.workOrder.priority,
          dueDate: detail.query.data.workOrder.dueDate,
          description: detail.query.data.workOrder.description,
        } : selectedWork.priority ? {
          priority: selectedWork.priority,
          dueDate: selectedWork.dueDate ?? null,
          description: null,
        } : null}
        initiallyOpened
        initialDraft={selectedDraft}
        inventoryItems={detail.query.data?.inventoryItems ?? []}
        onCaptureCleanupFailure={rejectCaptureCleanupFailure}
        onEvidenceBusyChange={onEvidenceBusyChange}
        onDiscardEvidence={(evidence) => runtime.discardEvidence(evidence)}
        onDraftChange={(draft, expected) => runtime.persistDraft(draft, expected)}
        onProtectPhoto={(uri) => runtime.protectPhoto(uri, selectedWork.workOrderId, selectedWork.facilityId)}
        onEvidenceDiagnostic={(event) => runtime.recordEvidenceDiagnostic(event)}
        onProtectDocument={() => runtime.protectDocument(selectedWork.workOrderId, selectedWork.facilityId)}
        onProtectSignature={(target) => runtime.protectSignature(target, selectedWork.workOrderId, selectedWork.facilityId)}
        onQueue={(draft) => runtime.queueWork(draft)}
        role={(snapshot.principal?.role ?? 'VIEWER')}
        writeEnabled={writeEnabled}
        online={snapshot.online}
        onDone={() => setNavigation({ scope: selectedScope, browsing: true, evidenceBusy: false })}
      />
    </>
  ) : null;
  const workNavigationSurface = (
    <ContainerTransition
      identity={`${snapshot.principal?.companyId}:${snapshot.principal?.principalId}:${snapshot.principal?.authzVersion}:${snapshot.activeFacility?.id}`}
      stateKey={browsingAssignedWork ? 'list' : `detail:${selectedWork?.localId}`}
      radius={browsingAssignedWork ? 16 : 24}
      style={[{ backgroundColor: palette.background }, workOpen && styles.fill]}
      testID="work-navigation-surface"
    >
      <View accessibilityElementsHidden={!browsingAssignedWork}
        importantForAccessibility={browsingAssignedWork ? 'auto' : 'no-hide-descendants'}
        style={!browsingAssignedWork ? styles.hidden : undefined}>
        {!requester ? <UnsentWorkCard items={stuckUnsentWork(unsentWork.data)} testID="unsent-work-home" /> : null}
        {assignedWorkList}
      </View>
      <View accessibilityElementsHidden={browsingAssignedWork}
        importantForAccessibility={browsingAssignedWork ? 'no-hide-descendants' : 'auto'}
        style={browsingAssignedWork ? styles.hidden : [styles.runnerSurface, workOpen && styles.fill]}>
        {/* In task mode the runner's top bar hosts the control beside the work title; otherwise it sits above the overview. */}
        {selectedWork && !taskMode ? closeControl(false) : null}
        {selectedWorkRunner}
      </View>
    </ContainerTransition>
  );
  const retainedWorkSurface = !requester && snapshot.workItems.length > 0 ? (
    <>
      {retainedWorkStale ? <FieldStatePanel state="stale" testID="assigned-work-retained-stale" /> : null}
      {workNavigationSurface}
    </>
  ) : null;
  return (
    <>
      <View
        accessible={false}
        collapsable={false}
        pointerEvents="none"
        style={{
          height: 1,
          left: 0,
          opacity: onlineSyncDiagnosticReady ? 0.01 : 0,
          position: 'absolute',
          top: 0,
          width: 1,
        }}
        testID={onlineSyncDiagnosticTestID(snapshot.onlineSyncState, snapshot.onlineStage)}
      />
      <SubscriptionStatusCard access={snapshot.accountAccess} />
      {runtimeError ? (
        <>
          <FieldStatePanel
            onRetry={() => { void runtime.resumeOnline().catch(() => undefined); }}
            state="unavailable"
            testID="assigned-work-runtime-error"
          />
          {retainedWorkSurface}
        </>
      ) : blocked ? (
        <FoundationPanel
          descriptionKey="runtime.authorizationBlocked.description"
          titleKey="runtime.authorizationBlocked.title"
          testID="runtime-authorization-blocked"
        />
      ) : loading ? (
        <AssignedWorkList
          loading
          onSelect={requester ? async () => undefined : (localId) => runtime.selectWork(localId)}
          selectedWorkLocalId={requester ? null : snapshot.selectedWorkLocalId}
          stale={stale}
          workItems={requester ? [] : snapshot.workItems}
        />
      ) : unavailable ? (
        <>
          <FoundationPanel
            descriptionKey="runtime.assignedWorkUnavailable.description"
            titleKey="runtime.assignedWorkUnavailable.title"
            testID="assigned-work-unavailable"
          />
          {retainedWorkSurface}
        </>
      ) : terminalReceiptSurface ? (
        terminalReceiptSurface
      ) : requesterBoardAllowed ? (
        <WorkBoard />
      ) : (
        <>
          {snapshot.phase === 'OFFLINE_READY' ? (
            <View style={styles.offlineBanner}>
              <Text accessibilityRole="alert" style={{ color: palette.warning }} testID="offline-cached-work-label">
                {t('runtime.offlineCachedWork')}
              </Text>
              <Button label={t('runtime.checkConnection')} onPress={() => { void recheckConnectivity(); }} testID="offline-check-connection" variant="tertiary" />
            </View>
          ) : null}
          {retainedWorkStale || (requester && stale)
            ? <FieldStatePanel state="stale" testID="assigned-work-retained-stale" />
            : null}
          {workNavigationSurface}
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
  // The gap below separates the banner from the summary tiles that follow it.
  offlineBanner: { alignItems: 'flex-start', gap: 4, marginBottom: 12 },
  runnerSurface: { gap: 12 },
  browseAction: { alignSelf: 'flex-start', alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'center', paddingHorizontal: 4, borderRadius: 24 },
  browseLabel: { fontSize: 16, fontWeight: '600', flexShrink: 1, textAlign: 'auto', writingDirection: 'auto' },
  closeDisc: { alignItems: 'center', borderRadius: 18, height: 36, justifyContent: 'center', width: 36 },
});
