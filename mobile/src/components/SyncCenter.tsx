import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import type {
  MobileInboxItem,
} from '@neryth/shared/mobile';

import type { WorkExecutionReceiptState } from '@/features/work-execution';
import type { DurableSyncRecoveryReceipt } from '@/sync/recoveryJournal';
import type { FieldProjectionStatus } from '@/field/projectionCache';
import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime, INVALID_LOCALIZED_VALUE } from '@/presentation/localizedFormatters';
import { RecoveryActionButtons } from './RecoveryActionButtons';
import { StatusLabel } from './StatusLabel';
import { RecordStatus, receiptPresentation } from './RecordStatus';
import { FieldProjectionState } from './FieldProjectionState';
import { FieldStatePanel } from './FieldStatePanel';

type SyncAttentionItem = Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }>;
type SyncFilter = 'ALL' | SyncAttentionItem['state'] | 'RECOVERED';

const tone = (state: WorkExecutionReceiptState) => receiptPresentation(state).tone;

const FILTERS: readonly SyncFilter[] = [
  'ALL', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED', 'RECOVERED',
];

function filterPresentationId(filter: SyncFilter): string {
  if (filter === 'ALL') return 'all';
  if (filter === 'RECOVERED') return 'recovered';
  return receiptPresentation(filter).id;
}

export function SyncCenter({
  state, attentions = [], recoveredReceipts = [], historyUnavailable = false,
  inbox, historyStatus, onRecovered,
}: {
  state?: WorkExecutionReceiptState | undefined;
  attentions?: readonly SyncAttentionItem[] | undefined;
  recoveredReceipts?: readonly DurableSyncRecoveryReceipt[] | undefined;
  historyUnavailable?: boolean | undefined;
  inbox?: Readonly<{
    state: FieldProjectionStatus | undefined;
    pending: boolean;
    error: unknown;
    online: boolean;
    onRetry?: () => void;
  }>;
  historyStatus?: 'loading' | 'ready' | 'unavailable' | 'unknown';
  onRecovered?(receipt: DurableSyncRecoveryReceipt['response']): void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [filter, setFilter] = useState<SyncFilter>('ALL');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const presentInstant = (value: string) => {
    const formatted = formatLocalizedDateTime(value, locale);
    return formatted === INVALID_LOCALIZED_VALUE ? t('context.neverSynced') : formatted;
  };
  const visibleAttentions = filter === 'ALL'
    ? attentions
    : filter === 'RECOVERED' ? [] : attentions.filter((item) => item.state === filter);
  const visibleReceipts = filter === 'ALL' || filter === 'RECOVERED' ? recoveredReceipts : [];
  const resolvedHistoryStatus = historyUnavailable ? 'unavailable' : historyStatus;
  const verifiedInbox = inbox?.state === 'FRESH' && !inbox.pending && inbox.error == null;
  const empty = verifiedInbox && resolvedHistoryStatus === 'ready' && !state
    && attentions.length === 0 && recoveredReceipts.length === 0;
  const filterEmpty = filter !== 'ALL' && visibleAttentions.length === 0 && visibleReceipts.length === 0
    && (attentions.length > 0 || recoveredReceipts.length > 0);
  const attentionContent = visibleAttentions.length > 0 ? (
    <View accessibilityRole="list" style={styles.stack}>
      {visibleAttentions.map((item) => (
        <View
          accessibilityRole="summary"
          key={item.recordId}
          style={[styles.item, { borderColor: palette.border }]}
          testID={`sync-attention-${item.recordId}`}
        >
          <StatusLabel
            label={t(`workExecution.receipts.${item.state}.label`)}
            tone={tone(item.state)}
            testID={`sync-attention-state-${item.recordId}`}
          />
          {item.retryAt ? (
            <Text style={[styles.body, { color: palette.mutedText }]} testID={`sync-attention-retry-at-${item.recordId}`}>
              {t('workExecution.sync.retryAt', { time: presentInstant(item.retryAt) })}
            </Text>
          ) : null}
          {item.updatedAt ? (
            <Text style={[styles.body, { color: palette.mutedText }]}>
              {t('field.inbox.updatedAt', { time: presentInstant(item.updatedAt) })}
            </Text>
          ) : null}
          {item.allowedActions.length > 0
            ? <RecoveryActionButtons item={item} {...(onRecovered ? { onRecovered } : {})} />
            : null}
        </View>
      ))}
    </View>
  ) : null;
  return (
    <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="sync-center">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t('workExecution.sync.title')}
      </Text>
      {state ? <RecordStatus state={state} testID={`receipt-${receiptPresentation(state).id}`} /> : null}
      {attentions.length > 0 || recoveredReceipts.length > 0 ? (
        <View accessibilityRole="radiogroup" style={styles.filters}>
          {FILTERS.map((candidate) => {
            const selected = filter === candidate;
            return (
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                key={candidate}
                onPress={() => setFilter(candidate)}
                style={[styles.filter, {
                  backgroundColor: selected ? palette.action : palette.surface,
                  borderColor: selected ? palette.focus : palette.border,
                  borderWidth: selected ? tokens.accessibility.focusIndicatorWidth : 1,
                  minHeight: tokens.size.minimumTouchTarget,
                }]}
                testID={`sync-filter-${filterPresentationId(candidate)}`}
              >
                <Text style={{ color: selected ? palette.onAction : palette.text, fontWeight: '800' }}>
                  {t(`workExecution.sync.filters.${candidate}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {inbox ? (
        <FieldProjectionState {...inbox} empty={false} testID="sync-inbox">
          {attentionContent}
        </FieldProjectionState>
      ) : attentionContent}
      {visibleReceipts.length > 0 ? (
        <View accessibilityRole="list" style={styles.stack}>
          {visibleReceipts.map((record) => {
            const receipt = record.response;
            return (
              <View
                accessibilityRole="summary"
                key={record.receiptHash}
                style={[styles.item, { borderColor: palette.border }]}
                testID={`sync-receipt-${record.receiptHash}`}
              >
                <StatusLabel
                  label={t(`workExecution.sync.outcomes.${receipt.outcome}`)}
                  tone={receipt.outcome === 'CORRECTION_REQUIRED' ? 'warning' : 'success'}
                  testID={`sync-receipt-outcome-${receipt.operationId}`}
                />
                <Text style={[styles.body, { color: palette.mutedText }]}>
                  {t('workExecution.sync.receiptAt', {
                    time: presentInstant(receipt.processedAt),
                  })}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
      {resolvedHistoryStatus === 'loading' || resolvedHistoryStatus === 'unknown' ? (
        <FieldStatePanel
          state={resolvedHistoryStatus === 'loading' ? 'loading' : 'unavailable'}
          testID={`sync-recovery-history-${resolvedHistoryStatus}`}
        />
      ) : null}
      {resolvedHistoryStatus === 'unavailable' ? (
        <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="sync-recovery-history-error">
          {t('field.more.actionFailed')}
        </Text>
      ) : null}
      {filterEmpty ? (
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="sync-center-filter-empty">
          {t('workExecution.sync.filterEmpty')}
        </Text>
      ) : null}
      {empty ? (
        <Text style={[styles.body, { color: palette.mutedText }]} testID="sync-center-empty">
          {t('field.more.noPendingDescription')}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  filter: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 12 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  item: { borderRadius: 12, borderWidth: 1, gap: 10, padding: 12 },
  stack: { gap: 10 },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
