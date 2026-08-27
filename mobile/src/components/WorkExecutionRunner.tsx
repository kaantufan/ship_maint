import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { EvidenceCamera } from './EvidenceCamera';
import { EvidenceSignature } from './EvidenceSignature';
import { SyncCenter } from './SyncCenter';
import { useAppTheme } from '@/design/theme';
import {
  pauseOrResumeDraft,
  startDraft,
  workDraftEvidenceItems,
  type CachedAssignedWork,
  type WorkExecutionDraft,
  type WorkExecutionRole,
} from '@/features/work-execution';
import { MAX_EVIDENCE_ITEMS, type EvidenceRecord } from '@/evidence';
import type { CameraCapturedPicture } from 'expo-camera';

export const REPRESENTATIVE_COMPLETION_INTERACTION_BUDGET = 12;

const CHECKLIST_ANSWER_PRESENTATION_IDS = {
  YES: 'affirmative',
  NO: 'negative',
} as const;

type WorkExecutionRunnerProps = {
  cachedWork: CachedAssignedWork | null;
  initialDraft?: WorkExecutionDraft | null;
  role: WorkExecutionRole;
  onDraftChange(draft: WorkExecutionDraft): Promise<void> | void;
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
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const [openedByUser, setOpened] = useState(Boolean(initialDraft));
  const [localDraft, setLocalDraft] = useState<WorkExecutionDraft | null>(initialDraft);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const isTablet = width >= tokens.breakpoint.tablet;
  const denied = role === 'VIEWER' || role === 'REQUESTER';

  const draft = initialDraft && (!localDraft || initialDraft.updatedAt >= localDraft.updatedAt)
    ? initialDraft
    : localDraft;
  const opened = openedByUser || Boolean(initialDraft);
  const evidenceItems = draft ? workDraftEvidenceItems(draft) : [];

  const updateDraft = async (next: WorkExecutionDraft) => {
    const previous = draft;
    setLocalDraft(next);
    try {
      await onDraftChange(next);
    } catch (error) {
      setLocalDraft((current) => current === next ? previous : current);
      throw error;
    }
  };
  const begin = async () => {
    if (!cachedWork || denied) return;
    const next = startDraft(cachedWork, new Date().toISOString());
    await updateDraft(next);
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
        setBusy(true);
        try {
          const evidence = await onProtectPhoto(picture.uri);
          try {
            await updateDraft({ ...draft, evidence: null, evidenceItems: [...evidenceItems, evidence], updatedAt: new Date().toISOString() });
          } catch (error) {
            await onDiscardEvidence(evidence);
            throw error;
          }
          setCameraOpen(false);
        } finally {
          setBusy(false);
        }
      }}
    />;
  }
  if (signatureOpen && onProtectSignature) {
    return <EvidenceSignature
      onCancel={() => setSignatureOpen(false)}
      onUseSignature={async (target) => {
        setBusy(true);
        try {
          const evidence = await onProtectSignature(target);
          try {
            await updateDraft({ ...draft, evidence: null, evidenceItems: [...evidenceItems, evidence], updatedAt: new Date().toISOString() });
          } catch (error) {
            await onDiscardEvidence(evidence);
            throw error;
          }
          setSignatureOpen(false);
        } finally {
          setBusy(false);
        }
      }}
    />;
  }
  if (reviewing) {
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
        <PrimaryAction
          busy={busy}
          label={t('workExecution.actions.submit')}
          onPress={async () => {
            setBusy(true);
            try { setLocalDraft(await onQueue(draft)); } finally { setBusy(false); }
          }}
          testID="offline-submit"
        />
        <SecondaryAction label={t('actions.back')} onPress={() => setReviewing(false)} testID="review-back" />
      </View>
    );
  }

  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="work-runner">
      <View style={[styles.header, isTablet && styles.tabletHeader]}>
        <View style={styles.grow}>
          <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{draft.title}</Text>
          <Text style={[styles.body, { color: palette.mutedText }]}>{draft.assetName}</Text>
        </View>
        <SecondaryAction
          label={t(draft.pausedAt ? 'workExecution.actions.resume' : 'workExecution.actions.pause')}
          onPress={() => updateDraft(pauseOrResumeDraft(draft, new Date().toISOString()))}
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
                  key={answer}
                  onPress={() => updateDraft({
                    ...draft,
                    checklist: draft.checklist.map((current, currentIndex) => currentIndex === index ? { ...current, answer } : current) as unknown as WorkExecutionDraft['checklist'],
                    updatedAt: new Date().toISOString(),
                  })}
                  style={[styles.answer, {
                    backgroundColor: item.answer === answer ? palette.action : palette.surface,
                    borderColor: item.answer === answer ? palette.action : palette.border,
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
            keyboardType="decimal-pad"
            onChangeText={(value) => updateDraft({ ...draft, meter: { ...meter, value }, updatedAt: new Date().toISOString() })}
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
        onPress={() => updateDraft({ ...draft, captureTimeEntry: !draft.captureTimeEntry, updatedAt: new Date().toISOString() })}
        style={[styles.toggleRow, { borderColor: palette.border, minHeight: tokens.size.minimumOperationalRow }]}
        testID="capture-time-entry"
      >
        <View style={[styles.checkbox, { backgroundColor: draft.captureTimeEntry ? palette.action : palette.surface, borderColor: draft.captureTimeEntry ? palette.action : palette.border }]} />
        <Text style={[styles.rowLabel, { color: palette.text }]}>{t('workExecution.time.capture')}</Text>
      </Pressable>
      <Text style={[styles.label, { color: palette.text }]}>{t('workExecution.comment.label')}</Text>
      <TextInput
        accessibilityLabel={t('workExecution.comment.label')}
        maxLength={10_000}
        multiline
        onChangeText={(comment) => updateDraft({ ...draft, comment, updatedAt: new Date().toISOString() })}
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
                  onPress={() => updateDraft({
                    ...draft,
                    inventoryConsumptions: selected
                      ? draft.inventoryConsumptions.filter((entry) => entry.inventoryItemId !== item.id)
                      : [...draft.inventoryConsumptions, { inventoryItemId: item.id, name: item.name, quantity: '1', expectedVersion: item.version }],
                    updatedAt: new Date().toISOString(),
                  })}
                  style={[styles.toggleRow, { minHeight: tokens.size.minimumOperationalRow }]}
                  testID={`inventory-toggle-${item.id}`}
                >
                  <View style={[styles.checkbox, { backgroundColor: selected ? palette.action : palette.surface, borderColor: selected ? palette.action : palette.border }]} />
                  <Text style={[styles.rowLabel, { color: palette.text }]}>{t('workExecution.inventory.item', { name: item.name, stock: item.currentStock, unit: item.unit })}</Text>
                </Pressable>
                {selected ? (
                  <TextInput
                    accessibilityLabel={t('workExecution.inventory.quantity', { name: item.name })}
                    keyboardType="decimal-pad"
                    onChangeText={(quantity) => updateDraft({
                      ...draft,
                      inventoryConsumptions: draft.inventoryConsumptions.map((entry) => (
                        entry.inventoryItemId === item.id ? { ...entry, quantity: quantity.replace(',', '.') } : entry
                      )),
                      updatedAt: new Date().toISOString(),
                    })}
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
      <Text style={[styles.label, { color: palette.text }]}>{t('workExecution.evidence.title')}</Text>
      <Text style={[styles.body, { color: palette.mutedText }]}>{t('workExecution.evidence.count', { count: evidenceItems.length, maximum: MAX_EVIDENCE_ITEMS })}</Text>
      <SecondaryAction
        disabled={evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        label={t('workExecution.camera.add')}
        onPress={() => setCameraOpen(true)}
        testID="add-evidence"
      />
      {onProtectDocument ? <SecondaryAction
        busy={busy}
        disabled={evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        label={t('workExecution.evidence.addDocument')}
        onPress={async () => {
          setBusy(true);
          try {
            const evidence = await onProtectDocument();
            if (!evidence) return;
            try {
              await updateDraft({ ...draft, evidence: null, evidenceItems: [...evidenceItems, evidence], updatedAt: new Date().toISOString() });
            } catch (error) {
              await onDiscardEvidence(evidence);
              throw error;
            }
          } finally {
            setBusy(false);
          }
        }}
        testID="add-document-evidence"
      /> : null}
      {onProtectSignature ? <SecondaryAction
        disabled={evidenceItems.length >= MAX_EVIDENCE_ITEMS}
        label={t('workExecution.evidence.addSignature')}
        onPress={() => setSignatureOpen(true)}
        testID="add-signature-evidence"
      /> : null}
      {evidenceItems.map((evidence, index) => (
        <View key={evidence.localId} style={[styles.evidenceRow, { borderColor: palette.border }]} testID={`evidence-item-${index}`}>
          <View style={styles.grow}>
            <Text style={[styles.rowLabel, { color: palette.text }]}>{evidence.displayName ?? t(`workExecution.evidence.kind.${evidence.kind ?? 'PHOTO'}`)}</Text>
            <Text style={[styles.body, { color: palette.mutedText }]}>{t(`workExecution.evidence.kind.${evidence.kind ?? 'PHOTO'}`)}</Text>
          </View>
          <SecondaryAction
            label={t('workExecution.evidence.remove')}
            onPress={async () => {
              const next = { ...draft, evidence: null, evidenceItems: evidenceItems.filter((item) => item.localId !== evidence.localId), updatedAt: new Date().toISOString() };
              await updateDraft(next);
              await onDiscardEvidence(evidence);
            }}
            testID={`remove-evidence-${index}`}
          />
        </View>
      ))}
      {evidenceItems.length > 0 ? <Text accessibilityLiveRegion="polite" style={[styles.body, { color: palette.success }]} testID="evidence-ready">{t('workExecution.evidence.protected')}</Text> : null}
      <PrimaryAction
        disabled={!draft.checklist.every((item) => item.answer !== null) || Boolean(meter && !meter.value) || evidenceItems.length < 1 || Boolean(draft.pausedAt)}
        label={t('workExecution.actions.review')}
        onPress={() => setReviewing(true)}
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
  }]} testID={testID}><Text style={{ color: palette.onAction, fontSize: 16, fontWeight: '800' }}>{label}</Text></Pressable>;
}

function SecondaryAction({ label, onPress, testID, disabled = false, busy = false }: {
  label: string; onPress(): unknown | Promise<unknown>; testID: string; disabled?: boolean; busy?: boolean;
}) {
  const { palette, tokens } = useAppTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, busy }} disabled={disabled || busy} onPress={() => { void Promise.resolve(onPress()).catch(() => undefined); }} style={[styles.secondary, { borderColor: palette.border, minHeight: tokens.size.minimumTouchTarget, opacity: disabled || busy ? 0.55 : 1 }]} testID={testID}><Text style={{ color: palette.text, fontSize: 16, fontWeight: '800' }}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  answer: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 12 },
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
