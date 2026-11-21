import type { WorkExecutionReceiptState } from '@/features/work-execution';

import { useTranslation } from 'react-i18next';
import { StyleSheet } from 'react-native';
import { AppText as Text } from './AppText';

import { useAppTheme } from '@/design/theme';
import { EnterTransition } from './motion';
import { StatusLabel } from './StatusLabel';

type RecordTone = 'neutral' | 'active' | 'warning' | 'critical' | 'success';
export const RECEIPT_PRESENTATION = {
  LOCAL_DRAFT: { id: 'local-draft', tone: 'neutral' },
  PENDING_EVIDENCE: { id: 'pending-evidence', tone: 'warning' },
  QUEUED: { id: 'queued-work', tone: 'warning' },
  SYNCING: { id: 'syncing-work', tone: 'active' },
  ACCEPTED: { id: 'server-received', tone: 'active' },
  APPLIED: { id: 'applied-work', tone: 'success' },
  RETRYABLE: { id: 'retry-required', tone: 'warning' },
  CONFLICT: { id: 'review-conflict', tone: 'critical' },
  REJECTED: { id: 'rejected-work', tone: 'critical' },
  QUARANTINED: { id: 'quarantined-work', tone: 'critical' },
} as const satisfies Record<WorkExecutionReceiptState, { id: string; tone: RecordTone }>;

export function receiptPresentation(state: string): { id: string; tone: RecordTone } {
  return Object.hasOwn(RECEIPT_PRESENTATION, state)
    ? RECEIPT_PRESENTATION[state as WorkExecutionReceiptState]
    : { id: 'unknown-record', tone: 'critical' };
}

export function RecordStatus({ state, testID = 'record-status', compact = false }: { state: string; testID?: string; compact?: boolean }) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const knownState = Object.hasOwn(RECEIPT_PRESENTATION, state) ? state as WorkExecutionReceiptState : null;
  const label = knownState ? t(`workExecution.receipts.${knownState}.label`) : t('states.unavailable.title');
  const description = knownState ? t(`workExecution.receipts.${knownState}.description`) : t('states.unavailable.description');
  return (
    <EnterTransition accessibilityRole="summary" style={compact ? styles.compact : [styles.container, { borderColor: palette.border, borderRadius: 16 }]} testID={`${testID}-container`}>
      <StatusLabel label={label} tone={receiptPresentation(state).tone} testID={testID} />
      {!compact ? <Text accessibilityLiveRegion="polite" testID="receipt-description" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.description, { color: palette.mutedText }]}>
        {description}
      </Text> : null}
    </EnterTransition>
  );
}

const styles = StyleSheet.create({
  compact: { flexShrink: 1 },
  container: { borderWidth: 1, gap: 8, padding: 12 },
  description: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
});
