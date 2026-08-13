import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';

import { StatusLabel } from './StatusLabel';
import { useAppTheme } from '@/design/theme';

export type ConnectionState = 'unknown' | 'online' | 'offline';
export type SaveState = 'saved' | 'pending' | 'syncing' | 'needsAction';

export interface OperationalContextSnapshot {
  facilityName: string | null;
  sectorName?: string | null;
  identityName: string | null;
  connection: ConnectionState;
  lastSuccessfulSync: string | null;
  saveState: SaveState | null;
}

export const EMPTY_OPERATIONAL_CONTEXT: OperationalContextSnapshot = {
  facilityName: null,
  identityName: null,
  connection: 'unknown',
  lastSuccessfulSync: null,
  saveState: null,
};

interface ContextCellProps {
  label: string;
  value: string;
  testID: string;
}

function ContextCell({ label, value, testID }: ContextCellProps) {
  const { palette, tokens } = useAppTheme();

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
        style={[styles.cellLabel, { color: palette.mutedText }]}
      >
        {label}
      </Text>
      <Text
        allowFontScaling
        maxFontSizeMultiplier={tokens.type.maximumScale}
        style={[styles.cellValue, { color: palette.text }]}
      >
        {value}
      </Text>
    </View>
  );
}

interface OperationalContextProps {
  context?: OperationalContextSnapshot | undefined;
}

export function OperationalContext({ context = EMPTY_OPERATIONAL_CONTEXT }: OperationalContextProps) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const { palette, tokens } = useAppTheme();
  const isTablet = width >= tokens.breakpoint.tablet;
  const connectionLabel = context.connection === 'unknown'
    ? t('context.connectionUnknown')
    : t(`context.${context.connection}`);
  const lastSyncLabel = context.lastSuccessfulSync
    ? t('context.lastSyncValue', { time: context.lastSuccessfulSync })
    : t('context.neverSynced');
  const saveStateLabel = context.saveState
    ? t(`states.${context.saveState}.label`)
    : t('context.noActiveRecord');
  const saveStateTone = context.saveState === 'saved'
    ? 'success'
    : context.saveState === 'needsAction'
      ? 'critical'
      : context.saveState === 'syncing'
        ? 'active'
        : 'neutral';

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
      <View style={styles.grid}>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell
            label={t('context.facility')}
            value={context.facilityName
              ? context.sectorName ? `${context.facilityName} · ${context.sectorName}` : context.facilityName
              : t('context.noActiveFacility')}
            testID="facility-context"
          />
        </View>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell
            label={t('context.identity')}
            value={context.identityName ?? t('context.notSignedIn')}
            testID="identity-context"
          />
        </View>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell label={t('context.connection')} value={connectionLabel} testID="connection-context" />
        </View>
        <View style={isTablet ? styles.tabletCell : styles.phoneCell}>
          <ContextCell
            label={t('context.lastSync')}
            value={lastSyncLabel}
            testID="last-sync-context"
          />
        </View>
      </View>
      <StatusLabel label={saveStateLabel} tone={saveStateTone} testID="save-state-context" />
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
    textAlign: 'auto',
    textTransform: 'uppercase',
    writingDirection: 'auto',
  },
  cellValue: {
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  container: {
    borderWidth: 1,
    gap: 16,
    padding: 16,
  },
  grid: {
    flexDirection: 'row',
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
