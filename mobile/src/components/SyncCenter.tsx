import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { StatusLabel } from './StatusLabel';
import type { WorkExecutionReceiptState } from '@/features/work-execution';
import type { MobileInboxItem } from '@neryth/shared/mobile';
import { useAppTheme } from '@/design/theme';
import { RecoveryActionButtons } from './RecoveryActionButtons';

const tone = (state: WorkExecutionReceiptState) => {
  if (state === 'APPLIED') return 'success' as const;
  if (state === 'SYNCING' || state === 'ACCEPTED') return 'active' as const;
  if (state === 'LOCAL_DRAFT' || state === 'PENDING_EVIDENCE' || state === 'QUEUED') return 'warning' as const;
  return 'critical' as const;
};

const RECEIPT_PRESENTATION_IDS: Readonly<Record<WorkExecutionReceiptState, string>> = {
  LOCAL_DRAFT: 'local-draft',
  PENDING_EVIDENCE: 'pending-evidence',
  QUEUED: 'queued-work',
  SYNCING: 'syncing-work',
  ACCEPTED: 'server-received',
  APPLIED: 'applied-work',
  RETRYABLE: 'retry-required',
  CONFLICT: 'review-conflict',
  REJECTED: 'rejected-work',
  QUARANTINED: 'quarantined-work',
};

export function SyncCenter({ state, attention }: {
  state: WorkExecutionReceiptState;
  attention?: Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }> | undefined;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  return (
    <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="sync-center">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t('workExecution.sync.title')}
      </Text>
      <StatusLabel label={t(`workExecution.receipts.${state}.label`)} tone={tone(state)} testID={`receipt-${RECEIPT_PRESENTATION_IDS[state]}`} />
      <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="receipt-description">
        {t(`workExecution.receipts.${state}.description`)}
      </Text>
      {attention && attention.allowedActions.length > 0 ? <RecoveryActionButtons item={attention} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
