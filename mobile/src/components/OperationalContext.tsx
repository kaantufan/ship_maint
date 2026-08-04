import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';

import { StatusLabel } from './StatusLabel';
import { useAppTheme } from '@/design/theme';
import foundation from '@/fixtures/foundation.json';
import { directionForLocale } from '@/i18n';

interface ContextCellProps {
  label: string;
  value: string;
  testID: string;
}

function ContextCell({ label, value, testID }: ContextCellProps) {
  const { i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const direction = directionForLocale(i18n.language);

  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value}`}
      style={styles.cell}
      testID={testID}
    >
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.cellLabel, { color: palette.mutedText, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
      >
        {label}
      </Text>
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.cellValue, { color: palette.text, textAlign: direction.textAlign, writingDirection: direction.writingDirection }]}
      >
        {value}
      </Text>
    </View>
  );
}

export function OperationalContext() {
  const { t, i18n } = useTranslation();
  const { width } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const direction = directionForLocale(i18n.language);
  const isTablet = width >= tokens.breakpoint.tablet;

  return (
    <View
      accessibilityLabel={t('context.heading')}
      accessibilityRole="summary"
      style={[
        styles.container,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
          borderRadius: tokens.radius.lg,
        },
      ]}
      testID="operational-context"
    >
      <View style={[styles.grid, { flexDirection: direction.flexDirection }]}>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell label={t('context.facility')} value={t(foundation.context.facilityKey)} testID="facility-context" />
        </View>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell label={t('context.identity')} value={t(foundation.context.identityKey)} testID="identity-context" />
        </View>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell label={t('context.connection')} value={t('context.online')} testID="connection-context" />
        </View>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell
            label={t('context.lastSync')}
            value={t('context.lastSyncValue', { time: foundation.context.lastSuccessfulSync })}
            testID="last-sync-context"
          />
        </View>
      </View>
      <StatusLabel label={t('states.saved.label')} tone="success" testID="save-state-context" />
    </View>
  );
}

const styles = StyleSheet.create({
  cell: {
    gap: 4,
  },
  cellLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  cellValue: {
    fontSize: 16,
    fontWeight: '600',
  },
  container: {
    borderWidth: 1,
    gap: 16,
    padding: 16,
  },
  grid: {
    flexWrap: 'wrap',
    gap: 16,
  },
  phoneCell: {
    flexBasis: '46%',
    flexGrow: 1,
    minWidth: 136,
  },
  tabletCell: {
    flexBasis: '22%',
    flexGrow: 1,
    minWidth: 156,
  },
});
