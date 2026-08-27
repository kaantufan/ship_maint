import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { useAppTheme } from '@/design/theme';
import type { CachedAssignedWork } from '@/features/work-execution';

export function AssignedWorkList({
  workItems,
  selectedWorkLocalId,
  onSelect,
  loading = false,
  stale = false,
}: {
  workItems: readonly CachedAssignedWork[];
  selectedWorkLocalId: string | null;
  onSelect(localId: string): Promise<void> | void;
  loading?: boolean;
  stale?: boolean;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [selectingLocalId, setSelectingLocalId] = useState<string | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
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
      {selectedWorkLocalId === null ? (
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
          <Pressable
            accessibilityHint={t('assignedWorkList.openHint')}
            accessibilityLabel={t('assignedWorkList.itemLabel', { title: work.title, asset: work.assetName })}
            accessibilityRole="button"
            accessibilityState={{ busy: selectingLocalId === work.localId, disabled: selectingLocalId !== null, selected }}
            disabled={selectingLocalId !== null}
            key={`${work.authzVersion}:${work.facilityId}:${work.localId}`}
            onPress={() => {
              setSelectionFailed(false);
              setSelectingLocalId(work.localId);
              void Promise.resolve(onSelect(work.localId))
                .catch(() => setSelectionFailed(true))
                .finally(() => setSelectingLocalId(null));
            }}
            style={({ pressed }) => [styles.item, {
              backgroundColor: pressed || selected ? palette.border : palette.surface,
              borderColor: selected ? palette.action : palette.border,
              minHeight: Math.max(48, tokens.size.minimumTouchTarget),
            }]}
            testID={`assigned-work-item-${work.workOrderId}`}
          >
            <View style={styles.copy}>
              <Text maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.itemTitle, { color: palette.text }]}>{work.title}</Text>
              <Text maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.body, { color: palette.mutedText }]}>{work.assetName}</Text>
            </View>
            <Text maxFontSizeMultiplier={tokens.type.maximumScale}
              style={[styles.action, { color: palette.action }]}>
              {t(selected ? 'assignedWorkList.selected' : 'assignedWorkList.open')}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { fontSize: 16, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  copy: { flex: 1, gap: 2, minWidth: 180 },
  item: { alignItems: 'center', borderRadius: 12, borderWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 12 },
  itemTitle: { fontSize: 17, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 10 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
