import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState } from 'react';
import { useAppTheme } from '@/design/theme';
import type { CachedAssignedWork } from '@/features/work-execution';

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
      {workItems.map((work, index) => {
        const selected = work.localId === selectedWorkLocalId;
        const featured = selected || (selectedWorkLocalId === null && index === 0);
        return (
          <Pressable
            accessibilityHint={t('assignedWorkList.openHint')}
            accessibilityLabel={t('assignedWorkList.itemLabel', { title: work.title, asset: work.assetName })}
            accessibilityRole="button"
            accessibilityState={{ busy: selectingLocalId === work.localId, disabled: selectingLocalId !== null, selected }}
            disabled={selectingLocalId !== null}
            key={`${work.authzVersion}:${work.facilityId}:${work.localId}`}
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
            style={({ pressed }) => [styles.item, featured && styles.featuredItem, {
              backgroundColor: pressed ? palette.background : palette.surface,
              borderColor: focusedLocalId === work.localId ? palette.focus : selected ? palette.action : palette.border,
              borderWidth: focusedLocalId === work.localId ? tokens.accessibility.focusIndicatorWidth : 1,
              minHeight: Math.max(48, tokens.size.minimumTouchTarget),
            }]}
            testID={`assigned-work-item-${work.workOrderId}`}
          >
            <View style={styles.itemRow}>
              <View style={[styles.assetIcon, featured && styles.featuredIcon, { backgroundColor: palette.background }]}>
                <Ionicons accessible={false} name="construct-outline" size={featured ? 30 : 24} color={palette.action} />
              </View>
              <View style={styles.copy}>
                <Text maxFontSizeMultiplier={tokens.type.maximumScale}
                  style={[styles.itemTitle, featured && styles.featuredTitle, { color: palette.text }]}>{work.title}</Text>
                <Text maxFontSizeMultiplier={tokens.type.maximumScale}
                  style={[styles.body, { color: palette.mutedText }]}>{work.assetName}</Text>
              </View>
              {!featured ? <View style={[styles.actionRow, { minHeight: tokens.size.minimumTouchTarget }]}>
                <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.action, { color: palette.action }]}>
                  {t('assignedWorkList.open')}
                </Text>
                <Ionicons accessible={false} name="chevron-forward" size={20} color={palette.mutedText} />
              </View> : null}
            </View>
            {featured ? <View style={[styles.actionRow, styles.featuredAction, {
              backgroundColor: featured ? palette.action : 'transparent',
              minHeight: featured ? tokens.size.minimumOperationalRow : tokens.size.minimumTouchTarget,
            }]}>
              {selected ? <Ionicons accessible={false} name="checkmark-circle" size={20}
                color={featured ? palette.onAction : palette.action} /> : null}
              <Text maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.action, { color: featured ? palette.onAction : palette.action }]}>
                {t(selected ? 'assignedWorkList.selected' : 'assignedWorkList.open')}
              </Text>
              {!selected ? <Ionicons accessible={false} name="arrow-forward" size={20}
                color={featured ? palette.onAction : palette.action} /> : null}
            </View> : null}
          </Pressable>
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
  featuredAction: { borderRadius: 12, padding: 14, width: '100%' },
  featuredIcon: { width: 64, height: 64, borderRadius: 14 },
  featuredItem: { padding: 18, gap: 20 },
  featuredTitle: { fontSize: 21, lineHeight: 28 },
  item: { borderRadius: 16, borderWidth: 1, gap: 8, padding: 14 },
  itemRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12, width: '100%' },
  itemTitle: { fontSize: 17, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 12 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
