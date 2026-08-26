import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useAppTheme } from '@/design/theme';
import { safeErrorTranslationKey } from '@/presentation/errorPresentation';
import { useMobileRuntime } from '@/runtime/context';

const SignInSchema = z.object({
  workspace: z.string().trim().min(2).max(255),
  identifier: z.string().trim().min(2).max(320),
  password: z.string().min(1).max(1_024),
}).strict();

type SignInValues = z.infer<typeof SignInSchema>;

export function MobileSignIn() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const { control, handleSubmit, formState: { isSubmitting } } = useForm<SignInValues>({
    resolver: zodResolver(SignInSchema),
    defaultValues: { workspace: '', identifier: '', password: '' },
  });
  const busy = isSubmitting || snapshot.phase === 'STARTING' || snapshot.phase === 'AUTHENTICATING';

  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="production-sign-in">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{t('runtime.signIn.title')}</Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('runtime.signIn.description')}</Text>
      {(['workspace', 'identifier', 'password'] as const).map((name) => (
        <Controller
          control={control}
          key={name}
          name={name}
          render={({ field: { onBlur, onChange, value }, fieldState: { invalid } }) => (
            <View style={styles.field}>
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t(`runtime.signIn.${name}`)}</Text>
              <TextInput
                accessibilityLabel={t(`runtime.signIn.${name}`)}
                accessibilityState={{ disabled: busy }}
                autoCapitalize={name === 'password' ? 'none' : 'none'}
                autoCorrect={false}
                editable={!busy}
                maxFontSizeMultiplier={tokens.type.maximumScale}
                onBlur={onBlur}
                onChangeText={onChange}
                secureTextEntry={name === 'password'}
                style={[styles.input, {
                  borderColor: invalid ? palette.critical : palette.border,
                  color: palette.text,
                  minHeight: tokens.size.minimumTouchTarget,
                }]}
                testID={`sign-in-${name}`}
                value={value}
              />
            </View>
          )}
        />
      ))}
      {snapshot.errorCode ? (
        <Text accessibilityLiveRegion="assertive" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="sign-in-error">
          {t(safeErrorTranslationKey('signInFailed'))}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ busy, disabled: busy }}
        disabled={busy}
        onPress={handleSubmit((values) => runtime.signIn(values))}
        style={({ pressed }) => [styles.action, {
          backgroundColor: pressed ? palette.focus : palette.action,
          minHeight: tokens.size.minimumTouchTarget,
          opacity: busy ? 0.55 : 1,
        }]}
        testID="sign-in-submit"
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.onAction, fontSize: 16, fontWeight: '800' }}>
          {t(busy ? 'runtime.signIn.working' : 'runtime.signIn.action')}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 16, borderWidth: 1, gap: 16, padding: 16 },
  field: { gap: 8 },
  input: { borderRadius: 10, borderWidth: 1, fontSize: 16, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  label: { fontSize: 16, fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  title: { fontSize: 24, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
