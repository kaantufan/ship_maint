import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';

export type FieldState = 'loading' | 'empty' | 'offlineNoCache' | 'stale' | 'unavailable' | 'permissionDenied' | 'queued' | 'conflict' | 'rejected' | 'recovered';

export function FieldStatePanel({ state, onRetry, testID }: {
  state: FieldState;
  onRetry?: () => void;
  testID: string;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityRole={state === 'conflict' || state === 'rejected' ? 'alert' : 'summary'}
      style={[styles.card, { backgroundColor: palette.surface, borderColor: state === 'conflict' || state === 'rejected' ? palette.critical : palette.border }]}
      testID={testID}
    >
      {state === 'loading' ? <ActivityIndicator accessibilityLabel={t('states.loading.title')} color={palette.action} /> : null}
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t(`states.${state}.title`)}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t(`states.${state}.description`)}
      </Text>
      {onRetry ? (
        <Pressable accessibilityRole="button" onPress={onRetry} style={[styles.action, { backgroundColor: palette.action, minHeight: tokens.size.minimumTouchTarget }]}>
          <Text style={[styles.actionText, { color: palette.onAction }]}>{t('actions.retry')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 10, padding: 16 },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
