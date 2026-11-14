import { createEvidenceDiagnostics, safeEvidenceMutationError, type EvidenceDiagnosticSink } from '@/evidence/diagnostics';
import { useEffect, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, type Text as RNText, TextInput, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import { EvidenceCamera } from './EvidenceCamera';
import { EvidenceSignature } from './EvidenceSignature';
import { SyncCenter } from './SyncCenter';
import { ActionDock } from './ActionDock';
import { Button } from './Button';
import { ContainerTransition } from './motion';
import { ListRow, ListSection } from './ListSection';
import { PinnedFrame } from './PinnedFrame';
import { StatusLabel } from './StatusLabel';
import { StepProgress } from './StepProgress';
import { focusAccessibilityTarget } from '@/accessibility/focus';
import { useAppTheme } from '@/design/theme';
import { firstRequiredWorkStep, workDetailsComplete, workReadyForReview } from '@/design/workSteps';
import { resolveResponsiveLayout } from '@/design/responsive';
import { formatLocalizedDateTime, formatLocalizedFileSize, formatLocalizedNumber } from '@/presentation/localizedFormatters';
import {
  pauseOrResumeDraft,
  activeElapsedSecondsAt,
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
  presentationActive?: boolean;
  onEvidenceBusyChange?(busy: boolean): void;
  // Last recorded meter value and work-order facts: online detail first, else the offline snapshot; either may be absent.
  previousMeterReading?: number | null;
  meterUnit?: 'HOURS' | null;
  summary?: { priority: string; dueDate: string | null; description: string | null } | null;
  initiallyOpened?: boolean;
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
  presentationActive = true,
  initiallyOpened = false,
  onEvidenceBusyChange,
  previousMeterReading = null,
  meterUnit = null,
  summary = null,
}: WorkExecutionRunnerProps) {
  const { t, i18n } = useTranslation();
  const progressTarget = useRef<RNText>(null);
  const { width, height, fontScale } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const [openedByUser, setOpened] = useState(Boolean(initialDraft) || initiallyOpened);
  const [localDraft, setLocalDraft] = useState<WorkExecutionDraft | null>(initialDraft);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [step, setStep] = useState(() => firstRequiredWorkStep(initialDraft));
  const stepRef = useRef(step);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [textOverlays, setTextOverlays] = useState<Record<string, { ticket: number; value: string }>>({});
  const textTicket = useRef(0);
  const pendingMutations = useRef(0);
  const [busy, setBusy] = useState(false);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const [evidenceMutationError, setEvidenceMutationError] = useState<EvidenceMutationError | null>(null);
  const evidenceBusyCount = useRef(0);
  const draftMutationTail = useRef<Promise<void>>(Promise.resolve());
  const queueTransitionLocked = useRef(false);
  const draftRef = useRef<WorkExecutionDraft | null>(initialDraft);
  const responsive = resolveResponsiveLayout({ width, height, fontScale });
  const useHorizontalHeader = (width >= 360 && fontScale <= 1.3) || responsive.columns > 1;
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
    stepRef.current = next;
    setStep(next);
  };

  if (!cachedWork && !draft) {
  return (
      <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="offline-no-cache">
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
          backgroundColor: pressed ? palette.border : palette.surface,
          borderColor: palette.border,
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
    return (
      <PinnedFrame footer={!denied && writeEnabled ? (
        <Button operational variant="primary" busy={saving} label={t('workExecution.actions.start')} onPress={() => { void begin().catch(() => undefined); }} testID="start-work" />
      ) : undefined}>
        <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-detail">
          <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
          {summary ? (
            <View style={styles.chips}>
              <StatusLabel label={t(`field.priority.${summary.priority}`)} tone={priorityTone} />
              {summary.dueDate ? <StatusLabel icon="calendar-outline" label={formatLocalizedDateTime(summary.dueDate, locale, { dateStyle: 'medium' })} tone="neutral" /> : null}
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
                  <ListRow icon="checkmark-circle-outline" key={item.id} testID={`work-overview-check-${index}`} title={item.description} />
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
        <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-detail">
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
        <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-read-only-detail">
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
    return <PinnedFrame><SyncCenter state={draft.status} /></PinnedFrame>;
  }
  const meter = draft.meter;
  const meterLocale = i18n.resolvedLanguage ?? i18n.language;
  const meterText = (value: number) => {
    const formatted = formatLocalizedNumber(value, meterLocale, { maximumFractionDigits: 3 });
    return meterUnit === 'HOURS' ? t('workExecution.meter.hours', { value: formatted }) : formatted;
  };
  // Same acceptance rule as the details step, so a half-typed value shows no delta.
  const enteredMeter = textOverlays.meter?.value ?? meter?.value ?? '';
  const meterDelta = meter && previousMeterReading !== null && /^\d+(?:[.,]\d{1,3})?$/.test(enteredMeter)
    // Rounded to the displayed precision so a sub-display difference never reads as "−0".
    ? Math.round((Number(enteredMeter.replace(',', '.')) - previousMeterReading) * 1000) / 1000
    : null;
  if (cameraOpen && presentationActive) {
    return <PinnedFrame><EvidenceCamera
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
    return <PinnedFrame><EvidenceSignature
      onCancel={() => setSignatureOpen(false)}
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
          primaryLabel={t('workExecution.actions.submit')}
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
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="completion-review">
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('workExecution.review.title')}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityLiveRegion="polite" style={[styles.body, { color: palette.mutedText }]} ref={progressTarget} testID="guided-progress">{t('workExecution.guided.progress', { current: draft.checklist.length + 3, total: draft.checklist.length + 3 })}</Text>
        {meter ? (
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.review.summary', {
            completed: draft.checklist.filter((item) => item.answer !== null).length,
            meter: meter.value,
          })}</Text>
        ) : draft.checklist.length > 0 ? (
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.review.checklistSummary', {
            completed: draft.checklist.filter((item) => item.answer !== null).length,
          })}</Text>
        ) : null}
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="review-elapsed-summary">
          {t('workExecution.review.elapsedSummary', {
            hours: Math.floor(elapsedSeconds / 3_600),
            minutes: Math.floor((elapsedSeconds % 3_600) / 60),
          })}
        </Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="review-evidence-summary">
          {t('workExecution.review.evidenceSummary', { count: evidenceItems.length })}
        </Text>
        {draft.checklist.map((item, index) => <View key={item.id} style={[styles.reviewAnswer, { borderColor: palette.border }]}>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]}>{item.description}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.action }]}>{item.answer ? t(`workExecution.checklist.${item.answer}`) : ''}</Text>
          <Button onError={noop} accessibilityLabel={`${t('workExecution.guided.editAnswers')}: ${item.description}`} disabled={busy || evidenceBusy} label={t('workExecution.guided.editAnswers')} testID={`review-edit-${index}`} onPress={() => {
            if (queueTransitionLocked.current || pendingMutations.current > 0) return;
            navigateStep(index);
            setReviewing(false);
          }} />
        </View>)}
        {saveError}
      </View>
      </PinnedFrame>
    );
  }

  const questionCount = draft.checklist.length;
  const detailsStep = step === questionCount;
  const evidenceStep = step >= questionCount + 1;
  const stepComplete = step < questionCount ? draft.checklist[step]?.answer != null : workDetailsComplete(draft);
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
        secondaryLabel={step > 0 ? t('workExecution.guided.previous') : undefined}
        onSecondaryPress={step > 0 ? () => navigateStep(step - 1) : undefined}
        secondaryTestID={step > 0 ? 'guided-previous' : undefined}
      /> : <ActionDock
        primaryDisabled={navigationBlocked || !stepComplete}
        primaryLabel={t('workExecution.guided.continue')}
        onPrimaryPress={() => {
          const current = draftRef.current;
          if (!current || saveFailed || (step < questionCount ? current.checklist[step]?.answer == null : !workDetailsComplete(current))) return;
          navigateStep(step + 1);
        }}
        primaryTestID="guided-continue"
        secondaryDisabled={saving || evidenceBusy || busy}
        secondaryLabel={step > 0 ? t('workExecution.guided.previous') : undefined}
        onSecondaryPress={step > 0 ? () => navigateStep(step - 1) : undefined}
        secondaryTestID={step > 0 ? 'guided-previous' : undefined}
      />;

  return (
    <PinnedFrame footer={footer} resetKey={String(step)}>
    <ContainerTransition
      identity={`${visible.companyId}:${visible.principalId}:${visible.authzVersion}:${visible.facilityId}:${visible.localId}`}
      radius={evidenceStep ? 24 : 16}
      kind="step"
      stateKey={`${draft.status}:${step}:${reviewing ? 'review' : 'guided'}`}
      style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}
      testID="work-runner"
    >
      <View style={[styles.header, useHorizontalHeader && styles.tabletHeader]}>
        <View style={styles.grow}>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('workExecution.guided.title')}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{draft.title} · {draft.assetName}</Text>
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
      <StepProgress current={step + 1} total={questionCount + 3} />
      <View style={styles.progressRow}>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityLiveRegion="polite" style={[styles.body, { color: palette.mutedText }]} ref={progressTarget} testID="guided-progress">
          {t('workExecution.guided.progress', { current: Math.min(step + 1, questionCount + 2), total: questionCount + 3 })} · {t(`workExecution.guided.${activeStage}`)}
        </Text>
      </View>
      {step < questionCount ? <View style={styles.stack} testID="guided-checks">
        {draft.checklist.map((item, index) => index === step ? (
          <View key={item.id} style={[styles.row, { borderColor: palette.border, minHeight: tokens.size.minimumOperationalRow }]} testID={`checklist-row-${index}`}>
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.question, { color: palette.text }]}>{item.description}</Text>
            <View style={styles.answerGroup}>
              {(['YES', 'NO'] as const).map((answer) => (
                <Pressable
                  accessibilityLabel={t('workExecution.checklist.answerLabel', { item: index + 1, answer: t(`workExecution.checklist.${answer}`) })}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: item.answer === answer }}
                  disabled={busy}
                  key={answer}
                  onPress={() => { void mutateLocalDraft((current, now) => ({
                    ...current,
                    checklist: current.checklist.map((entry, currentIndex) => currentIndex === index ? { ...entry, answer } : entry) as unknown as WorkExecutionDraft['checklist'],
                    updatedAt: now,
                  })).catch(() => undefined); }}
                  style={[styles.answer, {
                    backgroundColor: item.answer === answer ? palette.background : palette.surface,
                    borderColor: item.answer === answer ? palette.focus : palette.border,
                    borderWidth: item.answer === answer ? tokens.accessibility.focusIndicatorWidth : 1,
                    minHeight: tokens.size.answer,
                    minWidth: tokens.size.minimumTouchTarget,
                  }]}
                  testID={`checklist-${index}-${CHECKLIST_ANSWER_PRESENTATION_IDS[answer]}`}
                >
                  <Ionicons accessible={false} importantForAccessibility="no" name={item.answer === answer ? 'checkmark-circle-outline' : 'radio-button-off'} size={24} color={item.answer === answer ? palette.action : palette.mutedText} />
                  <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: item.answer === answer ? palette.action : palette.text, fontSize: 16, fontWeight: '800', flexShrink: 1 }}>{t(`workExecution.checklist.${answer}`)}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null)}
      </View> : null}
      {detailsStep ? <View style={styles.detailStack} testID="guided-details">
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('workExecution.guided.details')}</Text>
      {!workDetailsComplete(draft) ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} accessibilityLiveRegion="polite" style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.guided.detailsIncomplete')}</Text> : null}
      {meter ? (
        <>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t('workExecution.meter.label')}</Text>
          <TextInput
            accessibilityLabel={t('workExecution.meter.label')}
            editable={!busy}
            keyboardType="decimal-pad"
            onChangeText={(value) => { updateTextOverlay('meter', value, (current, now) => ({
              ...current,
              meter: current.meter ? { ...current.meter, value } : null,
              updatedAt: now,
            })); }}
            placeholder={t('workExecution.meter.placeholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, { borderColor: palette.fieldBorder, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
            testID="meter-input"
            value={textOverlays.meter?.value ?? meter.value}
          />
          {previousMeterReading !== null ? (
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="meter-previous">
              {t('workExecution.meter.previous', { value: meterText(previousMeterReading) })}
            </Text>
          ) : null}
          {meterDelta !== null ? (
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: meterDelta < 0 ? palette.warning : palette.mutedText }]} testID="meter-delta">
              {t('workExecution.meter.delta', { value: `${meterDelta < 0 ? '−' : '+'}${meterText(Math.abs(meterDelta))}` })}
            </Text>
          ) : null}
        </>
      ) : null}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: draft.captureTimeEntry }}
        disabled={busy}
        onPress={() => { void mutateLocalDraft((current, now) => ({
          ...current,
          captureTimeEntry: !current.captureTimeEntry,
          updatedAt: now,
        })).catch(() => undefined); }}
        style={[styles.toggleRow, { borderColor: palette.border, minHeight: tokens.size.minimumOperationalRow }]}
        testID="capture-time-entry"
      >
        <View style={[styles.checkbox, {
          backgroundColor: draft.captureTimeEntry ? palette.action : palette.surface,
          borderColor: draft.captureTimeEntry ? palette.focus : palette.border,
          borderWidth: draft.captureTimeEntry ? tokens.accessibility.focusIndicatorWidth : 2,
        }]} />
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.rowLabel, { color: palette.text }]}>{t('workExecution.time.capture')}</Text>
      </Pressable>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t('workExecution.comment.label')}</Text>
      <TextInput
        accessibilityLabel={t('workExecution.comment.label')}
        editable={!busy}
        maxLength={10_000}
        multiline
        onChangeText={(comment) => { updateTextOverlay('comment', comment, (current, now) => ({
          ...current,
          comment,
          updatedAt: now,
        })); }}
        placeholder={t('workExecution.comment.placeholder')}
        placeholderTextColor={palette.mutedText}
        style={[styles.input, styles.comment, { borderColor: palette.fieldBorder, color: palette.text }]}
        testID="work-comment"
        value={textOverlays.comment?.value ?? draft.comment}
      />
      {inventoryItems.length > 0 ? (
        <View style={styles.stack} testID="inventory-consumption">
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t('workExecution.inventory.label')}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.inventory.description')}</Text>
          {inventoryItems.map((item) => {
            const selected = draft.inventoryConsumptions.find((entry) => entry.inventoryItemId === item.id);
            return (
              <View key={item.id} style={[styles.inventoryRow, { borderColor: palette.border }]}>
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: Boolean(selected) }}
                  disabled={busy}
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
                  style={[styles.toggleRow, { minHeight: tokens.size.minimumOperationalRow }]}
                  testID={`inventory-toggle-${item.id}`}
                >
                  <View style={[styles.checkbox, {
                    backgroundColor: selected ? palette.action : palette.surface,
                    borderColor: selected ? palette.focus : palette.border,
                    borderWidth: selected ? tokens.accessibility.focusIndicatorWidth : 2,
                  }]} />
                  <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.rowLabel, { color: palette.text }]}>{t('workExecution.inventory.item', { name: item.name, stock: item.currentStock, unit: item.unit })}</Text>
                </Pressable>
                {selected ? (
                  <TextInput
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
                    placeholderTextColor={palette.mutedText}
                    style={[styles.input, { borderColor: palette.fieldBorder, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
                    testID={`inventory-quantity-${item.id}`}
                    value={textOverlays[`quantity:${item.id}`]?.value ?? selected.quantity}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
      </View> : null}
      {evidenceStep ? <View style={styles.detailStack} testID="guided-evidence">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{t('workExecution.evidence.title')}</Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.evidence.count', { count: evidenceItems.length, maximum: MAX_EVIDENCE_ITEMS })}</Text>
      <Button
        onError={noop}
        busy={evidenceBusy}
        disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        icon="camera-outline"
        label={t('workExecution.camera.add')}
        onPress={() => setCameraOpen(true)}
        testID="add-evidence"
      />
      {onProtectDocument ? <Button
        onError={noop}
        busy={evidenceBusy}
        disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        icon="document-outline"
        label={t('workExecution.evidence.addDocument')}
        onPress={() => appendProtectedEvidence(onProtectDocument)}
        testID="add-document-evidence"
      /> : null}
      {onProtectSignature ? <Button
        onError={noop}
        busy={evidenceBusy}
        disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        icon="create-outline"
        label={t('workExecution.evidence.addSignature')}
        onPress={() => setSignatureOpen(true)}
        testID="add-signature-evidence"
      /> : null}
      {evidenceItems.map((evidence, index) => (
        <View key={evidence.localId} style={[styles.evidenceRow, { borderColor: palette.border }]} testID={`evidence-item-${index}`}>
          <Ionicons accessible={false} color={palette.action} name={EVIDENCE_KIND_ICONS[evidence.kind ?? 'PHOTO']} size={24} />
          <View style={styles.grow}>
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.rowLabel, { color: palette.text }]}>{evidence.displayName ?? t(`workExecution.evidence.kind.${evidence.kind ?? 'PHOTO'}`)}</Text>
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t(`workExecution.evidence.kind.${evidence.kind ?? 'PHOTO'}`)}</Text>
            <Text
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.body, { color: palette.mutedText }]}
              testID={`evidence-size-${index}`}
            >
              {t('workExecution.evidence.size', {
                size: formatLocalizedFileSize(
                  evidence.plaintextByteSize,
                  i18n.resolvedLanguage ?? i18n.language,
                ),
              })}
            </Text>
          </View>
          <Button
            onError={noop}
            accessibilityLabel={t('workExecution.evidence.removeNamed', {
              name: evidence.displayName ?? t(`workExecution.evidence.kind.${evidence.kind ?? 'PHOTO'}`),
            })}
            busy={evidenceBusy}
            disabled={busy}
            label={t('workExecution.evidence.remove')}
            onPress={() => removeProtectedEvidence(evidence.localId)}
            testID={`remove-evidence-${index}`}
          />
        </View>
      ))}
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
      {evidenceItems.length > 0 ? <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.success }]} testID="evidence-ready">{t('workExecution.evidence.protected')}</Text> : null}
      </View> : null}
      {saveError}
      {!saving && !saveFailed ? (
        <View style={styles.savedRow}>
          <Ionicons accessible={false} color={palette.success} name="checkmark-circle" size={20} />
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, styles.savedLabel, { color: palette.success }]} testID="guided-saved">{t('workExecution.guided.savedLocally')}</Text>
        </View>
      ) : null}
    </ContainerTransition>
    </PinnedFrame>
  );
}

