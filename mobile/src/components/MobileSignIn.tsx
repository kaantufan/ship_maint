import { useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, TextInput, View, type Text as NativeText } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { focusAccessibilityTarget } from '@/accessibility/focus';
import { useAppTheme } from '@/design/theme';
import { safeErrorTranslationKey } from '@/presentation/errorPresentation';
import { useMobileRuntime } from '@/runtime/context';
import { MotionPressable } from './motion';

const SignInSchema = z.object({
  workspace: z.string().trim().min(2).max(255),
  identifier: z.string().trim().min(2).max(320),
  password: z.string().min(1).max(1_024),
}).strict();

type SignInValues = z.infer<typeof SignInSchema>;
type SignInField = keyof SignInValues;
const SIGN_IN_FIELDS: readonly SignInField[] = ['workspace', 'identifier', 'password'];

export function focusSignInInput(target: TextInput | null | undefined): void {
  if (!target) return;
  target.focus();
  focusAccessibilityTarget(target as unknown as NativeText);
}

export function MobileSignIn({
  focusInput = focusSignInInput,
}: Readonly<{ focusInput?(target: TextInput | null | undefined): void }> = {}) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const inputRefs = useRef<Partial<Record<SignInField, TextInput | null>>>({});
  const submissionGuard = useRef(false);
  const [validationField, setValidationField] = useState<SignInField | null>(null);
  const [focusedField, setFocusedField] = useState<SignInField | null>(null);
  const [submitFocused, setSubmitFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const { control, getValues } = useForm<SignInValues>({
    defaultValues: { workspace: '', identifier: '', password: '' },
  });
  const busy = submitting || snapshot.phase === 'STARTING' || snapshot.phase === 'AUTHENTICATING';
  const submit = async () => {
    if (submissionGuard.current || busy) return;
    const parsed = SignInSchema.safeParse(getValues());
    if (!parsed.success) {
      const invalidFields = new Set<SignInField>();
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field === 'string' && SIGN_IN_FIELDS.includes(field as SignInField)) {
          invalidFields.add(field as SignInField);
        }
      }
      const firstInvalid = SIGN_IN_FIELDS.find((field) => invalidFields.has(field));
      if (!firstInvalid) return;
      setValidationField(firstInvalid);
      focusInput(inputRefs.current[firstInvalid]);
      return;
    }
    submissionGuard.current = true;
    setValidationField(null);
    setSubmitting(true);
    setSubmitFailed(false);
    try {
      await runtime.signIn(parsed.data);
    } catch {
      setSubmitFailed(true);
    } finally {
      submissionGuard.current = false;
      setSubmitting(false);
    }
  };

  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="production-sign-in">
      <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{t('runtime.signIn.title')}</Text>
      <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('runtime.signIn.description')}</Text>
      {SIGN_IN_FIELDS.map((name) => (
        <Controller
          control={control}
          key={name}
          name={name}
          render={({ field: { onBlur, onChange, value } }) => {
            const invalid = validationField === name;
            return (
            <View style={styles.field}>
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t(`runtime.signIn.${name}`)}</Text>
              <TextInput
                accessibilityLabel={t(`runtime.signIn.${name}`)}
                accessibilityHint={invalid ? t(`runtime.signIn.validation.${name}`) : undefined}
                accessibilityState={{ disabled: busy }}
                autoCapitalize="none"
                autoComplete={name === 'identifier' ? 'username' : name === 'password' ? 'current-password' : 'off'}
                textContentType={name === 'identifier' ? 'username' : name === 'password' ? 'password' : 'none'}
                importantForAutofill={name === 'workspace' ? 'no' : 'yes'}
                returnKeyType={name === 'password' ? 'go' : 'next'}
                submitBehavior={name === 'password' ? 'blurAndSubmit' : 'submit'}
                onSubmitEditing={() => {
                  if (busy) return;
                  if (name === 'password') void submit();
                  else focusInput(inputRefs.current[name === 'workspace' ? 'identifier' : 'password']);
                }}
                autoCorrect={false}
                editable={!busy}
                maxFontSizeMultiplier={tokens.type.maximumScale}
                onBlur={() => { setFocusedField((current) => current === name ? null : current); onBlur(); }}
                onChangeText={(nextValue) => {
                  onChange(nextValue);
                  if (validationField === name) setValidationField(null);
                }}
                onFocus={() => setFocusedField(name)}
                ref={(target) => { inputRefs.current[name] = target; }}
                secureTextEntry={name === 'password' && !passwordVisible}
                style={[styles.input, {
                  borderColor: invalid ? palette.critical : focusedField === name ? palette.focus : palette.border,
                  borderWidth: invalid || focusedField === name
                    ? tokens.accessibility.focusIndicatorWidth
                    : 1,
                  color: palette.text,
                  minHeight: tokens.size.minimumTouchTarget,
                }]}
                testID={`sign-in-${name}`}
                value={value}
              />
              {name === 'password' ? (
                <MotionPressable
                  accessibilityRole="button"
                  accessibilityLabel={t(passwordVisible ? 'runtime.signIn.hidePassword' : 'runtime.signIn.showPassword')}
                  accessibilityState={{ disabled: busy, expanded: passwordVisible }}
                  disabled={busy}
                  onPress={() => setPasswordVisible((current) => !current)}
                  style={[styles.passwordAction, { minHeight: tokens.size.minimumTouchTarget }]}
                  testID="sign-in-password-visibility"
                >
                  <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.action }]}>
                    {t(passwordVisible ? 'runtime.signIn.hidePassword' : 'runtime.signIn.showPassword')}
                  </Text>
                </MotionPressable>
              ) : null}
              {invalid ? (
                <Text
                  maxFontSizeMultiplier={tokens.type.maximumScale}
                  style={[styles.fieldError, { color: palette.critical }]}
                  testID={`sign-in-${name}-error`}
                >
                  {`× ${t(`runtime.signIn.validation.${name}`)}`}
                </Text>
              ) : null}
            </View>
            );
          }}
        />
      ))}
      {validationField ? (
        <View
          accessible
          accessibilityLabel={`${t('validation.title')}. ${t('validation.firstErrorMessage', { field: t(`runtime.signIn.${validationField}`) })}`}
          accessibilityLiveRegion="assertive"
          accessibilityRole="alert"
          style={[styles.validationSummary, { borderColor: palette.critical }]}
          testID="sign-in-validation-summary"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.critical }]}>
            {t('validation.title')}
          </Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.text }]}>
            {t('validation.firstErrorMessage', { field: t(`runtime.signIn.${validationField}`) })}
          </Text>
        </View>
      ) : null}
      {(snapshot.errorCode || submitFailed) && !validationField ? (
        <Text accessibilityLiveRegion="assertive" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="sign-in-error">
          {t(snapshot.errorCode === 'MOBILE_TRANSPORT_UNAVAILABLE' && !submitFailed
            ? 'runtime.signIn.connectionFailed'
            : safeErrorTranslationKey('signInFailed'))}
        </Text>
      ) : null}
      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ busy, disabled: busy }}
        disabled={busy}
        onBlur={() => setSubmitFocused(false)}
        onFocus={() => setSubmitFocused(true)}
        onPress={() => void submit()}
        style={({ pressed }) => [styles.action, {
          backgroundColor: pressed ? palette.focus : palette.action,
          borderColor: submitFocused ? palette.focus : palette.action,
          borderWidth: submitFocused ? tokens.accessibility.focusIndicatorWidth : 1,
          minHeight: Math.max(56, tokens.size.minimumTouchTarget),
          opacity: busy ? 0.55 : 1,
        }]}
        testID="sign-in-submit"
      >
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={{ color: palette.onAction, fontSize: 16, fontWeight: '800' }}>
          {t(busy ? 'runtime.signIn.working' : 'runtime.signIn.action')}
        </Text>
      </MotionPressable>
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: 'center', paddingVertical: 16, borderRadius: 24, justifyContent: 'center', paddingHorizontal: 16 },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 24, borderWidth: 1, gap: 20, padding: 20 },
  passwordAction: { alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 4 },
  field: { gap: 8 },
  fieldError: { fontSize: 14, fontWeight: '700', lineHeight: 21, textAlign: 'auto', writingDirection: 'auto' },
  input: { borderRadius: 12, fontSize: 17, paddingVertical: 14, paddingHorizontal: 14, textAlign: 'auto', writingDirection: 'auto' },
  label: { fontSize: 16, fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  title: { fontSize: 24, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  validationSummary: { borderRadius: 10, borderWidth: 2, gap: 4, padding: 12 },
});
