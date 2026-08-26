import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { MobileAccountAccess } from '@neryth/shared/mobile';

import { useAppTheme } from '@/design/theme';

export function SubscriptionStatusCard({ access }: { access: MobileAccountAccess | null }) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  if (access?.mode !== 'READ_ONLY') return null;

  return (
    <View
      accessibilityLabel={t('accountAccess.readOnly.accessibilityLabel')}
      accessibilityRole="summary"
      accessibilityValue={{ text: t('accountAccess.readOnly.accessibilityValue') }}
      accessible
      style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.warning }]}
      testID="read-only-access-banner"
    >
      <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t('accountAccess.readOnly.title')}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t('accountAccess.readOnly.description')}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.guidance, { color: palette.text }]}>
        {t('accountAccess.readOnly.guidance')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 12, borderWidth: 1, gap: 6, padding: 14 },
  guidance: { fontSize: 15, fontWeight: '700', lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  title: { fontSize: 18, fontWeight: '800', lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
});
