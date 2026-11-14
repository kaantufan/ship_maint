import { I18nManager, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState, type ComponentProps } from 'react';
import { useAppTheme } from '@/design/theme';
import type { CachedAssignedWork, WorkExecutionDraft, WorkExecutionReceiptState } from '@/features/work-execution';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import { ContainerTransition, MotionPressable } from './motion';
import { RecordStatus } from './RecordStatus';
import { StatusLabel } from './StatusLabel';
import { StepProgress } from './StepProgress';

export function WorkCard({
  title, subtitle, chips = [], progress = null, localState = null, selected = false, onPress,
  testID, accessibilityLabel, accessibilityHint, disabled = false, busy = false,
}: {
  title: string;
  subtitle?: string | null;
  chips?: readonly { label: string; tone: ComponentProps<typeof StatusLabel>['tone']; icon?: ComponentProps<typeof Ionicons>['name'] }[];
  progress?: { done: number; total: number } | null;
  localState?: WorkExecutionReceiptState | null;
  selected?: boolean;
  onPress(): void;
  testID: string;
  accessibilityLabel: string;
  accessibilityHint?: string;
  disabled?: boolean;
  busy?: boolean;
}) {
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const [focused, setFocused] = useState(false);
  return (
    <ContainerTransition
      identity={testID}
      radius={tokens.radius.card}
      stateKey={selected ? 'selected' : 'idle'}
      style={[styles.item, elevation.card, {
        // Borderless white-on-gray card; the edge only shows for selection and keyboard focus (constant width: nothing shifts).
        borderColor: focused ? palette.focus : selected ? palette.action : 'transparent',
        borderRadius: tokens.radius.card,
        borderWidth: focused ? tokens.accessibility.focusIndicatorWidth : 2,
        minHeight: Math.max(56, tokens.size.minimumOperationalRow),
      }]}
    >
      <MotionPressable
        {...(accessibilityHint ? { accessibilityHint } : {})}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        accessibilityState={{ busy, disabled, selected }}
        disabled={disabled}
        onBlur={() => setFocused(false)}
        onFocus={() => setFocused(true)}
        onPress={onPress}
        style={({ pressed }) => [styles.pressable, {
          backgroundColor: pressed ? palette.surfaceAlt : 'transparent',
          minHeight: tokens.size.minimumTouchTarget,
        }]}
        testID={testID}
      >
        <View style={styles.itemRow}>
          <View style={[styles.assetIcon, { backgroundColor: palette.infoBg }]}>
            <Ionicons accessible={false} name="construct-outline" size={22} color={palette.action} />
          </View>
          <View style={styles.copy}>
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.itemTitle, tokens.typography.headline, { color: palette.text }]}>{title}</Text>
            {subtitle ? <Text maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.body, { color: palette.mutedText }]}>{subtitle}</Text> : null}
          </View>
          <Ionicons accessible={false} name={I18nManager.isRTL ? 'chevron-back' : 'chevron-forward'} size={18} color={palette.tertiary} />
        </View>
        {chips.length > 0 || localState ? (
          <View style={styles.chips}>
            {chips.map((chip) => (
              <StatusLabel key={chip.label} label={chip.label} tone={chip.tone} {...(chip.icon ? { icon: chip.icon } : {})} />
            ))}
            {localState ? <RecordStatus compact state={localState} testID={`${testID}-state`} /> : null}
          </View>
        ) : null}
        {progress ? (
          <View style={styles.progress}>
            <StepProgress current={progress.done} total={progress.total} />
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.progressLabel, { color: palette.mutedText }]}>
              {t('workExecution.guided.checksAnswered', { completed: progress.done, total: progress.total })}
            </Text>
          </View>
        ) : null}
        {selected ? <View style={styles.selectedRow}>
          <Ionicons accessible={false} name="checkmark-circle" size={20} color={palette.action} />
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.selectedLabel, { color: palette.action }]}>{t('assignedWorkList.selected')}</Text>
        </View> : null}
      </MotionPressable>
    </ContainerTransition>
  );
}

