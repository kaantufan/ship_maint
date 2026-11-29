import { I18nManager, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useAppTheme } from '@/design/theme';
import type { CachedAssignedWork, WorkExecutionDraft, WorkExecutionReceiptState } from '@/features/work-execution';
import { formatLocalizedDateTime, formatOverdueDays, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import { EnterTransition, MotionPressable } from './motion';
import { RecordStatus } from './RecordStatus';
import { StatusLabel } from './StatusLabel';
import { ProgressBar } from './StepProgress';
import { WorkSummaryTiles, type SummaryTileKey } from './WorkHome';

// Rows after the eighth share the last delay, so a long list never keeps entering for more than ~300ms.
const STAGGER_MS = 40;
const STAGGER_ROWS = 8;
const ENTRANCE_MS = 260;

// One row of the grouped work list: icon tile, title, asset line, then draft progress or a due-date chip.
export function WorkCard({
  title, subtitle, chips = [], progress = null, localState = null, selected = false, overdue = false, onPress,
  testID, accessibilityLabel, accessibilityHint, disabled = false, busy = false,
}: {
  title: string;
  subtitle?: string | null;
  chips?: readonly { label: string; tone: ComponentProps<typeof StatusLabel>['tone']; icon?: ComponentProps<typeof Ionicons>['name'] }[];
  progress?: { done: number; total: number } | null;
  localState?: WorkExecutionReceiptState | null;
  selected?: boolean;
  overdue?: boolean;
  onPress(): void;
  testID: string;
  accessibilityLabel: string;
  accessibilityHint?: string;
  disabled?: boolean;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return (
    <MotionPressable
      {...(accessibilityHint ? { accessibilityHint } : {})}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled, selected }}
      disabled={disabled}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPress={onPress}
      style={({ pressed }) => [styles.row, {
        // The focus edge is always laid out (transparent otherwise), so keyboard focus never shifts the row.
        backgroundColor: pressed ? palette.surfaceAlt : selected ? palette.infoBg : 'transparent',
        borderColor: focused ? palette.focus : 'transparent',
        minHeight: Math.max(tokens.size.minimumTouchTarget, tokens.size.minimumOperationalRow),
      }]}
      testID={testID}
    >
      <View style={[styles.iconTile, { backgroundColor: overdue ? palette.criticalBg : selected ? palette.surface : palette.infoBg }]}>
        <Ionicons accessible={false} color={overdue ? palette.critical : palette.action} name="construct-outline" size={22} />
      </View>
      <View style={styles.copy}>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, tokens.typography.headline, { color: palette.text }]}>{title}</Text>
        {subtitle ? <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.subtitle, tokens.typography.subhead, { color: palette.mutedText }]}>{subtitle}</Text> : null}
        {progress ? (
          <View style={styles.progress}>
            <ProgressBar done={progress.done} testID={`${testID}-progress`} total={progress.total} />
            <Text
              maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.progressLabel, tokens.typography.footnote, { color: palette.actionText }]}
              testID={`${testID}-progress-label`}
            >
              {t('assignedWorkList.progress', { done: progress.done, total: progress.total })}
            </Text>
          </View>
        ) : null}
        {chips.length > 0 || localState ? (
          <View style={styles.chips}>
            {chips.map((chip) => (
              <StatusLabel key={chip.label} label={chip.label} tone={chip.tone} {...(chip.icon ? { icon: chip.icon } : {})} />
            ))}
            {localState ? <RecordStatus compact state={localState} testID={`${testID}-state`} /> : null}
          </View>
        ) : null}
        {selected ? (
          <View style={styles.selectedRow}>
            <Ionicons accessible={false} color={palette.actionText} name="checkmark-circle" size={16} />
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.selectedLabel, tokens.typography.footnote, { color: palette.actionText }]}>{t('assignedWorkList.selected')}</Text>
          </View>
        ) : null}
      </View>
      <Ionicons accessible={false} color={palette.tertiary} name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={16} />
    </MotionPressable>
  );
}

// Submitted work that still needs the app open (and online) to reach the server.
const SENDING_STATES: ReadonlySet<WorkExecutionReceiptState> = new Set(['PENDING_EVIDENCE', 'QUEUED', 'SYNCING', 'ACCEPTED', 'RETRYABLE']);

