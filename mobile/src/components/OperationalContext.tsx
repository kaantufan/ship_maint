import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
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
  // Show only the time (the checkmark already says "synced"); the full sentence stays the accessibility label.
  timeOnly?: boolean;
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
    : { tone: 'success', labelKey: 'context.syncedAt', params: { time }, ...(sameDay ? { timeOnly: true } : {}) };
}

// Below this width a bare time ("19:19") is all the pill can afford; wider screens say what the time is ("Last updated 19:19").
const FULL_SYNC_LABEL_WIDTH = 390;

interface OperationalContextProps {
  context?: OperationalContextSnapshot | undefined;
  roleName?: string | null | undefined;
  onFacilityPress?: (() => void) | undefined;
  onSyncPress?: (() => void) | undefined;
}

// App bar: facility + identity on the left, the sync pill (and a draft chip) on the right.
export function OperationalContext({
  context = EMPTY_OPERATIONAL_CONTEXT,
  roleName,
  onFacilityPress,
  onSyncPress,
}: OperationalContextProps) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  // At large text the facility name takes the full row and the sync pill wraps beneath it.
  const { fontScale, width } = useWindowDimensions();
  const scaledText = fontScale >= RESPONSIVE_LIMITS.scaledTextThreshold;
  const connectionLabel = context.connection === 'unknown'
    ? t('context.connectionUnknown')
    : t(`context.${context.connection}`);
  const pill = resolveSyncPill(context, i18n.resolvedLanguage ?? i18n.language);
  const pillLabel = t(pill.labelKey, pill.params ?? {});
  // A record/save status competes for the same row, so the sync pill drops to its bare time to keep one line.
  const hasSecondaryStatus = Boolean(context.recordState ?? context.saveState);
  const facilityName = context.facilityName ?? t('context.noActiveFacility');
  const identityName = context.identityName ?? t('context.notSignedIn');
  const identity = roleName ? t('context.identityValue', { name: identityName, role: roleName }) : identityName;
  const initials = identityInitials(context.identityName);
  const saveStateTone = context.saveState === 'saved'
    ? 'success'
    : context.saveState === 'needsAction'
      ? 'critical'
      : context.saveState === 'syncing'
        ? 'active'
        : 'neutral';
  // The visible capsule is 36pt; the pressable around it keeps the 48pt touch target.
  const facilityBody = (
    <View style={[styles.capsule, { backgroundColor: palette.surface }]}>
      <Ionicons accessible={false} name="business-outline" size={16} color={palette.action} />
      <View style={styles.capsuleCopy}>
        <Text
          maxFontSizeMultiplier={tokens.type.maximumScale}
          numberOfLines={scaledText ? undefined : 1}
          style={[styles.facilityName, { color: palette.text }]}
        >
          {facilityName}
        </Text>
        {context.sectorName ? (
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} numberOfLines={scaledText ? undefined : 1} style={[styles.caption, { color: palette.mutedText }]}>
            {context.sectorName}
          </Text>
        ) : null}
      </View>
      {onFacilityPress ? <Ionicons accessible={false} name="chevron-down" size={12} color={palette.mutedText} /> : null}
    </View>
  );
  const pillBody = (
    <View style={styles.pillBody} testID="connection-context">
      <StatusLabel
        {...(pill.icon ? { icon: pill.icon } : {})}
        accessibilityLabel={pillLabel}
        label={pill.timeOnly && pill.params && (width < FULL_SYNC_LABEL_WIDTH || hasSecondaryStatus) ? pill.params.time : pillLabel}
        testID="last-sync-context"
        tone={pill.tone}
      />
    </View>
  );

  return (
    <View
      accessibilityLabel={t('context.heading')}
      style={[styles.container, scaledText && styles.wrap]}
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
      </View>
      <View style={[styles.trailingGroup, scaledText && styles.wrap]}>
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
      {/* The avatar stands for the signed-in identity: initials for sighted users, the full name and role for assistive tech. */}
      <View
        accessible
        accessibilityLabel={`${t('context.identity')}: ${identity}`}
        style={[styles.avatar, { backgroundColor: palette.infoBg }]}
        testID="identity-context"
      >
        {initials ? (
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no"
            maxFontSizeMultiplier={1.3}
            style={[styles.initials, { color: palette.actionPressed }]}
          >
            {initials}
          </Text>
        ) : <Ionicons accessible={false} name="person-outline" size={18} color={palette.actionPressed} />}
      </View>
      </View>
    </View>
  );
}

// First letters of the first and last word of the name ("Ömer Kaya" -> "ÖK").
function identityInitials(name: string | null): string {
  const words = (name ?? '').trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return '';
  const letters = [words[0]!, ...(words.length > 1 ? [words[words.length - 1]!] : [])];
  return letters.map((word) => Array.from(word)[0] ?? '').join('').toLocaleUpperCase();
}

const styles = StyleSheet.create({
  avatar: { alignItems: 'center', borderRadius: 18, height: 36, justifyContent: 'center', width: 36 },
  capsule: { alignItems: 'center', alignSelf: 'flex-start', borderRadius: 18, flexDirection: 'row', flexShrink: 1, gap: 6, maxWidth: '100%', minHeight: 36, paddingEnd: 12, paddingStart: 10, paddingVertical: 4 },
  capsuleCopy: { flexShrink: 1 },
  caption: { fontSize: 12, lineHeight: 16, textAlign: 'auto', writingDirection: 'auto' },
  container: { alignItems: 'center', columnGap: 8, flexDirection: 'row', justifyContent: 'space-between', rowGap: 4 },
  facility: { justifyContent: 'center' },
  facilityName: { flexShrink: 1, fontSize: 15, fontWeight: '600', lineHeight: 20, textAlign: 'auto', writingDirection: 'auto' },
  // One row at every sync state: the facility name gives way (ellipsis), the sync pill and avatar keep their size.
  identityColumn: { flexBasis: 0, flexGrow: 1, flexShrink: 1, minWidth: 72 },
  identityColumnScaled: { flexBasis: '100%' },
  initials: { fontSize: 14, fontWeight: '700', lineHeight: 18, textAlign: 'center' },
  pill: { flexShrink: 1, justifyContent: 'center', maxWidth: '100%' },
  pillBody: { flexShrink: 1 },
  trailingGroup: { alignItems: 'center', columnGap: 8, flexDirection: 'row', flexShrink: 1, justifyContent: 'flex-end', rowGap: 4 },
  wrap: { flexWrap: 'wrap' },
});
