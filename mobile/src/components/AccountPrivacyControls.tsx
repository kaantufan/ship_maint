import { useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { Button } from './Button';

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
        <Button
          disabled={!online}
          label={t('field.more.requestDeletion')}
          onPress={() => { setAccepted(false); setArmed(true); }}
          testID="arm-deletion"
          variant="destructive"
        />
        {accepted ? <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.success }]} testID="deletion-accepted">{t('field.more.deletionAccepted')}</Text> : null}
      </View>
    );
  }

  return (
    <View style={[styles.warning, { backgroundColor: palette.criticalBg, borderRadius: tokens.radius.control }]} testID="deletion-form">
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
        style={[styles.input, { borderColor: palette.fieldBorder, borderRadius: tokens.radius.control, color: palette.text, minHeight: tokens.size.field }]}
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
        style={[styles.input, styles.reason, { borderColor: palette.fieldBorder, borderRadius: tokens.radius.control, color: palette.text }]}
        testID="deletion-reason"
        value={reason}
      />
      <Button
        busy={busy}
        disabled={currentPassword.length < 1 || !online}
        label={t('field.more.confirmDeletion')}
        onPress={() => void submit()}
        testID="confirm-deletion"
        variant="danger"
      />
      <Button disabled={busy} label={t('actions.cancel')} onPress={cancel} testID="cancel-deletion" />
      {failed ? <Text accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="deletion-error">{t('field.more.deletionFailed')}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  input: { borderWidth: 1, fontSize: 16, paddingHorizontal: 12, paddingVertical: 10, textAlign: 'auto', writingDirection: 'auto' },
  label: { fontSize: 15, fontWeight: '600', lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  reason: { minHeight: 88, textAlignVertical: 'top' },
  stack: { gap: 10 },
  warning: { gap: 10, padding: 12 },
});
