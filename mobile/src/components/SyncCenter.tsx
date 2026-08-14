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

const SAFE_DIAGNOSTIC_CODE = /^[A-Z][A-Z0-9_]{0,127}$/;

export function SyncCenter({ state, attention, errorCode }: {
  state: WorkExecutionReceiptState;
  attention?: Extract<MobileInboxItem, { kind: 'SYNC_ATTENTION' }> | undefined;
  errorCode?: string | null;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const diagnosticCode = errorCode && SAFE_DIAGNOSTIC_CODE.test(errorCode) ? errorCode : null;
  return (
    <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="sync-center">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t('workExecution.sync.title')}
      </Text>
      <StatusLabel label={t(`workExecution.receipts.${state}.label`)} tone={tone(state)} testID={`receipt-${state}`} />
      <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="receipt-description">
        {t(`workExecution.receipts.${state}.description`)}
      </Text>
      {diagnosticCode ? (
        <View
          accessible={false}
          collapsable={false}
          style={styles.diagnosticMarker}
          testID={`sync-error-${diagnosticCode}`}
        />
      ) : null}
      {attention && attention.allowedActions.length > 0 ? <RecoveryActionButtons item={attention} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  diagnosticMarker: { bottom: 0, height: 1, opacity: 0.01, position: 'absolute', right: 0, width: 1 },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
