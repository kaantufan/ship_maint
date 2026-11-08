import { useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useInbox } from '@/field/queries';
import { syncStateTranslationKey, workStatusTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { canReadInbox } from '@/runtime/fieldOperations';
import { FieldRecordCard } from './FieldRecordCard';
import { FieldProjectionState } from './FieldProjectionState';
import { FieldStatePanel } from './FieldStatePanel';
import { RecoveryActionButtons } from './RecoveryActionButtons';
import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';

export function InboxBoard() {
  const { t, i18n } = useTranslation();
  const { palette } = useAppTheme();
  const router = useRouter();
  const { runtime, snapshot } = useMobileRuntime();
  const inbox = useInbox();
  const canRead = canReadInbox(runtime.field.context());
  if (!canRead) return <FieldStatePanel state="permissionDenied" testID="inbox-denied" />;
  const items = inbox.query.data?.data?.items ?? [];
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const presentInstant = (value: string | null | undefined) => {
    if (!value) return t('context.neverSynced');
    const formatted = formatLocalizedDateTime(value, locale);
    return formatted === INVALID_LOCALIZED_VALUE ? t('context.neverSynced') : formatted;
  };
  return (
    <FieldProjectionState
      empty={items.length === 0}
      error={inbox.query.error}
      onRetry={() => void inbox.query.refetch()}
      pending={inbox.query.isPending}
      online={snapshot.online}
      state={inbox.query.data?.state}
      testID="inbox"
    >
      <View accessibilityRole="list" style={styles.stack}>
        {items.map((item) => {
          return (
            <FieldRecordCard
          actionLabel={item.kind === 'SYNC_ATTENTION' ? undefined : t('actions.open')}
          detail={item.kind === 'SYNC_ATTENTION'
            ? t('field.inbox.syncAttentionDescription')
            : t('field.inbox.updatedAt', { time: presentInstant(item.updatedAt) })}
          key={`${item.kind}-${item.recordId}`}
          onPress={item.kind === 'WORK_ORDER'
            ? () => router.push({ pathname: '/(tabs)/inbox/[recordId]', params: { recordId: item.recordId, kind: 'WORK_ORDER' } })
            : item.kind === 'OWN_REQUEST'
              ? () => router.push({ pathname: '/(tabs)/inbox/[recordId]', params: { recordId: item.recordId, kind: 'REQUEST' } })
              : undefined}
          status={t(item.kind === 'SYNC_ATTENTION'
            ? syncStateTranslationKey(item.state)
            : workStatusTranslationKey(item.state))}
          testID={`inbox-${item.recordId}`}
          title={item.kind === 'SYNC_ATTENTION' ? t('field.inbox.syncAttention') : item.title}
        >
          {item.kind === 'SYNC_ATTENTION'
            ? <>
              {item.retryAt ? (
                <Text style={[styles.meta, { color: palette.mutedText }]} testID={`inbox-retry-at-${item.recordId}`}>
                  {t('workExecution.sync.retryAt', { time: presentInstant(item.retryAt) })}
                </Text>
              ) : null}
              {snapshot.online && item.allowedActions.length > 0 ? <RecoveryActionButtons
                item={item}
                onRecovered={(receipt) => {
                  if (receipt.outcome === 'CORRECTION_REQUIRED') router.navigate('/(tabs)');
                }}
              /> : null}
            </>
            : null}
            </FieldRecordCard>
          );
        })}
      </View>
    </FieldProjectionState>
  );
}

const styles = StyleSheet.create({
  meta: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 12 },
});
