import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { StatusLabel } from './StatusLabel';
import type { WorkExecutionReceiptState } from '@/features/work-execution';
import { useAppTheme } from '@/design/theme';

const tone = (state: WorkExecutionReceiptState) => {
  if (state === 'APPLIED') return 'success' as const;
  if (state === 'SYNCING' || state === 'ACCEPTED') return 'active' as const;
  if (state === 'LOCAL_DRAFT' || state === 'PENDING_EVIDENCE' || state === 'QUEUED') return 'warning' as const;
  return 'critical' as const;
};

export function SyncCenter({ state }: { state: WorkExecutionReceiptState }) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  return (
    <View accessibilityRole="summary" style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="sync-center">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t('workExecution.sync.title')}
      </Text>
      <StatusLabel label={t(`workExecution.receipts.${state}.label`)} tone={tone(state)} testID={`receipt-${state}`} />
      <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]} testID="receipt-description">
        {t(`workExecution.receipts.${state}.description`)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
