import { createEvidenceDiagnostics, safeEvidenceMutationError, type EvidenceDiagnosticSink } from '@/evidence/diagnostics';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, StyleSheet, type Text as RNText, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import { EvidenceCamera } from './EvidenceCamera';
import { EvidenceSignature } from './EvidenceSignature';
import { RecordStatus, receiptPresentation } from './RecordStatus';
import { ActionDock } from './ActionDock';
import { AnswerTile } from './AnswerTile';
import { Button } from './Button';
import { StepTransition } from './motion';
import { ListRow, ListSection } from './ListSection';
import { PinnedFrame } from './PinnedFrame';
import { StatusLabel } from './StatusLabel';
import { StepProgress } from './StepProgress';
import { SuccessNotice } from './SuccessNotice';
import { FieldInput, ToggleRow, WorkTopBar } from './WorkStepParts';
import { focusAccessibilityTarget } from '@/accessibility/focus';
import { useAppTheme } from '@/design/theme';
import { firstRequiredWorkStep, workDetailsComplete, workReadyForReview } from '@/design/workSteps';
import { formatLocalizedDateTime, formatLocalizedFileSize, formatLocalizedNumber, formatMeterHours, formatOverdueDays, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import {
  pauseOrResumeDraft,
  activeElapsedSecondsAt,
  isGroupedMeterInput,
  isValidMeterInput,
  startDraft,
  workDraftEvidenceItems,
  type CachedAssignedWork,
  type WorkExecutionDraft,
  type WorkExecutionRole,
} from '@/features/work-execution';
import { MAX_EVIDENCE_ITEMS, type EvidenceRecord } from '@/evidence';
import type { CameraCapturedPicture } from 'expo-camera';

export const REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET = 16;

type EvidenceMutationError = 'LIMIT_REACHED' | 'UPDATE_FAILED';

const EVIDENCE_KIND_ICONS = {
  PHOTO: 'camera-outline',
  FILE: 'document-outline',
  SIGNATURE: 'create-outline',
} as const;

const CHECKLIST_ANSWER_PRESENTATION_IDS = {
  YES: 'affirmative',
  NO: 'negative',
} as const;

// Secondary actions swallow rejections (the screen shows its own error state); Button only catches when given onError.
const noop = () => undefined;

function sameDraftScope(left: WorkExecutionDraft, right: WorkExecutionDraft): boolean {
  return left.companyId === right.companyId
    && left.principalId === right.principalId
    && left.authzVersion === right.authzVersion
    && left.facilityId === right.facilityId
    && left.localId === right.localId
    && left.workOrderId === right.workOrderId;
}

function evidenceMatchesDraft(evidence: EvidenceRecord, draft: WorkExecutionDraft): boolean {
  return evidence.companyId === draft.companyId
    && evidence.principalId === draft.principalId
    && evidence.authzVersion === draft.authzVersion
    && evidence.facilityId === draft.facilityId
    && evidence.workOrderId === draft.workOrderId
    && evidence.state === 'READY';
}

function nextDraftMutationTimestamp(current: string): string {
  const currentMilliseconds = Date.parse(current);
  const nextMilliseconds = Math.max(Date.now(), Number.isFinite(currentMilliseconds) ? currentMilliseconds + 1 : 0);
  return new Date(nextMilliseconds).toISOString();
}

type WorkExecutionRunnerProps = {
  cachedWork: CachedAssignedWork | null;
  initialDraft?: WorkExecutionDraft | null;
  role: WorkExecutionRole;
  onDraftChange(draft: WorkExecutionDraft, expected: WorkExecutionDraft | null): Promise<void> | void;
  onDiscardEvidence(evidence: EvidenceRecord): Promise<void>;
  onCaptureCleanupFailure(uri: string): Promise<void> | void;
  onProtectPhoto(uri: string): Promise<EvidenceRecord>;
  onEvidenceDiagnostic?: EvidenceDiagnosticSink;
  onProtectDocument?(): Promise<EvidenceRecord | null>;
  onProtectSignature?(target: View): Promise<EvidenceRecord>;
  onQueue(draft: WorkExecutionDraft): Promise<WorkExecutionDraft>;
  captureOverride?(): CameraCapturedPicture | null;
  writeEnabled?: boolean;
  // Offline work is saved to this device; online work is completed and sent, so the final button says which.
  online?: boolean;
  // "Back to my work" on the confirmation shown once the work has been queued.
  onDone?(): void;
  presentationActive?: boolean;
  onEvidenceBusyChange?(busy: boolean): void;
  // Last recorded meter value and work-order facts: online detail first, else the offline snapshot; either may be absent.
  previousMeterReading?: number | null;
  meterUnit?: 'HOURS' | null;
  summary?: { priority: string; dueDate: string | null; description: string | null } | null;
  initiallyOpened?: boolean;
  // The round close control of the surrounding screen; the step top bar hosts it so it stays beside the title.
  closeControl?: ReactNode;
  inventoryItems?: readonly {
    id: string;
    name: string;
    currentStock: string;
    version: number;
    unit: string;
  }[];
};

export function WorkExecutionRunner(props: WorkExecutionRunnerProps) {
  const work = props.initialDraft ?? props.cachedWork;
  const executionKey = work
    ? `${work.companyId}:${work.principalId}:${work.authzVersion}:${work.facilityId}:${work.localId}:${work.workOrderId}`
    : 'no-selected-work';
  return <WorkExecutionRunnerSession key={executionKey} {...props} />;
}

function WorkExecutionRunnerSession({
  cachedWork,
  initialDraft = null,
  role,
  onDraftChange,
  onDiscardEvidence,
  onCaptureCleanupFailure,
  onProtectPhoto,
  onEvidenceDiagnostic,
  onProtectDocument,
  onProtectSignature,
  onQueue,
  inventoryItems = [],
  captureOverride,
  writeEnabled = true,
  online = true,
  onDone,
  presentationActive = true,
  initiallyOpened = false,
  onEvidenceBusyChange,
  previousMeterReading = null,
  meterUnit = null,
  summary = null,
  closeControl,
}: WorkExecutionRunnerProps) {
  const { t, i18n } = useTranslation();
  const meterLocale = i18n.resolvedLanguage ?? i18n.language;
  const progressTarget = useRef<RNText>(null);
  const { palette, tokens } = useAppTheme();
  const [openedByUser, setOpened] = useState(Boolean(initialDraft) || initiallyOpened);
  const [localDraft, setLocalDraft] = useState<WorkExecutionDraft | null>(initialDraft);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [signatureDrawing, setSignatureDrawing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [step, setStep] = useState(() => firstRequiredWorkStep(initialDraft, meterLocale));
  const stepRef = useRef(step);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [textOverlays, setTextOverlays] = useState<Record<string, { ticket: number; value: string }>>({});
  const textTicket = useRef(0);
  const pendingMutations = useRef(0);
  const [busy, setBusy] = useState(false);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const [evidenceMutationError, setEvidenceMutationError] = useState<EvidenceMutationError | null>(null);
  const [removeCandidate, setRemoveCandidate] = useState<string | null>(null);
  const [meterTouched, setMeterTouched] = useState(false);
  // Overdue is judged against the time the screen mounted, like the assigned list.
  const [mountedAt] = useState(() => Date.now());
  const evidenceBusyCount = useRef(0);
  const draftMutationTail = useRef<Promise<void>>(Promise.resolve());
  const queueTransitionLocked = useRef(false);
  const draftRef = useRef<WorkExecutionDraft | null>(initialDraft);
  // +1 moving forward through the steps, -1 going back: the step content slides in from that side.
  const [travel, setTravel] = useState<1 | -1>(1);
  const denied = role === 'VIEWER' || role === 'REQUESTER';

  const updateTextOverlay = (field: string, value: string, mutation: (current: WorkExecutionDraft, now: string) => WorkExecutionDraft) => {
    if (queueTransitionLocked.current || denied || !writeEnabled) return;
    const ticket = ++textTicket.current;
    setTextOverlays((current) => ({ ...current, [field]: { ticket, value } }));
    void mutateLocalDraft(mutation).then(() => {
      setTextOverlays((current) => {
        if (current[field]?.ticket !== ticket) return current;
        const next = { ...current };
        delete next[field];
        return next;
      });
    }, () => {
      setTextOverlays((current) => {
        if (current[field]?.ticket !== ticket) return current;
        const next = { ...current };
        delete next[field];
        return next;
      });
    });
  };

  const draft = initialDraft && (!localDraft || initialDraft.updatedAt >= localDraft.updatedAt)
    ? initialDraft
    : localDraft;
  useEffect(() => {
    const current = draftRef.current;
    if (draft && (!current
      || !sameDraftScope(current, draft)
      || draft.updatedAt >= current.updatedAt)) {
      draftRef.current = draft;
    }
  }, [draft]);
  // Reset transient capture on the visibility transition; the draft session stays mounted.
  if (!presentationActive && cameraOpen) setCameraOpen(false);
  if (!presentationActive && signatureOpen) setSignatureOpen(false);
  const opened = openedByUser || Boolean(initialDraft);
  const evidenceItems = draft ? workDraftEvidenceItems(draft) : [];

  const commitDraftUpdate = async (next: WorkExecutionDraft, expected: WorkExecutionDraft | null) => {
    const startsCurrentWork = expected === null && cachedWork !== null
      && next.companyId === cachedWork.companyId
      && next.principalId === cachedWork.principalId
      && next.authzVersion === cachedWork.authzVersion
      && next.facilityId === cachedWork.facilityId
      && next.localId === cachedWork.localId
      && next.workOrderId === cachedWork.workOrderId;
    if (draftRef.current !== expected
      || (expected ? !sameDraftScope(expected, next) : !startsCurrentWork)) {
      throw new Error('WORK_DRAFT_MUTATION_STALE');
    }
    const previous = expected;
    draftRef.current = next;
    setLocalDraft(next);
    try {
      await onDraftChange(next, expected);
      setSaveFailed(false);
    } catch (error) {
      if (draftRef.current === next) draftRef.current = previous;
      setLocalDraft((current) => current === next ? previous : current);
      setSaveFailed(true);
      throw error;
    }
  };
  const serializeDraftMutation = <T,>(mutation: () => Promise<T>): Promise<T> => {
    pendingMutations.current += 1;
    setSaving(true);
    const operation = draftMutationTail.current.then(mutation, mutation).finally(() => {
      pendingMutations.current -= 1;
      if (pendingMutations.current === 0) setSaving(false);
    });
    draftMutationTail.current = operation.then(() => undefined, () => undefined);
    return operation;
  };
  const mutateLocalDraft = (
    mutation: (current: WorkExecutionDraft, now: string) => WorkExecutionDraft,
  ): Promise<void> => {
    if (queueTransitionLocked.current) return Promise.resolve();
    return serializeDraftMutation(async () => {
      const current = draftRef.current;
      if (!current || current.status !== 'LOCAL_DRAFT') throw new Error('WORK_DRAFT_MUTATION_STALE');
      const now = nextDraftMutationTimestamp(current.updatedAt);
      await commitDraftUpdate(mutation(current, now), current);
    });
  };
  const beginEvidenceMutation = () => {
    evidenceBusyCount.current += 1;
    onEvidenceBusyChange?.(true);
    setEvidenceBusy(true);
    setEvidenceMutationError(null);
  };
  const endEvidenceMutation = () => {
    evidenceBusyCount.current = Math.max(0, evidenceBusyCount.current - 1);
    if (evidenceBusyCount.current === 0) {
      setEvidenceBusy(false);
      onEvidenceBusyChange?.(false);
    }
  };
  const appendProtectedEvidence = async (protect: () => Promise<EvidenceRecord | null>): Promise<void> => {
    if (queueTransitionLocked.current) return;
    beginEvidenceMutation();
    const diagnostic = createEvidenceDiagnostics(onEvidenceDiagnostic);
    let protectedEvidence: EvidenceRecord | null = null;
    let discardAttempted = false;
    try {
      await serializeDraftMutation(async () => {
        protectedEvidence = await protect();
        if (!protectedEvidence) return;
        diagnostic.start('DRAFT_SAVE');
        const current = draftRef.current;
        if (!current || current.status !== 'LOCAL_DRAFT' || !evidenceMatchesDraft(protectedEvidence!, current)) {
          throw new Error('WORK_DRAFT_MUTATION_STALE');
        }
        const currentEvidence = workDraftEvidenceItems(current);
        if (currentEvidence.length >= MAX_EVIDENCE_ITEMS) {
          discardAttempted = true;
          await onDiscardEvidence(protectedEvidence!);
          throw new Error('EVIDENCE_LIMIT_REACHED');
        }
        const next: WorkExecutionDraft = {
          ...current,
          evidence: null,
          evidenceItems: [...currentEvidence, protectedEvidence!],
          updatedAt: nextDraftMutationTimestamp(current.updatedAt),
        };
        await commitDraftUpdate(next, current);
        protectedEvidence = null;
        diagnostic.finish();
      });
    } catch (error) {
      diagnostic.fail(error);
      if (protectedEvidence && !discardAttempted) {
        discardAttempted = true;
        try { await onDiscardEvidence(protectedEvidence); } catch { /* Durable cleanup remains retry-owned. */ }
      }
      setEvidenceMutationError(error instanceof Error && error.message === 'EVIDENCE_LIMIT_REACHED'
        ? 'LIMIT_REACHED'
        : 'UPDATE_FAILED');
      throw safeEvidenceMutationError(error);
    } finally {
      endEvidenceMutation();
    }
  };
  const removeProtectedEvidence = async (localId: string): Promise<void> => {
    if (queueTransitionLocked.current) return;
    beginEvidenceMutation();
    try {
      await serializeDraftMutation(async () => {
        const current = draftRef.current;
        if (!current || current.status !== 'LOCAL_DRAFT') throw new Error('WORK_DRAFT_MUTATION_STALE');
        const currentEvidence = workDraftEvidenceItems(current);
        const removed = currentEvidence.find((item) => item.localId === localId);
        if (!removed) return;
        const next: WorkExecutionDraft = {
          ...current,
          evidence: null,
          evidenceItems: currentEvidence.filter((item) => item.localId !== localId),
          updatedAt: nextDraftMutationTimestamp(current.updatedAt),
        };
        await commitDraftUpdate(next, current);
        await onDiscardEvidence(removed);
      });
    } catch {
      setEvidenceMutationError('UPDATE_FAILED');
      throw new Error('EVIDENCE_DRAFT_MUTATION_FAILED');
    } finally {
      endEvidenceMutation();
    }
  };
  const queueLatestDraft = async (): Promise<void> => {
    if (queueTransitionLocked.current) return;
    queueTransitionLocked.current = true;
    setBusy(true);
    try {
      await serializeDraftMutation(async () => {
        const current = draftRef.current;
        if (!current || current.status !== 'LOCAL_DRAFT' || !workReadyForReview(current)) throw new Error('WORK_DRAFT_MUTATION_STALE');
        const queued = await onQueue(current);
        if (!sameDraftScope(current, queued) || queued.status !== 'PENDING_EVIDENCE') {
          throw new Error('WORK_QUEUE_TRANSITION_INVALID');
        }
        draftRef.current = queued;
        setLocalDraft(queued);
      });
    } catch (error) {
      queueTransitionLocked.current = false;
      setSaveFailed(true);
      throw error;
    } finally {
      setBusy(false);
    }
  };
  const begin = async () => {
    if (!cachedWork || denied || queueTransitionLocked.current) return;
    if (draftRef.current !== null) throw new Error('WORK_DRAFT_MUTATION_STALE');
    await serializeDraftMutation(async () => {
      if (draftRef.current !== null) return;
      await commitDraftUpdate(startDraft(cachedWork, new Date().toISOString()), null);
    });
  };

  const saveError = saveFailed ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="work-save-error">{t('workExecution.guided.saveFailed')}</Text> : null;
  useEffect(() => { focusAccessibilityTarget(progressTarget.current); }, [step, reviewing]);

  const navigateStep = (next: number) => {
    if (queueTransitionLocked.current || pendingMutations.current > 0 || evidenceBusyCount.current > 0
      || stepRef.current !== step) return;
    setTravel(next >= step ? 1 : -1);
    stepRef.current = next;
    setStep(next);
  };

  if (!cachedWork && !draft) {
  return (
      <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]} testID="offline-no-cache">
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('states.offlineNoCache.title')}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('states.offlineNoCache.description')}</Text>
      </View>
    );
  }
  const visible = draft ?? cachedWork!;
  if (!opened) {
    return (
      <Pressable
        accessibilityHint={t('workExecution.card.openHint')}
        accessibilityRole="button"
        onPress={() => setOpened(true)}
        style={({ pressed }) => [styles.card, {
          backgroundColor: pressed ? palette.surfaceAlt : palette.surface,
          borderRadius: tokens.radius.card,
          minHeight: tokens.size.minimumOperationalRow,
        }]}
        testID="assigned-work-card"
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.link, { color: palette.actionText }]}>{t('workExecution.card.open')}</Text>
      </Pressable>
    );
  }
  if (!draft) {
    const locale = i18n.resolvedLanguage ?? i18n.language;
    const priorityTone = summary?.priority === 'CRITICAL' ? 'critical' : summary?.priority === 'HIGH' ? 'warning' : 'neutral';
    const dueDate = summary?.dueDate ?? null;
    const dueOverdue = dueDate !== null && Date.parse(dueDate) < mountedAt;
    return (
      <PinnedFrame footer={!denied && writeEnabled ? (
        <Button operational variant="primary" busy={saving} label={t('workExecution.actions.start')} onPress={() => { void begin().catch(() => undefined); }} testID="start-work" />
      ) : undefined}>
        <View style={styles.overview} testID="work-detail">
          <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.heading, tokens.typography.title1, { color: palette.text }]}>{visible.title}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
          {summary ? (
            <View style={styles.chips}>
              <StatusLabel label={t(`field.priority.${summary.priority}`)} tone={priorityTone} />
              {dueDate ? <StatusLabel icon="calendar-outline" label={(dueOverdue ? formatOverdueDays(t, dueDate, mountedAt) : null) ?? formatLocalizedDateTime(dueDate, locale, { dateStyle: 'medium' })} tone={dueOverdue ? 'critical' : 'neutral'} /> : null}
            </View>
          ) : null}
          {summary?.description ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]}>{summary.description}</Text> : null}
          {denied ? (
            <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="work-mutation-denied">{t(`workExecution.denied.${role}`)}</Text>
          ) : !writeEnabled ? (
            <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.warning }]} testID="work-read-only">
              {t('accountAccess.readOnly.workMutationPaused')}
            </Text>
          ) : null}
          {!denied ? (
            <ListSection testID="work-overview" title={t('workExecution.task.stepsCount', { count: cachedWork!.checklistItems.length + 3 })}>
              {[
                ...cachedWork!.checklistItems.map((item, index) => (
                  <ListRow icon="ellipse-outline" key={item.id} testID={`work-overview-check-${index}`} title={item.description} />
                )),
                <ListRow icon="speedometer-outline" key="details" testID="work-overview-details" title={t('workExecution.guided.details')} />,
                <ListRow icon="camera-outline" key="evidence" testID="work-overview-evidence" title={t('workExecution.evidence.title')} />,
                <ListRow icon="eye-outline" key="review" testID="work-overview-review" title={t('workExecution.guided.review')} />,
              ]}
            </ListSection>
          ) : null}
          {saveError}
        </View>
      </PinnedFrame>
    );
  }
  if (denied) {
    return (
      <PinnedFrame>
        {closeControl ? <WorkTopBar closeControl={closeControl} saved={false} title={visible.title} /> : null}
        <View style={[styles.card, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]} testID="work-detail">
          <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
          <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="work-mutation-denied">{t(`workExecution.denied.${role}`)}</Text>
        </View>
      </PinnedFrame>
    );
  }
  if (!writeEnabled) {
    return (
      <PinnedFrame>
        {closeControl ? <WorkTopBar closeControl={closeControl} saved={false} title={visible.title} /> : null}
        <View style={[styles.card, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]} testID="work-read-only-detail">
          <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
          <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.warning }]}>
            {t('accountAccess.readOnly.workMutationPaused')}
          </Text>
        </View>
      </PinnedFrame>
    );
  }
  if (draft.status !== 'LOCAL_DRAFT') {
    // The work is queued: say which job it was and where it stands, then lead back to the list.
    return (
      <PinnedFrame footer={onDone ? (
        <Button operational variant="primary" label={t('workExecution.actions.backToWork')} onPress={onDone} testID="work-back-to-list" />
      ) : undefined}>
        <View style={styles.overview} testID="work-confirmation">
          <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.heading, tokens.typography.title1, { color: palette.text }]}>{draft.title}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{draft.assetName}</Text>
          <RecordStatus state={draft.status} testID={`receipt-${receiptPresentation(draft.status).id}`} />
        </View>
      </PinnedFrame>
    );
  }
  const meter = draft.meter;
  const meterText = (value: number) => meterUnit === 'HOURS'
    ? formatMeterHours(t, value, meterLocale)
    : formatLocalizedNumber(value, meterLocale, { maximumFractionDigits: 3, useGrouping: false });
  // Same acceptance rule as the details step, so a half-typed value shows no delta.
  const enteredMeter = textOverlays.meter?.value ?? meter?.value ?? '';
  const meterDelta = meter && previousMeterReading !== null && isValidMeterInput(enteredMeter, meterLocale)
    // Rounded to the displayed precision so a sub-display difference never reads as "−0".
    ? Math.round((Number(enteredMeter.replace(',', '.')) - previousMeterReading) * 1000) / 1000
    : null;
  if (cameraOpen && presentationActive) {
    return <PinnedFrame>{closeControl ? <WorkTopBar closeControl={closeControl} saved={false} title={draft.title} /> : null}<EvidenceCamera
      {...(captureOverride ? { captureOverride } : {})}
      onCancel={() => setCameraOpen(false)}
      onPlaintextCleanupFailure={onCaptureCleanupFailure}
      onUsePhoto={async (picture) => {
        await appendProtectedEvidence(() => onProtectPhoto(picture.uri));
        if (draftRef.current?.status === 'LOCAL_DRAFT') {
          setCameraOpen(false);
        }
      }}
    /></PinnedFrame>;
  }
  if (signatureOpen && onProtectSignature && presentationActive) {
    return <PinnedFrame scrollEnabled={!signatureDrawing}>{closeControl ? <WorkTopBar closeControl={closeControl} saved={false} title={draft.title} /> : null}<EvidenceSignature
      onCancel={() => setSignatureOpen(false)}
      onDrawingChange={setSignatureDrawing}
      onUseSignature={async (target) => {
        await appendProtectedEvidence(() => onProtectSignature(target));
        if (draftRef.current?.status === 'LOCAL_DRAFT') {
          setSignatureOpen(false);
        }
      }}
    /></PinnedFrame>;
  }
  if (reviewing) {
    const elapsedSeconds = activeElapsedSecondsAt(draft, new Date().toISOString());
    return (
      <PinnedFrame footer={
        <ActionDock
          primaryBusy={busy}
          primaryDisabled={evidenceBusy || !workReadyForReview(draft)}
          primaryLabel={t(online ? 'workExecution.actions.submit' : 'workExecution.actions.submitOffline')}
          onPrimaryPress={() => { void queueLatestDraft().catch(() => undefined); }}
          primaryTestID="offline-submit"
          secondaryDisabled={evidenceBusy || busy}
          secondaryLabel={t('actions.back')}
          onSecondaryPress={() => {
            if (!queueTransitionLocked.current && evidenceBusyCount.current === 0) {
              setSaveFailed(false);
              setReviewing(false);
            }
          }}
          secondaryTestID="review-back"
        />
      } resetKey="review">
      <View style={styles.screen} testID="completion-review">
        <WorkTopBar
          closeControl={closeControl}
          progress={t('workExecution.guided.progress', { current: draft.checklist.length + 3, total: draft.checklist.length + 3 })}
          progressRef={progressTarget}
          saved={!saving && !saveFailed}
          title={draft.title}
        />
        <StepProgress current={draft.checklist.length + 4} total={draft.checklist.length + 3} />
        <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.heading, tokens.typography.title1, { color: palette.text }]}>{t('workExecution.review.title')}</Text>
        <ListSection testID="review-summary">
          {[
            ...(meter ? [<ListRow icon="speedometer-outline" key="summary" testID="review-summary-checks" title={t('workExecution.review.summary', {
              completed: draft.checklist.filter((item) => item.answer !== null).length,
              meter: meterText(Number(meter.value.replace(',', '.'))),
            })} />] : draft.checklist.length > 0 ? [<ListRow icon="checkmark-done-outline" key="summary" testID="review-summary-checks" title={t('workExecution.review.checklistSummary', {
              completed: draft.checklist.filter((item) => item.answer !== null).length,
            })} />] : []),
            <ListRow icon="time-outline" key="elapsed" testID="review-elapsed-summary" title={t('workExecution.review.elapsedSummary', {
              hours: Math.floor(elapsedSeconds / 3_600),
              minutes: Math.floor((elapsedSeconds % 3_600) / 60),
            })} />,
            <ListRow icon="camera-outline" key="evidence" testID="review-evidence-summary" title={t('workExecution.review.evidenceSummary', { count: evidenceItems.length })} />,
          ]}
        </ListSection>
        {draft.checklist.length > 0 ? (
          <ListSection testID="review-answers" title={t('workExecution.guided.checks')}>
            {draft.checklist.map((item, index) => (
              <ListRow
                accessibilityLabel={`${t('workExecution.guided.editAnswers')}: ${item.description}`}
                disabled={busy || evidenceBusy}
                icon={item.answer === 'NO' ? 'close-circle-outline' : 'checkmark-circle-outline'}
                key={item.id}
                onPress={() => {
                  if (queueTransitionLocked.current || pendingMutations.current > 0) return;
                  navigateStep(index);
                  setReviewing(false);
                }}
                testID={`review-edit-${index}`}
                title={item.description}
                value={item.answer ? t(`workExecution.checklist.${item.answer}`) : null}
              />
            ))}
          </ListSection>
        ) : null}
        {saveError}
      </View>
      </PinnedFrame>
    );
  }

  const questionCount = draft.checklist.length;
  const detailsStep = step === questionCount;
  const evidenceStep = step >= questionCount + 1;
  const stepComplete = step < questionCount ? draft.checklist[step]?.answer != null : workDetailsComplete(draft, meterLocale);
  const navigationBlocked = saving || evidenceBusy || busy || saveFailed;
  const activeStage = evidenceStep ? 'evidence' : detailsStep ? 'details' : 'checks';
  const footer = evidenceStep ? <ActionDock
        primaryDisabled={navigationBlocked || !workReadyForReview(draft)}
        primaryLabel={t('workExecution.actions.review')}
        onPrimaryPress={() => {
          const current = draftRef.current;
          if (!queueTransitionLocked.current && evidenceBusyCount.current === 0 && pendingMutations.current === 0
            && !saveFailed && current && workReadyForReview(current)) setReviewing(true);
        }}
        primaryTestID="review-completion"
        secondaryDisabled={saving || evidenceBusy || busy}
        secondaryLabel={step > 0 ? t('actions.back') : undefined}
        onSecondaryPress={step > 0 ? () => navigateStep(step - 1) : undefined}
        secondaryTestID={step > 0 ? 'guided-previous' : undefined}
      /> : <ActionDock
        primaryDisabled={navigationBlocked || !stepComplete}
        primaryLabel={t('workExecution.guided.continue')}
        onPrimaryPress={() => {
          const current = draftRef.current;
          if (!current || saveFailed || (step < questionCount ? current.checklist[step]?.answer == null : !workDetailsComplete(current, meterLocale))) return;
          navigateStep(step + 1);
        }}
        primaryTestID="guided-continue"
        secondaryDisabled={saving || evidenceBusy || busy}
        secondaryLabel={step > 0 ? t('actions.back') : undefined}
        onSecondaryPress={step > 0 ? () => navigateStep(step - 1) : undefined}
        secondaryTestID={step > 0 ? 'guided-previous' : undefined}
      />;

  return (
    <PinnedFrame footer={footer} resetKey={String(step)}>
    <View style={styles.screen} testID="work-runner">
      <WorkTopBar
        closeControl={closeControl}
        progress={t('workExecution.guided.progress', { current: Math.min(step + 1, questionCount + 2), total: questionCount + 3 })}
        progressRef={progressTarget}
        saved={!saving && !saveFailed}
        title={draft.title}
      />
      <StepProgress current={step + 1} total={questionCount + 3} />
      <StepTransition direction={travel} stepKey={String(step)} style={styles.stepBody}>
      <View style={styles.tagRow}>
        <View style={[styles.tag, { backgroundColor: palette.infoBg, borderRadius: tokens.radius.pill }]} testID="guided-stage">
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.tagLabel, tokens.typography.footnote, { color: palette.actionPressed }]}>{t(`workExecution.guided.${activeStage}`)}</Text>
        </View>
        <Button
          onError={noop}
          disabled={busy}
          label={t(draft.pausedAt ? 'workExecution.actions.resume' : 'workExecution.actions.pause')}
          onPress={() => mutateLocalDraft((current, now) => pauseOrResumeDraft(current, now))}
          testID="pause-resume"
          variant="tertiary"
        />
      </View>
      {step < questionCount ? <View style={styles.stepBody} testID="guided-checks">
        {draft.checklist.map((item, index) => index === step ? (
          <View key={item.id} style={styles.stepBody} testID={`checklist-row-${index}`}>
            <View style={styles.question}>
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.heading, tokens.typography.title1, { color: palette.text }]}>{item.description}</Text>
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.body, styles.helper, { color: palette.mutedText }]}>
                {t('workExecution.guided.checksAnswered', { completed: draft.checklist.filter((entry) => entry.answer !== null).length, total: questionCount })}
              </Text>
            </View>
            <View accessibilityRole="radiogroup" style={styles.answerGrid}>
              {(['YES', 'NO'] as const).map((answer) => (
                <AnswerTile
                  accessibilityLabel={t('workExecution.checklist.answerLabel', { item: index + 1, answer: t(`workExecution.checklist.${answer}`) })}
                  disabled={busy}
                  key={answer}
                  label={t(`workExecution.checklist.${answer}`)}
                  onPress={() => { void mutateLocalDraft((current, now) => ({
                    ...current,
                    checklist: current.checklist.map((entry, currentIndex) => currentIndex === index ? { ...entry, answer } : entry) as unknown as WorkExecutionDraft['checklist'],
                    updatedAt: now,
                  })).catch(() => undefined); }}
                  selected={item.answer === answer}
                  testID={`checklist-${index}-${CHECKLIST_ANSWER_PRESENTATION_IDS[answer]}`}
                />
              ))}
            </View>
          </View>
        ) : null)}
      </View> : null}
      {detailsStep ? <View style={styles.stepBody} testID="guided-details">
      <View style={styles.question}>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.heading, tokens.typography.title1, { color: palette.text }]}>{t('workExecution.guided.details')}</Text>
        {!workDetailsComplete(draft, meterLocale) ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityLiveRegion="polite" style={[tokens.typography.body, styles.helper, { color: palette.mutedText }]}>{t('workExecution.guided.detailsIncomplete')}</Text> : null}
      </View>
      {meter ? (
        <View style={styles.fieldGroup}>
          <ListSection title={t('workExecution.meter.labelRequired')}>
            <FieldInput
              accessibilityLabel={t('workExecution.meter.labelRequired')}
              editable={!busy}
              icon="speedometer-outline"
              keyboardType="decimal-pad"
              onBlur={() => setMeterTouched(true)}
              onChangeText={(value) => { setMeterTouched(true); updateTextOverlay('meter', value, (current, now) => ({
                ...current,
                meter: current.meter ? { ...current.meter, value } : null,
                updatedAt: now,
              })); }}
              placeholder={t('workExecution.meter.placeholder')}
              testID="meter-input"
              value={textOverlays.meter?.value ?? meter.value}
            />
          </ListSection>
          {isGroupedMeterInput(enteredMeter, meterLocale) ? (
            <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.note, tokens.typography.footnote, { color: palette.critical }]} testID="meter-grouped-error">
              {t('workExecution.meter.groupedInput')}
            </Text>
          ) : meterTouched && !isValidMeterInput(enteredMeter, meterLocale) ? (
            <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.note, tokens.typography.footnote, { color: palette.critical }]} testID="meter-invalid-error">
              {t('workExecution.meter.invalid')}
            </Text>
          ) : null}
          {previousMeterReading !== null ? (
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.note, tokens.typography.footnote, { color: palette.mutedText }]} testID="meter-previous">
              {t('workExecution.meter.previous', { value: meterText(previousMeterReading) })}
            </Text>
          ) : null}
          {meterDelta !== null ? (
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.note, tokens.typography.footnote, { color: meterDelta < 0 ? palette.warning : palette.mutedText }]} testID="meter-delta">
              {t('workExecution.meter.delta', { value: `${meterDelta < 0 ? '−' : '+'}${meterText(Math.abs(meterDelta))}` })}
            </Text>
          ) : null}
        </View>
      ) : null}
      <ListSection footer={t('workExecution.time.captureHelp')}>
        <ToggleRow
          checked={draft.captureTimeEntry}
          disabled={busy}
          icon="timer-outline"
          label={t('workExecution.time.capture')}
          onPress={() => { void mutateLocalDraft((current, now) => ({
            ...current,
            captureTimeEntry: !current.captureTimeEntry,
            updatedAt: now,
          })).catch(() => undefined); }}
          testID="capture-time-entry"
        />
      </ListSection>
      <ListSection title={t('workExecution.comment.label')}>
        <FieldInput
          accessibilityLabel={t('workExecution.comment.label')}
          editable={!busy}
          icon="chatbubble-ellipses-outline"
          maxLength={10_000}
          multiline
          onChangeText={(comment) => { updateTextOverlay('comment', comment, (current, now) => ({
            ...current,
            comment,
            updatedAt: now,
          })); }}
          placeholder={t('workExecution.comment.placeholder')}
          testID="work-comment"
          value={textOverlays.comment?.value ?? draft.comment}
        />
      </ListSection>
      {inventoryItems.length > 0 ? (
        <ListSection footer={t('workExecution.inventory.description')} iconRows testID="inventory-consumption" title={t('workExecution.inventory.label')}>
          {inventoryItems.map((item) => {
            const selected = draft.inventoryConsumptions.find((entry) => entry.inventoryItemId === item.id);
            return (
              <View key={item.id}>
                <ToggleRow
                  checked={Boolean(selected)}
                  disabled={busy}
                  icon="cube-outline"
                  label={t('workExecution.inventory.item', { name: item.name, stock: item.currentStock, unit: item.unit })}
                  onPress={() => { void mutateLocalDraft((current, now) => {
                    const currentSelection = current.inventoryConsumptions.find((entry) => entry.inventoryItemId === item.id);
                    return {
                      ...current,
                      inventoryConsumptions: currentSelection
                        ? current.inventoryConsumptions.filter((entry) => entry.inventoryItemId !== item.id)
                        : [...current.inventoryConsumptions, { inventoryItemId: item.id, name: item.name, quantity: '1', expectedVersion: item.version }],
                      updatedAt: now,
                    };
                  }).catch(() => undefined); }}
                  testID={`inventory-toggle-${item.id}`}
                />
                {selected ? (
                  <FieldInput
                    accessibilityLabel={t('workExecution.inventory.quantity', { name: item.name })}
                    editable={!busy}
                    keyboardType="decimal-pad"
                    onChangeText={(quantity) => { updateTextOverlay(`quantity:${item.id}`, quantity, (current, now) => ({
                      ...current,
                      inventoryConsumptions: current.inventoryConsumptions.map((entry) => (
                        entry.inventoryItemId === item.id ? { ...entry, quantity: quantity.replace(',', '.') } : entry
                      )),
                      updatedAt: now,
                    })); }}
                    placeholder={t('workExecution.inventory.quantityPlaceholder')}
                    testID={`inventory-quantity-${item.id}`}
                    value={textOverlays[`quantity:${item.id}`]?.value ?? selected.quantity}
                  />
                ) : null}
              </View>
            );
          })}
        </ListSection>
      ) : null}
      </View> : null}
      {evidenceStep ? <View style={styles.stepBody} testID="guided-evidence">
      <View style={styles.question}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.heading, tokens.typography.title1, { color: palette.text }]}>{t('workExecution.evidence.title')}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.body, styles.helper, { color: palette.mutedText }]}>{t('workExecution.evidence.count', { count: evidenceItems.length, maximum: MAX_EVIDENCE_ITEMS })}</Text>
      </View>
      <ListSection>
        {[
          <ListRow
            busy={evidenceBusy}
            disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
            icon="camera-outline"
            key="photo"
            onPress={() => setCameraOpen(true)}
            testID="add-evidence"
            title={t('workExecution.camera.add')}
          />,
          ...(onProtectDocument ? [<ListRow
            busy={evidenceBusy}
            disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
            icon="document-outline"
            key="document"
            onPress={() => appendProtectedEvidence(onProtectDocument)}
            testID="add-document-evidence"
            title={t('workExecution.evidence.addDocument')}
          />] : []),
          ...(onProtectSignature ? [<ListRow
            busy={evidenceBusy}
            disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
            icon="create-outline"
            key="signature"
            onPress={() => setSignatureOpen(true)}
            testID="add-signature-evidence"
            title={t('workExecution.evidence.addSignature')}
          />] : []),
        ]}
      </ListSection>
      {evidenceItems.length > 0 ? (
        <ListSection iconRows testID="evidence-list">
          {evidenceItems.map((evidence, index) => {
            const kind = evidence.kind ?? 'PHOTO';
            const kindLabel = t(`workExecution.evidence.kind.${kind}`);
            // Only a PDF has a name worth reading; a photo or signature is identified by what it is and when it was taken.
            const named = kind === 'FILE' && evidence.displayName ? evidence.displayName : null;
            const title = named ?? kindLabel;
            const takenAt = formatLocalizedDateTime(evidence.createdAt, meterLocale, { timeStyle: 'short' });
            const subtitle = [named ? kindLabel : null, takenAt === INVALID_LOCALIZED_VALUE ? null : takenAt].filter(Boolean).join(' · ');
            const confirming = removeCandidate === evidence.localId;
            return (
              <View key={evidence.localId} testID={`evidence-item-${index}`}>
                <View style={styles.evidenceRow}>
                  <View style={[styles.evidenceIcon, { backgroundColor: palette.infoBg }]}>
                    <Ionicons accessible={false} color={palette.action} name={EVIDENCE_KIND_ICONS[kind]} size={18} />
                  </View>
                  <View style={styles.grow}>
                    <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.body, { color: palette.text }]}>{title}</Text>
                    {subtitle ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.subhead, { color: palette.mutedText }]}>{subtitle}</Text> : null}
                    {kind === 'FILE' ? (
                      <Text
                        maxFontSizeMultiplier={tokens.type.maximumScale}
                        style={[tokens.typography.subhead, { color: palette.mutedText }]}
                        testID={`evidence-size-${index}`}
                      >
                        {t('workExecution.evidence.size', { size: formatLocalizedFileSize(evidence.plaintextByteSize, meterLocale) })}
                      </Text>
                    ) : null}
                  </View>
                  {confirming ? null : (
                    <Button
                      onError={noop}
                      accessibilityLabel={t('workExecution.evidence.removeNamed', { name: title })}
                      busy={evidenceBusy}
                      disabled={busy}
                      label={t('workExecution.evidence.remove')}
                      onPress={() => setRemoveCandidate(evidence.localId)}
                      testID={`remove-evidence-${index}`}
                      variant="tertiary"
                    />
                  )}
                </View>
                {confirming ? (
                  <View style={styles.removeConfirm} testID={`remove-evidence-confirm-${index}`}>
                    <Text accessibilityLiveRegion="assertive" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.body, { color: palette.critical }]}>
                      {t('workExecution.evidence.removeConfirmTitle')}
                    </Text>
                    <Button
                      onError={noop}
                      disabled={busy}
                      label={t('workExecution.evidence.removeConfirm')}
                      onPress={async () => { await removeProtectedEvidence(evidence.localId); setRemoveCandidate(null); }}
                      testID={`confirm-remove-evidence-${index}`}
                      variant="danger"
                    />
                    <Button
                      disabled={evidenceBusy}
                      label={t('actions.cancel')}
                      onPress={() => setRemoveCandidate(null)}
                      testID={`cancel-remove-evidence-${index}`}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </ListSection>
      ) : null}
      {evidenceMutationError ? (
        <Text
          accessibilityRole="alert"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.body, { color: palette.critical }]}
          testID="evidence-mutation-error"
        >
          {t(evidenceMutationError === 'LIMIT_REACHED'
            ? 'workExecution.evidence.limitReached'
            : 'workExecution.evidence.updateFailed')}
        </Text>
      ) : null}
      {evidenceItems.length === 0 ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.guided.evidenceRequired')}</Text> : null}
      {evidenceItems.length > 0 ? <SuccessNotice message={t('workExecution.evidence.protected')} testID="evidence-ready" /> : null}
      </View> : null}
      </StepTransition>
      {saveError}
    </View>
    </PinnedFrame>
  );
}

const styles = StyleSheet.create({
  answerGrid: { flexDirection: 'row', gap: 12 },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, gap: 16, padding: 16 },
  chips: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  evidenceIcon: { alignItems: 'center', borderRadius: 8, height: 32, justifyContent: 'center', width: 32 },
  evidenceRow: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 60, paddingEnd: 8, paddingStart: 14, paddingVertical: 10 },
  fieldGroup: { gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  heading: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  helper: { textAlign: 'auto', writingDirection: 'auto' },
  link: { fontSize: 16, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  note: { paddingHorizontal: 16, textAlign: 'auto', writingDirection: 'auto' },
  overview: { gap: 16 },
  question: { gap: 8, paddingHorizontal: 4 },
  removeConfirm: { gap: 8, paddingBottom: 12, paddingHorizontal: 14 },
  screen: { gap: 16 },
  stepBody: { gap: 16 },
  tag: { alignItems: 'center', flexShrink: 1, height: 28, justifyContent: 'center', paddingHorizontal: 12 },
  tagLabel: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  tagRow: { alignItems: 'center', flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
  title: { fontSize: 20, fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
