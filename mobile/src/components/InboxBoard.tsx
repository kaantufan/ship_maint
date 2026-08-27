import { useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useInbox } from '@/field/queries';
import { syncStateTranslationKey, workStatusTranslationKey } from '@/i18n/fieldLabels';
import { useMobileRuntime } from '@/runtime/context';
import { canReadInbox } from '@/runtime/fieldOperations';
import { FieldRecordCard } from './FieldRecordCard';
import { FieldStatePanel } from './FieldStatePanel';
import { RecoveryActionButtons } from './RecoveryActionButtons';
import { useAppTheme } from '@/design/theme';

export function InboxBoard() {
  const { t, i18n } = useTranslation();
  const { palette } = useAppTheme();
  const router = useRouter();
  const { runtime, snapshot } = useMobileRuntime();
  const inbox = useInbox();
  const canRead = canReadInbox(runtime.field.context());
  if (!canRead) return <FieldStatePanel state="permissionDenied" testID="inbox-denied" />;
  if (!snapshot.online) return <FieldStatePanel state="offlineNoCache" testID="inbox-offline" />;
  if (inbox.query.isPending) return <FieldStatePanel state="loading" testID="inbox-loading" />;
  if (inbox.query.isError) return <FieldStatePanel onRetry={() => void inbox.query.refetch()} state="stale" testID="inbox-error" />;
  const items = inbox.query.data?.items ?? [];
  if (items.length === 0) return <FieldStatePanel state="empty" testID="inbox-empty" />;
  return (
    <View accessibilityRole="list" style={styles.stack}>
      {items.map((item) => {
        return (
          <FieldRecordCard
          actionLabel={item.kind === 'SYNC_ATTENTION' ? undefined : t('actions.open')}
          detail={item.kind === 'SYNC_ATTENTION'
            ? t('field.inbox.syncAttentionDescription')
            : t('field.inbox.updatedAt', { time: item.updatedAt ?? t('context.neverSynced') })}
          key={`${item.kind}-${item.recordId}`}
          onPress={item.kind === 'WORK_ORDER'
            ? () => router.push({ pathname: '/(tabs)/work', params: { recordId: item.recordId, kind: 'WORK_ORDER' } })
            : item.kind === 'OWN_REQUEST'
              ? () => router.push({ pathname: '/(tabs)/work', params: { recordId: item.recordId, kind: 'REQUEST' } })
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
                  {t('workExecution.sync.retryAt', { time: new Date(item.retryAt).toLocaleString(i18n.language) })}
                </Text>
              ) : null}
              {item.allowedActions.length > 0 ? <RecoveryActionButtons
                item={item}
                onRecovered={(receipt) => {
                  if (receipt.outcome === 'CORRECTION_REQUIRED') router.push('/(tabs)/work');
                }}
              /> : null}
            </>
            : null}
          </FieldRecordCard>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  meta: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 12 },
});