// Overdue is judged against the time the list mounted; a list left open across the due time updates on next mount.
function classifyDue(dueDate: string | null | undefined, now: number): 'overdue' | 'today' | 'later' | 'none' {
  const due = dueDate ? Date.parse(dueDate) : Number.NaN;
  if (!Number.isFinite(due)) return 'none';
  if (due < now) return 'overdue';
  return new Date(due).toDateString() === new Date(now).toDateString() ? 'today' : 'later';
}

export function AssignedWorkList({
  workItems,
  selectedWorkLocalId,
  onSelect,
  loading = false,
  stale = false,
  showSelectionHint = true,
  selectedDraft = null,
  localStates = {},
  lastSuccessfulSync,
}: {
  workItems: readonly CachedAssignedWork[];
  selectedWorkLocalId: string | null;
  onSelect(localId: string): Promise<void> | void;
  loading?: boolean;
  stale?: boolean;
  showSelectionHint?: boolean;
  // Progress is only known for the open draft, so only its row shows it.
  selectedDraft?: WorkExecutionDraft | null;
  /** Local send state of every other job with a draft on this phone, by localId. */
  localStates?: Readonly<Record<string, WorkExecutionReceiptState>>;
  /** When given, the list says when it last synced and that sending needs the app open. */
  lastSuccessfulSync?: string | null | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const [renderedAt] = useState(() => Date.now());
  const [selectingLocalId, setSelectingLocalId] = useState<string | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const [requestedFilter, setFilter] = useState<SummaryTileKey | null>(null);
  const selecting = useRef(false);
  // Only the list's first appearance staggers in: once the entrance window has passed, rows that mount later
  // (a refresh, a filter toggle) appear settled.
  const hasRows = !loading && workItems.length > 0;
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (!hasRows) return undefined;
    const timer = setTimeout(() => setEntered(true), STAGGER_ROWS * STAGGER_MS + ENTRANCE_MS);
    return () => clearTimeout(timer);
  }, [hasRows]);
  // Earliest due date first (overdue on top); no or unreadable date last. Array.sort is stable, so ties keep the incoming order.
  const byDue = useMemo(() => {
    const at = (work: CachedAssignedWork) => {
      const time = work.dueDate ? Date.parse(work.dueDate) : Number.NaN;
      return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
    };
    return [...workItems].sort((a, b) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1));
  }, [workItems]);
  if (loading) {
    return <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale}
      style={[styles.body, { color: palette.mutedText }]} testID="assigned-work-list-loading">
      {t('assignedWorkList.loading')}
    </Text>;
  }
  if (workItems.length === 0) {
    return <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale}
      style={[styles.body, { color: stale ? palette.warning : palette.mutedText }]}
      testID={stale ? 'assigned-work-list-stale' : 'assigned-work-list-empty'}>
      {t(stale ? 'assignedWorkList.stale' : 'assignedWorkList.empty')}
    </Text>;
  }
  const due = new Map(workItems.map((work) => [work.localId, classifyDue(work.dueDate, renderedAt)] as const));
  // Counts come only from due dates of the assigned work this device holds (never estimated).
  const counts = {
    today: workItems.filter((work) => due.get(work.localId) === 'today').length,
    overdue: workItems.filter((work) => due.get(work.localId) === 'overdue').length,
  };
  const filter = requestedFilter !== null && counts[requestedFilter] > 0 ? requestedFilter : null;
  const lastSyncAt = lastSuccessfulSync ? formatLocalizedDateTime(lastSuccessfulSync, locale) : INVALID_LOCALIZED_VALUE;
  const lastSyncText = lastSyncAt === INVALID_LOCALIZED_VALUE ? t('context.neverSynced') : t('context.lastSyncValue', { time: lastSyncAt });
  const visible = filter === null ? byDue : byDue.filter((work) => due.get(work.localId) === filter);
  return (
    <View style={styles.stack} testID="assigned-work-list">
      <WorkSummaryTiles active={filter} counts={counts} onToggle={(key) => setFilter((current) => (current === key ? null : key))} />
      {lastSuccessfulSync !== undefined ? (
        <View style={styles.syncNote} testID="assigned-work-last-sync">
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.footnote, styles.body, { color: palette.mutedText }]}>
            {lastSyncText}
          </Text>
          {Object.values(localStates).some((state) => SENDING_STATES.has(state)) ? (
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[tokens.typography.footnote, styles.body, { color: palette.warning }]} testID="assigned-work-sync-while-open">
              {t('assignedWorkList.syncWhileOpen')}
            </Text>
          ) : null}
        </View>
      ) : null}
      {showSelectionHint && selectedWorkLocalId === null ? (
        <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.body, { color: palette.mutedText }]} testID="assigned-work-selection-required">
          {t('assignedWorkList.choose')}
        </Text>
      ) : null}
      {selectionFailed ? (
        <Text accessibilityLiveRegion="assertive" accessibilityRole="alert"
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.body, { color: palette.critical }]} testID="assigned-work-selection-error">
          {t('assignedWorkList.selectionError')}
        </Text>
      ) : null}
      <View
        accessibilityLabel={t('assignedWorkList.title')}
        accessibilityRole="list"
        style={[styles.group, { backgroundColor: palette.surface, borderRadius: tokens.radius.card }]}
        testID="assigned-work-group"
      >
        {visible.map((work, index) => {
          const selected = work.localId === selectedWorkLocalId;
          const draft = selected ? selectedDraft : null;
          const answered = draft ? draft.checklist.filter((entry) => entry.answer !== null).length : 0;
          const dueText = work.dueDate ? formatLocalizedDateTime(work.dueDate, locale, { dateStyle: 'medium' }) : INVALID_LOCALIZED_VALUE;
          const overdue = due.get(work.localId) === 'overdue';
          const progress = draft && draft.checklist.length > 0 ? { done: answered, total: draft.checklist.length } : null;
          // A row with draft progress shows the bar; otherwise its due-date chip (overdue in critical).
          const chips: ComponentProps<typeof WorkCard>['chips'] = [
            ...(work.priority ? [{
              label: t(`field.priority.${work.priority}`),
              tone: work.priority === 'CRITICAL' ? 'critical' as const : work.priority === 'HIGH' ? 'warning' as const : 'neutral' as const,
            }] : []),
            ...(!progress && dueText !== INVALID_LOCALIZED_VALUE ? [{
              label: (overdue ? formatOverdueDays(t, work.dueDate, renderedAt) : null)
                ?? t(overdue ? 'assignedWorkList.overdue' : 'assignedWorkList.due', { date: dueText }),
              tone: overdue ? 'critical' as const : 'neutral' as const,
              icon: 'calendar-outline' as const,
            }] : []),
          ];
          return (
            <EnterTransition
              delay={Math.min(index, STAGGER_ROWS - 1) * STAGGER_MS}
              key={`${work.authzVersion}:${work.facilityId}:${work.localId}`}
              skip={entered}
            >
              {index > 0 ? <View style={[styles.separator, { backgroundColor: palette.separator }]} /> : null}
              <WorkCard
                accessibilityHint={t('assignedWorkList.openHint')}
                accessibilityLabel={t('assignedWorkList.itemLabel', { title: work.title, asset: work.assetName })}
                busy={selectingLocalId === work.localId}
                chips={chips}
                disabled={selectingLocalId !== null}
                localState={draft?.status ?? localStates[work.localId] ?? null}
                onPress={() => {
                  if (selecting.current) return;
                  selecting.current = true;
                  setSelectionFailed(false);
                  setSelectingLocalId(work.localId);
                  void Promise.resolve().then(() => onSelect(work.localId))
                    .catch(() => setSelectionFailed(true))
                    .finally(() => { selecting.current = false; setSelectingLocalId(null); });
                }}
                overdue={overdue}
                progress={progress}
                selected={selected}
                subtitle={work.assetName}
                testID={`assigned-work-item-${work.workOrderId}`}
                title={work.title}
              />
            </EnterTransition>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  chips: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  copy: { flex: 1, gap: 2, minWidth: 0 },
  group: { overflow: 'hidden' },
  iconTile: { alignItems: 'center', borderRadius: 11, height: 42, justifyContent: 'center', width: 42 },
  progress: { alignItems: 'center', flexDirection: 'row', gap: 8, marginTop: 4 },
  progressLabel: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  row: { alignItems: 'center', borderWidth: 3, flexDirection: 'row', gap: 12, paddingEnd: 9, paddingStart: 11, paddingVertical: 11 },
  selectedLabel: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  selectedRow: { alignItems: 'center', flexDirection: 'row', gap: 4, marginTop: 4 },
  separator: { height: StyleSheet.hairlineWidth, marginStart: 68 },
  stack: { gap: 16 },
  syncNote: { gap: 2 },
  subtitle: { textAlign: 'auto', writingDirection: 'auto' },
  title: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
});
