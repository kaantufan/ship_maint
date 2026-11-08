import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps, ReactNode } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { StatusLabel } from './StatusLabel';
import { RESPONSIVE_LIMITS } from '@/design/responsive';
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
  /** True while the runtime is running an online sync attempt. */
  syncing?: boolean;
}

export const EMPTY_OPERATIONAL_CONTEXT: OperationalContextSnapshot = {
  facilityName: null,
  identityName: null,
  connection: 'unknown',
  lastSuccessfulSync: null,
  saveState: null,
};

type IconName = ComponentProps<typeof Ionicons>['name'];
type PillTone = ComponentProps<typeof StatusLabel>['tone'];

export interface SyncPillState {
  tone: PillTone;
  labelKey: string;
  params?: { time: string };
  icon?: IconName;
}

// One honest sync state for the app bar. Order matters: attention beats progress beats connectivity.
export function resolveSyncPill(context: OperationalContextSnapshot, locale = 'en', now: Date = new Date()): SyncPillState {
  if (context.saveState === 'needsAction') return { tone: 'critical', labelKey: 'states.needsAction.label' };
  if (context.syncing === true || context.saveState === 'syncing') {
    return { tone: 'active', labelKey: 'states.syncing.label', icon: 'sync' };
  }
  if (context.connection === 'offline') {
    return context.saveState === 'pending'
      ? { tone: 'warning', labelKey: 'context.offlineWaiting', icon: 'cloud-offline-outline' }
      : { tone: 'neutral', labelKey: 'context.offline', icon: 'cloud-offline-outline' };
  }
  if (context.connection === 'unknown') return { tone: 'neutral', labelKey: 'context.connectionUnknown' };
  // Today (device timezone) shows the time only: the full date wraps the app bar at 402pt.
  const synced = context.lastSuccessfulSync ? new Date(context.lastSuccessfulSync) : null;
  const sameDay = synced !== null && synced.toDateString() === now.toDateString();
  const time = context.lastSuccessfulSync
    ? formatLocalizedDateTime(context.lastSuccessfulSync, locale, sameDay ? { timeStyle: 'short' } : undefined)
    : INVALID_LOCALIZED_VALUE;
  return time === INVALID_LOCALIZED_VALUE
    ? { tone: 'neutral', labelKey: 'context.neverSynced' }
    : { tone: 'success', labelKey: 'context.syncedAt', params: { time } };
}

interface OperationalContextProps {
  context?: OperationalContextSnapshot | undefined;
  roleName?: string | null | undefined;
  onFacilityPress?: (() => void) | undefined;
  onSyncPress?: (() => void) | undefined;
  trailing?: ReactNode;
}

// App bar: facility + identity on the left, the sync pill (and a draft chip) on the right.
export function OperationalContext({
  context = EMPTY_OPERATIONAL_CONTEXT,
  roleName,
  onFacilityPress,
  onSyncPress,
  trailing,
}: OperationalContextProps) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  // At large text the facility name takes the full row and the sync pill wraps beneath it.
  const scaledText = useWindowDimensions().fontScale >= RESPONSIVE_LIMITS.scaledTextThreshold;
  const connectionLabel = context.connection === 'unknown'
    ? t('context.connectionUnknown')
    : t(`context.${context.connection}`);
  const pill = resolveSyncPill(context, i18n.resolvedLanguage ?? i18n.language);
  const pillLabel = t(pill.labelKey, pill.params ?? {});
  const facilityName = context.facilityName ?? t('context.noActiveFacility');
  const identityName = context.identityName ?? t('context.notSignedIn');
  const identity = roleName ? t('context.identityValue', { name: identityName, role: roleName }) : identityName;
  const saveStateTone = context.saveState === 'saved'
    ? 'success'
    : context.saveState === 'needsAction'
      ? 'critical'
      : context.saveState === 'syncing'
        ? 'active'
        : 'neutral';
  const facilityBody = (
    <>
      <View style={styles.facilityLine}>
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.facilityName, { color: palette.text }]}
        >
          {facilityName}
        </Text>
        {onFacilityPress ? <Ionicons accessible={false} name="chevron-down" size={18} color={palette.action} /> : null}
      </View>
      {context.sectorName ? (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.caption, { color: palette.mutedText }]}>
          {context.sectorName}
        </Text>
      ) : null}
    </>
  );
  const pillBody = (
    <View style={styles.pillBody} testID="connection-context">
      <StatusLabel
        {...(pill.icon ? { icon: pill.icon } : {})}
        label={pillLabel}
        testID="last-sync-context"
        tone={pill.tone}
      />
    </View>
  );

  return (
    <View
      accessibilityLabel={t('context.heading')}
      style={[styles.container, { borderColor: palette.border }]}
      testID="operational-context"
    >
      <View style={[styles.identityColumn, scaledText && styles.identityColumnScaled]}>
        {onFacilityPress ? (
          <Pressable
            accessibilityHint={t('context.changeFacility')}
            accessibilityLabel={`${t('context.facility')}: ${facilityName}`}
            accessibilityRole="button"
            onPress={onFacilityPress}
            style={[styles.facility, { minHeight: tokens.size.minimumTouchTarget }]}
            testID="facility-context"
          >
            {facilityBody}
          </Pressable>
        ) : (
          <View
            accessible
            accessibilityLabel={`${t('context.facility')}: ${facilityName}`}
            accessibilityRole="header"
            style={styles.facility}
            testID="facility-context"
          >
            {facilityBody}
          </View>
        )}
        <Text
          accessibilityLabel={`${t('context.identity')}: ${identity}`}
          maxFontSizeMultiplier={tokens.type.maximumScale}
          style={[styles.caption, { color: palette.mutedText }]}
          testID="identity-context"
        >
          {identity}
        </Text>
      </View>
      {onSyncPress ? (
        <Pressable
          accessibilityHint={t('context.openSyncCenter')}
          accessibilityLabel={`${t('context.connection')}: ${connectionLabel}. ${pillLabel}`}
          accessibilityRole="button"
          onPress={onSyncPress}
          style={[styles.pill, { minHeight: tokens.size.minimumTouchTarget }]}
          testID="sync-pill"
        >
          {pillBody}
        </Pressable>
      ) : (
        <View
          accessible
          accessibilityLabel={`${t('context.connection')}: ${connectionLabel}. ${pillLabel}`}
          style={styles.pill}
          testID="sync-pill"
        >
          {pillBody}
        </View>
      )}
      {context.recordState ? <RecordStatus state={context.recordState} compact testID="save-state-context" />
        : context.saveState ? (
          <StatusLabel label={t(`states.${context.saveState}.label`)} tone={saveStateTone} testID="save-state-context" />
        ) : null}
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  caption: { fontSize: 13, lineHeight: 18, textAlign: 'auto', writingDirection: 'auto' },
  container: { alignItems: 'center', borderBottomWidth: 1, columnGap: 8, flexDirection: 'row', flexWrap: 'wrap', paddingBottom: 8, rowGap: 4 },
  facility: { justifyContent: 'center' },
  facilityLine: { alignItems: 'center', flexDirection: 'row', gap: 4 },
  facilityName: { flexShrink: 1, fontSize: 17, fontWeight: '600', lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  identityColumn: { flexBasis: 160, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  identityColumnScaled: { flexBasis: '100%' },
  pill: { flexShrink: 1, justifyContent: 'center', maxWidth: '100%' },
  pillBody: { flexShrink: 1 },
});
