import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { EvidenceCamera } from './EvidenceCamera';
import { EvidenceSignature } from './EvidenceSignature';
import { SyncCenter } from './SyncCenter';
import { useAppTheme } from '@/design/theme';
import { resolveResponsiveLayout } from '@/design/responsive';
import { formatLocalizedFileSize } from '@/presentation/localizedFormatters';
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

export const REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET = 12;

type EvidenceMutationError = 'LIMIT_REACHED' | 'UPDATE_FAILED';

const CHECKLIST_ANSWER_PRESENTATION_IDS = {
  YES: 'affirmative',
  NO: 'negative',
} as const;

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
  onProtectDocument?(): Promise<EvidenceRecord | null>;
  onProtectSignature?(target: View): Promise<EvidenceRecord>;
  onQueue(draft: WorkExecutionDraft): Promise<WorkExecutionDraft>;
  captureOverride?(): CameraCapturedPicture | null;
  writeEnabled?: boolean;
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
    ? `${work.companyId}:${work.principalId}:${work.authzVersion}:${work.facilityId}:${work.localId}`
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
  onProtectDocument,
  onProtectSignature,
  onQueue,
  inventoryItems = [],
  captureOverride,
  writeEnabled = true,
}: WorkExecutionRunnerProps) {
  const { t, i18n } = useTranslation();
  const { width, height, fontScale } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const [openedByUser, setOpened] = useState(Boolean(initialDraft));
  const [localDraft, setLocalDraft] = useState<WorkExecutionDraft | null>(initialDraft);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const [evidenceMutationError, setEvidenceMutationError] = useState<EvidenceMutationError | null>(null);
  const evidenceBusyCount = useRef(0);
  const draftMutationTail = useRef<Promise<void>>(Promise.resolve());
  const queueTransitionLocked = useRef(false);
  const draftRef = useRef<WorkExecutionDraft | null>(initialDraft);
  const responsive = resolveResponsiveLayout({ width, height, fontScale });
  const useHorizontalHeader = responsive.columns > 1;
  const denied = role === 'VIEWER' || role === 'REQUESTER';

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
    } catch (error) {
      if (draftRef.current === next) draftRef.current = previous;
      setLocalDraft((current) => current === next ? previous : current);
      throw error;
    }
  };
  const serializeDraftMutation = <T,>(mutation: () => Promise<T>): Promise<T> => {
    const operation = draftMutationTail.current.then(mutation, mutation);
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
    setEvidenceBusy(true);
    setEvidenceMutationError(null);
  };
  const endEvidenceMutation = () => {
    evidenceBusyCount.current = Math.max(0, evidenceBusyCount.current - 1);
    if (evidenceBusyCount.current === 0) setEvidenceBusy(false);
  };
  const appendProtectedEvidence = async (protect: () => Promise<EvidenceRecord | null>): Promise<void> => {
    if (queueTransitionLocked.current) return;
    beginEvidenceMutation();
    let protectedEvidence: EvidenceRecord | null = null;
    let discardAttempted = false;
    try {
      await serializeDraftMutation(async () => {
        protectedEvidence = await protect();
        if (!protectedEvidence) return;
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
      });
    } catch (error) {
      if (protectedEvidence && !discardAttempted) {
        discardAttempted = true;
        try { await onDiscardEvidence(protectedEvidence); } catch { /* Durable cleanup remains retry-owned. */ }
      }
      setEvidenceMutationError(error instanceof Error && error.message === 'EVIDENCE_LIMIT_REACHED'
        ? 'LIMIT_REACHED'
        : 'UPDATE_FAILED');
      throw new Error('EVIDENCE_DRAFT_MUTATION_FAILED');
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
        if (!current || current.status !== 'LOCAL_DRAFT') throw new Error('WORK_DRAFT_MUTATION_STALE');
        const queued = await onQueue(current);
        if (!sameDraftScope(current, queued) || queued.status !== 'PENDING_EVIDENCE') {
          throw new Error('WORK_QUEUE_TRANSITION_INVALID');
        }
        draftRef.current = queued;
        setLocalDraft(queued);
      });
    } catch (error) {
      queueTransitionLocked.current = false;
      throw error;
    } finally {
      setBusy(false);
    }
  };
  const begin = async () => {
    if (!cachedWork || denied || queueTransitionLocked.current) return;
    if (draftRef.current !== null) throw new Error('WORK_DRAFT_MUTATION_STALE');
    await commitDraftUpdate(startDraft(cachedWork, new Date().toISOString()), null);
  };

  if (!cachedWork && !draft) {
    return (
      <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="offline-no-cache">
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('states.offlineNoCache.title')}</Text>
        <Text style={[styles.body, { color: palette.mutedText }]}>{t('states.offlineNoCache.description')}</Text>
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
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.link, { color: palette.action }]}>{t('workExecution.card.open')}</Text>
      </Pressable>
    );
  }
  if (!draft) {
    return (
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-detail">
        <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
        {denied ? (
          <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="work-mutation-denied">{t(`workExecution.denied.${role}`)}</Text>
        ) : !writeEnabled ? (
          <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.warning }]} testID="work-read-only">
            {t('accountAccess.readOnly.workMutationPaused')}
          </Text>
        ) : (
          <PrimaryAction label={t('workExecution.actions.start')} onPress={begin} testID="start-work" />
        )}
      </View>
    );
  }
  if (denied) {
    return (
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-detail">
        <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
        <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="work-mutation-denied">{t(`workExecution.denied.${role}`)}</Text>
      </View>
    );
  }
  if (!writeEnabled) {
    return (
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-read-only-detail">
        <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{visible.title}</Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{visible.assetName}</Text>
        <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.warning }]}>
          {t('accountAccess.readOnly.workMutationPaused')}
        </Text>
      </View>
    );
  }
  if (draft.status !== 'LOCAL_DRAFT') {
    return <SyncCenter state={draft.status} />;
  }
  const meter = draft.meter;
  if (cameraOpen) {
    return <EvidenceCamera
      {...(captureOverride ? { captureOverride } : {})}
      onCancel={() => setCameraOpen(false)}
      onPlaintextCleanupFailure={onCaptureCleanupFailure}
      onUsePhoto={async (picture) => {
        await appendProtectedEvidence(() => onProtectPhoto(picture.uri));
        if (draftRef.current?.status === 'LOCAL_DRAFT') {
          setCameraOpen(false);
        }
      }}
    />;
  }
  if (signatureOpen && onProtectSignature) {
    return <EvidenceSignature
      onCancel={() => setSignatureOpen(false)}
      onUseSignature={async (target) => {
        await appendProtectedEvidence(() => onProtectSignature(target));
        if (draftRef.current?.status === 'LOCAL_DRAFT') {
          setSignatureOpen(false);
        }
      }}
    />;
  }
  if (reviewing) {
    const elapsedSeconds = activeElapsedSecondsAt(draft, new Date().toISOString());
    return (
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="completion-review">
        <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('workExecution.review.title')}</Text>
        {meter ? (
          <Text style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.review.summary', {
            completed: draft.checklist.filter((item) => item.answer !== null).length,
            meter: meter.value,
          })}</Text>
        ) : draft.checklist.length > 0 ? (
          <Text style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.review.checklistSummary', {
            completed: draft.checklist.filter((item) => item.answer !== null).length,
          })}</Text>
        ) : null}
        <Text style={[styles.body, { color: palette.mutedText }]} testID="review-elapsed-summary">
          {t('workExecution.review.elapsedSummary', {
            hours: Math.floor(elapsedSeconds / 3_600),
            minutes: Math.floor((elapsedSeconds % 3_600) / 60),
          })}
        </Text>
        <Text style={[styles.body, { color: palette.mutedText }]} testID="review-evidence-summary">
          {t('workExecution.review.evidenceSummary', { count: evidenceItems.length })}
        </Text>
        <PrimaryAction
          busy={busy}
          disabled={evidenceBusy}
          label={t('workExecution.actions.submit')}
          onPress={() => { void queueLatestDraft().catch(() => undefined); }}
          testID="offline-submit"
        />
        <SecondaryAction
          busy={busy}
          disabled={evidenceBusy}
          label={t('actions.back')}
          onPress={() => {
            if (!queueTransitionLocked.current && evidenceBusyCount.current === 0) setReviewing(false);
          }}
          testID="review-back"
        />
      </View>
    );
  }

  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-runner">
      <View style={[styles.header, useHorizontalHeader && styles.tabletHeader]}>
        <View style={styles.grow}>
          <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{draft.title}</Text>
          <Text style={[styles.body, { color: palette.mutedText }]}>{draft.assetName}</Text>
        </View>
        <SecondaryAction
          disabled={busy}
          label={t(draft.pausedAt ? 'workExecution.actions.resume' : 'workExecution.actions.pause')}
          onPress={() => mutateLocalDraft((current, now) => pauseOrResumeDraft(current, now))}
          testID="pause-resume"
        />
      </View>
      <View accessibilityRole="list" style={styles.stack}>
        {draft.checklist.map((item, index) => (
          <View accessibilityRole="summary" key={item.id} style={[styles.row, { borderColor: palette.border, minHeight: tokens.size.minimumOperationalRow }]} testID={`checklist-row-${index}`}>
            <Text style={[styles.rowLabel, { color: palette.text }]}>{item.description}</Text>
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
                    backgroundColor: item.answer === answer ? palette.action : palette.surface,
                    borderColor: item.answer === answer ? palette.focus : palette.border,
                    borderWidth: item.answer === answer ? tokens.accessibility.focusIndicatorWidth : 1,
                    minHeight: tokens.size.minimumTouchTarget,
                    minWidth: tokens.size.minimumTouchTarget,
                  }]}
                  testID={`checklist-${index}-${CHECKLIST_ANSWER_PRESENTATION_IDS[answer]}`}
                >
                  <Text style={{ color: item.answer === answer ? palette.onAction : palette.text, fontWeight: '800' }}>{t(`workExecution.checklist.${answer}`)}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ))}
      </View>
      {meter ? (
        <>
          <Text style={[styles.label, { color: palette.text }]}>{t('workExecution.meter.label')}</Text>
          <TextInput
            accessibilityLabel={t('workExecution.meter.label')}
            editable={!busy}
            keyboardType="decimal-pad"
            onChangeText={(value) => { void mutateLocalDraft((current, now) => ({
              ...current,
              meter: current.meter ? { ...current.meter, value } : null,
              updatedAt: now,
            })).catch(() => undefined); }}
            placeholder={t('workExecution.meter.placeholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, { borderColor: palette.border, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
            testID="meter-input"
            value={meter.value}
          />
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
        <Text style={[styles.rowLabel, { color: palette.text }]}>{t('workExecution.time.capture')}</Text>
      </Pressable>
      <Text style={[styles.label, { color: palette.text }]}>{t('workExecution.comment.label')}</Text>
      <TextInput
        accessibilityLabel={t('workExecution.comment.label')}
        editable={!busy}
        maxLength={10_000}
        multiline
        onChangeText={(comment) => { void mutateLocalDraft((current, now) => ({
          ...current,
          comment,
          updatedAt: now,
        })).catch(() => undefined); }}
        placeholder={t('workExecution.comment.placeholder')}
        placeholderTextColor={palette.mutedText}
        style={[styles.input, styles.comment, { borderColor: palette.border, color: palette.text }]}
        testID="work-comment"
        value={draft.comment}
      />
      {inventoryItems.length > 0 ? (
        <View style={styles.stack} testID="inventory-consumption">
          <Text style={[styles.label, { color: palette.text }]}>{t('workExecution.inventory.label')}</Text>
          <Text style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.inventory.description')}</Text>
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
                  <Text style={[styles.rowLabel, { color: palette.text }]}>{t('workExecution.inventory.item', { name: item.name, stock: item.currentStock, unit: item.unit })}</Text>
                </Pressable>
                {selected ? (
                  <TextInput
                    accessibilityLabel={t('workExecution.inventory.quantity', { name: item.name })}
                    editable={!busy}
                    keyboardType="decimal-pad"
                    onChangeText={(quantity) => { void mutateLocalDraft((current, now) => ({
                      ...current,
                      inventoryConsumptions: current.inventoryConsumptions.map((entry) => (
                        entry.inventoryItemId === item.id ? { ...entry, quantity: quantity.replace(',', '.') } : entry
                      )),
                      updatedAt: now,
                    })).catch(() => undefined); }}
                    placeholder={t('workExecution.inventory.quantityPlaceholder')}
                    placeholderTextColor={palette.mutedText}
                    style={[styles.input, { borderColor: palette.border, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
                    testID={`inventory-quantity-${item.id}`}
                    value={selected.quantity}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t('workExecution.evidence.title')}</Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.evidence.count', { count: evidenceItems.length, maximum: MAX_EVIDENCE_ITEMS })}</Text>
      <SecondaryAction
        busy={evidenceBusy}
        disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        label={t('workExecution.camera.add')}
        onPress={() => setCameraOpen(true)}
        testID="add-evidence"
      />
      {onProtectDocument ? <SecondaryAction
        busy={evidenceBusy}
        disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        label={t('workExecution.evidence.addDocument')}
        onPress={() => appendProtectedEvidence(onProtectDocument)}
        testID="add-document-evidence"
      /> : null}
      {onProtectSignature ? <SecondaryAction
        busy={evidenceBusy}
        disabled={busy || evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        label={t('workExecution.evidence.addSignature')}
        onPress={() => setSignatureOpen(true)}
        testID="add-signature-evidence"
      /> : null}
      {evidenceItems.map((evidence, index) => (
        <View key={evidence.localId} style={[styles.evidenceRow, { borderColor: palette.border }]} testID={`evidence-item-${index}`}>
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
          <SecondaryAction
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
      {evidenceItems.length > 0 ? <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.success }]} testID="evidence-ready">{t('workExecution.evidence.protected')}</Text> : null}
      <PrimaryAction
        disabled={evidenceBusy || busy || !draft.checklist.every((item) => item.answer !== null) || Boolean(meter && !meter.value) || evidenceItems.length < 1 || Boolean(draft.pausedAt)}
        label={t('workExecution.actions.review')}
        onPress={() => {
          if (!queueTransitionLocked.current && evidenceBusyCount.current === 0) setReviewing(true);
        }}
        testID="review-completion"
      />
    </View>
  );
}

function PrimaryAction({ label, onPress, testID, disabled = false, busy = false }: {
  label: string; onPress(): void; testID: string; disabled?: boolean; busy?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, busy }} disabled={disabled || busy} onPress={onPress} style={({ pressed }) => [styles.primary, {
    backgroundColor: pressed ? palette.focus : palette.action,
    minHeight: tokens.size.minimumTouchTarget,
    opacity: disabled || busy ? 0.55 : 1,
  }]} testID={testID}><Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.onAction, fontSize: 16, fontWeight: '800' }}>{label}</Text></Pressable>;
}

function SecondaryAction({ accessibilityLabel, label, onPress, testID, disabled = false, busy = false }: {
  accessibilityLabel?: string;
  label: string; onPress(): unknown | Promise<unknown>; testID: string; disabled?: boolean; busy?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  return <Pressable {...(accessibilityLabel ? { accessibilityLabel } : {})} accessibilityRole="button" accessibilityState={{ disabled, busy }} disabled={disabled || busy} onPress={() => { void Promise.resolve(onPress()).catch(() => undefined); }} style={[styles.secondary, { borderColor: palette.border, minHeight: tokens.size.minimumTouchTarget, opacity: disabled || busy ? 0.55 : 1 }]} testID={testID}><Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.text, fontSize: 16, fontWeight: '800' }}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  answer: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 12 },
  answerGroup: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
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
  primary: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  row: { alignItems: 'center', borderBottomWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', paddingVertical: 8 },
  rowLabel: { flex: 1, fontSize: 16, fontWeight: '700', minWidth: 160, textAlign: 'auto', writingDirection: 'auto' },
  secondary: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 16 },
  stack: { gap: 8 },
  tabletHeader: { alignItems: 'center', flexDirection: 'row' },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  toggleRow: { alignItems: 'center', flexDirection: 'row', gap: 12 },
});
