import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';

const MAX_REASON_LENGTH = 500;

export function AccountPrivacyControls({ online, onRequestDeletion }: {
  online: boolean;
  onRequestDeletion(currentPassword: string, reason?: string): Promise<unknown>;
}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [reason, setReason] = useState('');
  const [failed, setFailed] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const submissionGuard = useRef(false);

  const clearSensitiveState = () => {
    setCurrentPassword('');
    setReason('');
  };
  const cancel = () => {
    clearSensitiveState();
    setFailed(false);
    setArmed(false);
  };
  const submit = async () => {
    if (submissionGuard.current || busy || currentPassword.length < 1 || !online) return;
    submissionGuard.current = true;
    setBusy(true);
    setFailed(false);
    setAccepted(false);
    const password = currentPassword;
    const normalizedReason = reason.trim() || undefined;
    clearSensitiveState();
    try {
      await onRequestDeletion(password, normalizedReason);
      setAccepted(true);
      setArmed(false);
    } catch {
      setFailed(true);
    } finally {
      clearSensitiveState();
      submissionGuard.current = false;
      setBusy(false);
    }
  };

  if (!armed) {
    return (
      <View style={styles.stack}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !online }}
          disabled={!online}
          onPress={() => { setAccepted(false); setArmed(true); }}
          style={[styles.criticalButton, { backgroundColor: palette.critical, minHeight: tokens.size.minimumTouchTarget, opacity: online ? 1 : 0.55 }]}
          testID="arm-deletion"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.surface }]}>{t('field.more.requestDeletion')}</Text>
        </Pressable>
        {accepted ? <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.success }]} testID="deletion-accepted">{t('field.more.deletionAccepted')}</Text> : null}
      </View>
    );
  }

  return (
    <View style={[styles.warning, { borderColor: palette.critical }]} testID="deletion-form">
      <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]}>{t('field.more.deletionWarning')}</Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t('field.more.currentPassword')}</Text>
      <TextInput
        accessibilityLabel={t('field.more.currentPassword')}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        maxFontSizeMultiplier={tokens.type.maximumScale}
        maxLength={1024}
        onChangeText={setCurrentPassword}
        secureTextEntry
        style={[styles.input, { borderColor: palette.border, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
        testID="deletion-current-password"
        textContentType="password"
        value={currentPassword}
      />
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t('field.more.deletionReason')}</Text>
      <TextInput
        accessibilityLabel={t('field.more.deletionReason')}
        editable={!busy}
        maxFontSizeMultiplier={tokens.type.maximumScale}
        maxLength={MAX_REASON_LENGTH}
        multiline
        onChangeText={setReason}
        style={[styles.input, styles.reason, { borderColor: palette.border, color: palette.text }]}
        testID="deletion-reason"
        value={reason}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ busy, disabled: busy || currentPassword.length < 1 || !online }}
        disabled={busy || currentPassword.length < 1 || !online}
        onPress={() => void submit()}
        style={[styles.criticalButton, { backgroundColor: palette.critical, minHeight: tokens.size.minimumTouchTarget, opacity: busy || currentPassword.length < 1 || !online ? 0.55 : 1 }]}
        testID="confirm-deletion"
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.surface }]}>{t('field.more.confirmDeletion')}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={cancel} style={[styles.secondaryButton, { borderColor: palette.border, minHeight: tokens.size.minimumTouchTarget }]} testID="cancel-deletion">
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.actionLabel, { color: palette.text }]}>{t('actions.cancel')}</Text>
      </Pressable>
      {failed ? <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="deletion-error">{t('field.more.deletionFailed')}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actionLabel: { fontSize: 16, fontWeight: '800', lineHeight: 24, textAlign: 'center', writingDirection: 'auto' },
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  criticalButton: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  input: { borderRadius: 10, borderWidth: 1, fontSize: 16, paddingHorizontal: 12, paddingVertical: 10, textAlign: 'auto', writingDirection: 'auto' },
  label: { fontSize: 15, fontWeight: '800', lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  reason: { minHeight: 88, textAlignVertical: 'top' },
  secondaryButton: { alignItems: 'center', borderRadius: 10, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8 },
  stack: { gap: 10 },
  warning: { borderRadius: 10, borderWidth: 1, gap: 10, padding: 12 },
});