export function AssignedWorkList({
  workItems,
  selectedWorkLocalId,
  onSelect,
  loading = false,
  stale = false,
  showSelectionHint = true,
  selectedDraft = null,
}: {
  workItems: readonly CachedAssignedWork[];
  selectedWorkLocalId: string | null;
  onSelect(localId: string): Promise<void> | void;
  loading?: boolean;
  stale?: boolean;
  showSelectionHint?: boolean;
  // Progress and local state are only known for the open draft, so only its card shows them.
  selectedDraft?: WorkExecutionDraft | null;
}) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  // Overdue is judged against the time the list mounted; a list left open across the due time updates on next mount.
  const [renderedAt] = useState(() => Date.now());
  const [selectingLocalId, setSelectingLocalId] = useState<string | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const selecting = useRef(false);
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
  return (
    <View accessibilityRole="list" style={styles.stack} testID="assigned-work-list">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.title, { color: palette.text }]}>{t('assignedWorkList.title')}</Text>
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
      {workItems.map((work) => {
        const selected = work.localId === selectedWorkLocalId;
        const draft = selected ? selectedDraft : null;
        const answered = draft ? draft.checklist.filter((entry) => entry.answer !== null).length : 0;
        const due = work.dueDate ? formatLocalizedDateTime(work.dueDate, locale, { dateStyle: 'medium' }) : INVALID_LOCALIZED_VALUE;
        const overdue = work.dueDate ? Date.parse(work.dueDate) < renderedAt : false;
        const chips: ComponentProps<typeof WorkCard>['chips'] = [
          ...(work.priority ? [{
            label: t(`field.priority.${work.priority}`),
            tone: work.priority === 'CRITICAL' ? 'critical' as const : work.priority === 'HIGH' ? 'warning' as const : 'neutral' as const,
          }] : []),
          ...(due !== INVALID_LOCALIZED_VALUE ? [{
            label: t(overdue ? 'assignedWorkList.overdue' : 'assignedWorkList.due', { date: due }),
            tone: overdue ? 'critical' as const : 'neutral' as const,
            icon: 'calendar-outline' as const,
          }] : []),
          { label: t('workExecution.task.stepsCount', { count: work.checklistItems.length + 3 }), tone: 'neutral', icon: 'list-outline' },
        ];
        return (
          <WorkCard
            accessibilityHint={t('assignedWorkList.openHint')}
            accessibilityLabel={t('assignedWorkList.itemLabel', { title: work.title, asset: work.assetName })}
            busy={selectingLocalId === work.localId}
            chips={chips}
            disabled={selectingLocalId !== null}
            key={`${work.authzVersion}:${work.facilityId}:${work.localId}`}
            localState={draft?.status ?? null}
            onPress={() => {
              if (selecting.current) return;
              selecting.current = true;
              setSelectionFailed(false);
              setSelectingLocalId(work.localId);
              void Promise.resolve().then(() => onSelect(work.localId))
                .catch(() => setSelectionFailed(true))
                .finally(() => { selecting.current = false; setSelectingLocalId(null); });
            }}
            progress={draft && draft.checklist.length > 0 ? { done: answered, total: draft.checklist.length } : null}
            selected={selected}
            subtitle={work.assetName}
            testID={`assigned-work-item-${work.workOrderId}`}
            title={work.title}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  assetIcon: { width: 42, height: 42, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  chips: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  copy: { flex: 1, gap: 4, minWidth: 100 },
  item: { gap: 8, padding: 12 },
  itemRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12, width: '100%' },
  itemTitle: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  pressable: { borderRadius: 12, gap: 8, padding: 0 },
  progress: { gap: 4 },
  progressLabel: { fontSize: 13, lineHeight: 18, textAlign: 'auto', writingDirection: 'auto' },
  selectedLabel: { fontSize: 14, fontWeight: '600' },
  selectedRow: { alignItems: 'center', flexDirection: 'row', gap: 8, paddingTop: 4 },
  stack: { gap: 12 },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: -0.3, textAlign: 'auto', writingDirection: 'auto' },
});
