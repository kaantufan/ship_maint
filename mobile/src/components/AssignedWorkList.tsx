import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState } from 'react';
import { useAppTheme } from '@/design/theme';
import type { CachedAssignedWork } from '@/features/work-execution';
import { ContainerTransition, MotionPressable } from './motion';

export function AssignedWorkList({
  workItems,
  selectedWorkLocalId,
  onSelect,
  loading = false,
  stale = false,
  showSelectionHint = true,
}: {
  workItems: readonly CachedAssignedWork[];
  selectedWorkLocalId: string | null;
  onSelect(localId: string): Promise<void> | void;
  loading?: boolean;
  stale?: boolean;
  showSelectionHint?: boolean;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [selectingLocalId, setSelectingLocalId] = useState<string | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const selecting = useRef(false);
  const [focusedLocalId, setFocusedLocalId] = useState<string | null>(null);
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
        style={[styles.title, { color: palette.action }]}>{t('assignedWorkList.title')}</Text>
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
        return (
          <ContainerTransition
            identity={`${work.companyId}:${work.principalId}:${work.authzVersion}:${work.facilityId}:${work.localId}`}
            radius={selected ? 24 : 16}
            stateKey={selected ? 'selected' : 'idle'}
            style={[styles.item, {
              backgroundColor: palette.surface,
              borderColor: focusedLocalId === work.localId ? palette.focus : selected ? palette.action : palette.border,
              borderWidth: focusedLocalId === work.localId ? tokens.accessibility.focusIndicatorWidth : 1,
              minHeight: Math.max(56, tokens.size.minimumOperationalRow),
            }]}
            key={`${work.authzVersion}:${work.facilityId}:${work.localId}`}
          >
             <MotionPressable
            accessibilityHint={t('assignedWorkList.openHint')}
            accessibilityLabel={t('assignedWorkList.itemLabel', { title: work.title, asset: work.assetName })}
            accessibilityRole="button"
            accessibilityState={{ busy: selectingLocalId === work.localId, disabled: selectingLocalId !== null, selected }}
            disabled={selectingLocalId !== null}
            onBlur={() => setFocusedLocalId(null)}
            onFocus={() => setFocusedLocalId(work.localId)}
            onPress={() => {
              if (selecting.current) return;
              selecting.current = true;
              setSelectionFailed(false);
              setSelectingLocalId(work.localId);
              void Promise.resolve().then(() => onSelect(work.localId))
                .catch(() => setSelectionFailed(true))
                .finally(() => { selecting.current = false; setSelectingLocalId(null); });
            }}
             style={({ pressed }) => [styles.pressable, { backgroundColor: pressed ? palette.background : 'transparent' }]}
             testID={`assigned-work-item-${work.workOrderId}`}
           >
             <View style={styles.itemRow}>
               <View style={[styles.assetIcon, { backgroundColor: palette.background }]}>
                 <Ionicons accessible={false} name="construct-outline" size={24} color={palette.action} />
               </View>
               <View style={styles.copy}>
                 <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.itemTitle, { color: palette.text }]}>{work.title}</Text>
                 <Text maxFontSizeMultiplier={tokens.type.maximumScale}
                   style={[styles.body, { color: palette.mutedText }]}>{work.assetName}</Text>
               </View>
               <View style={[styles.actionRow, { minHeight: tokens.size.minimumTouchTarget }]}>
                 <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.action, { color: palette.action }]}>
                   {t('assignedWorkList.open')}
                 </Text>
                 <Ionicons accessible={false} name="chevron-forward" size={20} color={palette.mutedText} />
               </View>
             </View>
             {selected ? <View style={styles.selectedRow}>
               <Ionicons accessible={false} name="checkmark-circle" size={20} color={palette.action} />
               <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.selectedLabel, { color: palette.action }]}>{t('assignedWorkList.selected')}</Text>
             </View> : null}
           </MotionPressable>
          </ContainerTransition>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { flexShrink: 1, fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  actionRow: { alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 4 },
  assetIcon: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  copy: { flex: 1, gap: 4, minWidth: 100 },
  item: { gap: 8, padding: 14 },
  itemRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12, width: '100%' },
  itemTitle: { fontSize: 17, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  pressable: { borderRadius: 16, gap: 8, padding: 0 },
  selectedLabel: { fontSize: 14, fontWeight: '800' },
  selectedRow: { alignItems: 'center', flexDirection: 'row', gap: 8, paddingTop: 4 },
  stack: { gap: 12 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