const styles = StyleSheet.create({
  answer: { alignItems: 'center', alignSelf: 'stretch', flexDirection: 'row', gap: 12, borderRadius: 14, paddingHorizontal: 20, paddingVertical: 14 },
  answerGroup: { gap: 12, alignSelf: 'stretch' },
  detailStack: { gap: 16 },
  progressRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 16, rowGap: 4 },
  question: { fontSize: 24, lineHeight: 32, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  stages: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stage: { flexGrow: 1, borderBottomWidth: 3, paddingVertical: 8 },
  reviewAnswer: { borderBottomWidth: 1, gap: 8, paddingBottom: 12 },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 16, padding: 16 },
  checkbox: { borderRadius: 4, borderWidth: 2, height: 22, width: 22 },
  comment: { minHeight: 88, paddingTop: 12, textAlignVertical: 'top' },
  grow: { flex: 1, minWidth: 180 },
  header: { alignItems: 'stretch', gap: 12 },
  input: { borderRadius: 10, borderWidth: 1, fontSize: 18, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  inventoryRow: { borderBottomWidth: 1, gap: 8, paddingBottom: 8 },
  evidenceRow: { alignItems: 'center', borderBottomWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingBottom: 8 },
  label: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  link: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  row: { gap: 16, paddingVertical: 8 },
  rowLabel: { flex: 1, fontSize: 16, fontWeight: '700', minWidth: 160, textAlign: 'auto', writingDirection: 'auto' },
  savedLabel: { flexShrink: 1 },
  savedRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  chips: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 8 },
  tabletHeader: { alignItems: 'center', flexDirection: 'row' },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  toggleRow: { alignItems: 'center', flexDirection: 'row', gap: 12 },
});
