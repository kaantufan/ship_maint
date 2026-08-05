import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '@/design/theme';

export type UnlockState = 'LOCKED' | 'UNLOCKING' | 'UNLOCKED' | 'REVOKED' | 'KEY_UNAVAILABLE';

export function SecureUnlockGate({
  children,
  onUnlock,
  state,
}: React.PropsWithChildren<{ state: UnlockState; onUnlock(): void }>) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  if (state === 'UNLOCKED') return <>{children}</>;
  const unavailable = state === 'REVOKED' || state === 'KEY_UNAVAILABLE';
  return (
    <View
      accessibilityRole="summary"
      style={[styles.card, { backgroundColor: palette.surface, borderColor: unavailable ? palette.critical : palette.border }]}
      testID="secure-unlock-gate"
    >
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>
        {t(unavailable ? `workExecution.unlock.${state === 'REVOKED' ? 'revokedTitle' : 'keyUnavailableTitle'}` : 'workExecution.unlock.title')}
      </Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>
        {t(unavailable ? `workExecution.unlock.${state === 'REVOKED' ? 'revokedBody' : 'keyUnavailableBody'}` : 'workExecution.unlock.body')}
      </Text>
      {!unavailable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: state === 'UNLOCKING', disabled: state === 'UNLOCKING' }}
          disabled={state === 'UNLOCKING'}
          onPress={onUnlock}
          style={({ pressed }) => [styles.action, {
            backgroundColor: pressed ? palette.focus : palette.action,
            minHeight: tokens.size.minimumTouchTarget,
          }]}
          testID="secure-unlock-action"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionText, { color: palette.onAction }]}>
            {t(state === 'UNLOCKING' ? 'workExecution.unlock.unlocking' : 'workExecution.unlock.action')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  actionText: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 12, padding: 16 },
  title: { fontSize: 20, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
