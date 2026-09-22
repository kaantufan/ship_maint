import { useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { StatusLabel } from './StatusLabel';
import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import type { WorkExecutionReceiptState } from '@/features/work-execution';
import { RecordStatus } from './RecordStatus';

export type ConnectionState = 'unknown' | 'online' | 'offline';
export type SaveState = 'saved' | 'pending' | 'syncing' | 'needsAction';

export interface OperationalContextSnapshot {
  facilityName: string | null;
  sectorName?: string | null;
  identityName: string | null;
  connection: ConnectionState;
  lastSuccessfulSync: string | null;
  saveState: SaveState | null;
  recordState?: WorkExecutionReceiptState | null;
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
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState(false);
  const connectionLabel = context.connection === 'unknown'
    ? t('context.connectionUnknown')
    : t(`context.${context.connection}`);
  const localizedLastSync = context.lastSuccessfulSync
    ? formatLocalizedDateTime(context.lastSuccessfulSync, i18n.resolvedLanguage ?? i18n.language)
    : INVALID_LOCALIZED_VALUE;
  const lastSyncLabel = localizedLastSync !== INVALID_LOCALIZED_VALUE
    ? t('context.lastSyncValue', { time: localizedLastSync })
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
    <View accessibilityLabel={t('context.heading')} style={[styles.container, { borderColor: palette.border }]}
      testID="operational-context">
      <View style={styles.facilityRow}>
        <Ionicons accessible={false} name="business-outline" size={24} color={palette.action} />
        <View accessible accessibilityLabel={`${t('context.facility')}: ${context.facilityName ?? t('context.noActiveFacility')}`}
          style={styles.facilityCopy} testID="facility-context">
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.facilityName, { color: palette.text }]}>
            {context.facilityName ?? t('context.noActiveFacility')}
          </Text>
          {context.sectorName ? <Text maxFontSizeMultiplier={tokens.type.maximumScale}
            style={[styles.cellValue, { color: palette.mutedText }]}>{context.sectorName}</Text> : null}
        </View>
      </View>
      <View style={styles.statusRow}>
        <View accessible accessibilityLabel={`${t('context.connection')}: ${connectionLabel}`}
          style={styles.connection} testID="connection-context">
          <Ionicons accessible={false} name={context.connection === 'online' ? 'wifi-outline' : 'cloud-offline-outline'}
            size={18} color={context.connection === 'offline' ? palette.warning : palette.mutedText} />
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.statusText, { color: palette.mutedText }]}>
            {connectionLabel}
          </Text>
        </View>
        {context.recordState ? <RecordStatus state={context.recordState} compact testID="save-state-context" />
          : context.saveState ? <StatusLabel label={saveStateLabel} tone={saveStateTone} testID="save-state-context" /> : null}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        accessibilityLabel={t('context.details')}
        onBlur={() => setFocused(false)} onFocus={() => setFocused(true)} onPress={() => setExpanded(!expanded)}
        style={({ pressed }) => [styles.detailsButton, {
          minHeight: tokens.size.minimumTouchTarget,
          backgroundColor: pressed ? palette.surface : 'transparent',
          borderColor: focused ? palette.focus : 'transparent',
          borderWidth: tokens.accessibility.focusIndicatorWidth,
        }]} testID="operational-context-details-toggle">
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.detailsLabel, { color: palette.action }]}>
          {t('context.details')}
        </Text>
        <Ionicons accessible={false} name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={palette.action} />
      </Pressable>
      </View>
      {expanded ? <View style={[styles.details, { borderColor: palette.border }]}>
        <ContextCell label={t('context.identity')} value={context.identityName ?? t('context.notSignedIn')} testID="identity-context" />
        <ContextCell label={t('context.lastSync')} value={lastSyncLabel} testID="last-sync-context" />
        {!context.saveState && !context.recordState ? <StatusLabel label={saveStateLabel} tone={saveStateTone} testID="save-state-context" /> : null}
      </View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cell: { gap: 4 },
  cellLabel: { fontSize: 14, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  cellValue: { fontSize: 16, textAlign: 'auto', writingDirection: 'auto' },
  container: { borderBottomWidth: 1, paddingBottom: 12, gap: 8 },
  facilityRow: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  facilityCopy: { flex: 1, gap: 3 },
  facilityName: { fontSize: 20, fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  statusRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  connection: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  statusText: { fontSize: 14, flexShrink: 1, textAlign: 'auto', writingDirection: 'auto' },
  detailsButton: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, maxWidth: '100%', borderRadius: 8, paddingHorizontal: 4 },
  detailsLabel: { fontSize: 14, fontWeight: '600', flexShrink: 1, textAlign: 'auto', writingDirection: 'auto' },
  details: { gap: 16, borderTopWidth: 1, paddingTop: 12 },
});
