import { useRouter } from 'expo-router';
import { Linking, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import type { MobileInboxItem } from '@neryth/shared/mobile';

import { useInbox } from '@/field/queries';
import { priorityTone, syncStateTranslationKey, workStatusTone, workStatusTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { canReadInbox } from '@/runtime/fieldOperations';
import { enableDirectPush } from '@/delivery';
import { useDeliveryStore } from '@/store/deliveryStore';
import { Button } from './Button';
import { FieldProjectionState } from './FieldProjectionState';
import { FieldStatePanel } from './FieldStatePanel';
import { ListRow, ListSection } from './ListSection';
import { receiptPresentation } from './RecordStatus';
import { RecoveryActionButtons } from './RecoveryActionButtons';
import { refetchIfEnabled, useScaffoldRefresh } from './ScaffoldRefresh';
import { StatusLabel } from './StatusLabel';
import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';

type SyncAttentionItem = Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }>;

// Notifications feed: operations that need action first, then the most recently updated work and requests.
export function InboxBoard() {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const router = useRouter();
  const { runtime, snapshot } = useMobileRuntime();
  const inbox = useInbox();
  const push = useDeliveryStore((state) => state.push);
  const pushChecked = useDeliveryStore((state) => state.pushChecked);
  const pushDenied = useDeliveryStore((state) => state.pushErrorCode) === 'MOBILE_PUSH_PERMISSION_DENIED';
  useScaffoldRefresh(() => refetchIfEnabled(inbox.query));
  const canRead = canReadInbox(runtime.field.context());
  if (!canRead) return <FieldStatePanel state="permissionDenied" testID="inbox-denied" />;
  const items = inbox.query.data?.data?.items ?? [];
  const attention = items.filter((item): item is SyncAttentionItem => item.kind === 'SYNC_ATTENTION');
  const recent = items.filter((item): item is Exclude<MobileInboxItem, SyncAttentionItem> => item.kind !== 'SYNC_ATTENTION');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const presentInstant = (value: string | null | undefined) => {
    if (!value) return t('context.neverSynced');
    const formatted = formatLocalizedDateTime(value, locale);
    return formatted === INVALID_LOCALIZED_VALUE ? t('context.neverSynced') : formatted;
  };
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  // Push lives under Account > Security; this is where a missed notification hurts, so the way to turn it on is here too.
  // Shown only for a settled state: an explicit needsAction, or disabled after the OS permission has been read.
  const settingsAction = push === 'needsAction' && pushDenied;
  const pushBanner = push === 'needsAction' || (push === 'disabled' && pushChecked) ? (
    <View style={[styles.banner, { backgroundColor: palette.infoBg, borderRadius: tokens.radius.card }]} testID="inbox-push-banner">
      <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{t('field.inbox.pushOff')}</Text>
      <Button
        disabled={!settingsAction && (!snapshot.online || !canWrite)}
        label={t(settingsAction ? 'field.inbox.pushOpenSettings' : 'field.inbox.pushTurnOn')}
        onError={() => undefined}
        onPress={() => settingsAction ? Linking.openSettings() : enableDirectPush(runtime, t('field.more.notificationChannel'))}
        testID="inbox-enable-push"
        variant="primary"
      />
    </View>
  ) : null;
  return (
    <View style={styles.stack}>
    {pushBanner}
    <FieldProjectionState
      empty={items.length === 0}
      emptyTitle={t('field.inbox.emptyTitle')}
      error={inbox.query.error}
      onRetry={() => void inbox.query.refetch()}
      pending={inbox.query.isPending}
      online={snapshot.online}
      state={inbox.query.data?.state}
      testID="inbox"
    >
      <View accessibilityRole="list" style={styles.stack}>
        {attention.length > 0 ? (
          <ListSection testID="inbox-action-needed" title={t('field.inbox.actionNeeded')}>
            {attention.map((item) => (
              <View key={item.recordId} style={styles.attention} testID={`inbox-${item.recordId}`}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
                  {t('field.inbox.syncAttention')}
                </Text>
                <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.meta, { color: palette.mutedText }]}>
                  {t('field.inbox.syncAttentionDescription')}
                </Text>
                <StatusLabel label={t(syncStateTranslationKey(item.state))} tone={receiptPresentation(item.state).tone} />
                {item.retryAt ? (
                  <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.meta, { color: palette.mutedText }]} testID={`inbox-retry-at-${item.recordId}`}>
                    {t('workExecution.sync.retryAt', { time: presentInstant(item.retryAt) })}
                  </Text>
                ) : null}
                {snapshot.online && item.allowedActions.length > 0 ? <RecoveryActionButtons
                  item={item}
                  onRecovered={(receipt) => {
                    if (receipt.outcome === 'CORRECTION_REQUIRED') router.navigate('/(tabs)');
                  }}
                /> : null}
              </View>
            ))}
          </ListSection>
        ) : null}
        {recent.length > 0 ? (
          <ListSection testID="inbox-recent" title={t('field.inbox.recent')}>
            {recent.map((item) => (
              <ListRow
                key={`${item.kind}-${item.recordId}`}
                onPress={() => router.push({
                  pathname: '/(tabs)/inbox/[recordId]',
                  params: { recordId: item.recordId, kind: item.kind === 'WORK_ORDER' ? 'WORK_ORDER' : 'REQUEST' },
                })}
                subtitle={t('field.inbox.updatedAt', { time: presentInstant(item.updatedAt) })}
                testID={`inbox-${item.recordId}`}
                title={item.title}
                trailing={(
                  <View style={styles.chips}>
                    <StatusLabel label={t(`field.priority.${item.priority}`)} tone={priorityTone(item.priority)} />
                    <StatusLabel label={t(workStatusTranslationKey(item.state))} tone={workStatusTone(item.state)} />
                  </View>
                )}
              />
            ))}
          </ListSection>
        ) : null}
      </View>
    </FieldProjectionState>
    </View>
  );
}

const styles = StyleSheet.create({
  attention: { gap: 8, padding: 16 },
  banner: { gap: 12, padding: 16 },
  chips: { alignItems: 'flex-end', gap: 4 },
  meta: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 16 },
  title: { fontSize: 17, fontWeight: '600', lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
});
