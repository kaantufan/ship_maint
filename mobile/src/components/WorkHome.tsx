import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ComponentProps } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import { AppText as Text } from './AppText';
import { MotionPressable } from './motion';

// Work home heading: today's date (device calendar, locale formatted) in small secondary text above the large title.
export function WorkHomeHeader() {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  // The date is read once per mount; a screen kept open across midnight shows the old day until it remounts.
  const [now] = useState(() => new Date());
  const date = formatLocalizedDateTime(now, i18n.resolvedLanguage ?? i18n.language, { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <View style={styles.header}>
      {date !== INVALID_LOCALIZED_VALUE ? (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.date, tokens.typography.footnote, { color: palette.mutedText }]} testID="work-home-date">
          {date}
        </Text>
      ) : null}
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, tokens.typography.largeTitle, { color: palette.text }]}>
        {t('screens.myWorkTitle')}
      </Text>
    </View>
  );
}

export type SummaryTileKey = 'today' | 'overdue';
type IconName = ComponentProps<typeof Ionicons>['name'];

const TILE_ICONS: Record<SummaryTileKey, IconName> = { today: 'calendar-outline', overdue: 'time-outline' };

// Counts computed by the caller from the assigned work this device holds; a tile with nothing behind it is not a control.
export function WorkSummaryTiles({ counts, active, onToggle }: {
  counts: Readonly<Record<SummaryTileKey, number>>;
  active: SummaryTileKey | null;
  onToggle(key: SummaryTileKey): void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.grid} testID="work-summary-tiles">
      {(['today', 'overdue'] as const).map((key) => (
        <SummaryTile
          active={active === key}
          count={counts[key]}
          icon={TILE_ICONS[key]}
          key={key}
          label={t(`assignedWorkList.summary.${key}`)}
          onPress={() => onToggle(key)}
          testID={`work-summary-${key}`}
          tone={key === 'overdue' ? 'critical' : 'action'}
        />
      ))}
    </View>
  );
}

function SummaryTile({ active, count, icon, label, onPress, testID, tone }: {
  active: boolean;
  count: number;
  icon: IconName;
  label: string;
  onPress(): void;
  testID: string;
  tone: 'action' | 'critical';
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const body = (
    <>
      <View style={styles.tileTop}>
        <View style={[styles.disc, { backgroundColor: tone === 'critical' ? palette.criticalFill : palette.action }]}>
          <Ionicons accessible={false} color={palette.surface} name={icon} size={18} />
        </View>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.count, tokens.typography.title1, { color: palette.text }]}>{count}</Text>
      </View>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, tokens.typography.subhead, { color: palette.mutedText }]}>{label}</Text>
    </>
  );
  const style = [styles.tile, { backgroundColor: palette.surface, borderColor: active ? palette.action : 'transparent', borderRadius: tokens.radius.tile }];
  const spoken = t('assignedWorkList.summary.tileLabel', { label, count });
  // Nothing to filter to: a plain, non-announced-as-button summary.
  if (count === 0 && !active) {
    return <View accessibilityLabel={spoken} accessible style={style} testID={testID}>{body}</View>;
  }
  return (
    <MotionPressable
      accessibilityHint={t(active ? 'assignedWorkList.summary.clearHint' : 'assignedWorkList.summary.filterHint')}
      accessibilityLabel={spoken}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={style}
      testID={testID}
    >
      {body}
    </MotionPressable>
  );
}

const styles = StyleSheet.create({
  count: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  date: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  disc: { alignItems: 'center', borderRadius: 17, height: 34, justifyContent: 'center', width: 34 },
  grid: { flexDirection: 'row', gap: 12 },
  header: { gap: 2, paddingHorizontal: 4 },
  label: { fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  tile: { borderWidth: 2, flex: 1, gap: 10, minHeight: 48, padding: 12 },
  tileTop: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  title: { fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
});
