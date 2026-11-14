import { useRef, useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Linking from 'expo-linking';
import { Controller, useForm } from 'react-hook-form';
import { Image, StyleSheet, TextInput, View, type Text as NativeText } from 'react-native';
import { AppText as Text } from './AppText';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { focusAccessibilityTarget } from '@/accessibility/focus';
import { readLastWorkspace, rememberWorkspace } from '@/auth/lastWorkspace';
import { useAppTheme } from '@/design/theme';
import { safeExternalUrl, webAppUrl } from '@/presentation/externalUrl';
import { safeErrorTranslationKey } from '@/presentation/errorPresentation';
import { useMobileRuntime } from '@/runtime/context';
import { Button } from './Button';
import { EnterTransition, MotionPressable } from './motion';

const SignInSchema = z.object({
  workspace: z.string().trim().min(2).max(255),
  identifier: z.string().trim().min(2).max(320),
  password: z.string().min(1).max(1_024),
}).strict();

type SignInValues = z.infer<typeof SignInSchema>;
type SignInField = keyof SignInValues;
const SIGN_IN_FIELDS: readonly SignInField[] = ['workspace', 'identifier', 'password'];
const FIELD_ICONS: Readonly<Record<SignInField, 'business-outline' | 'person-outline' | 'lock-closed-outline'>> = {
  workspace: 'business-outline',
  identifier: 'person-outline',
  password: 'lock-closed-outline',
};
// A phase from which the runtime has not accepted the credentials (yet).
const UNAUTHENTICATED_PHASES: readonly string[] = ['STARTING', 'SIGNED_OUT', 'AUTHENTICATING', 'REAUTHENTICATION_REQUIRED'];

// Translation key under runtime.signIn.validation, or null when the value is acceptable.
type ValidationKey = 'workspace' | 'workspaceFormat' | 'identifier' | 'identifierFormat' | 'password';
function validateField(field: SignInField, raw: string): ValidationKey | null {
  const value = field === 'password' ? raw : raw.trim();
  if (field === 'password') return value.length < 1 ? 'password' : null;
  if (value.length < 2) return field;
  if (field === 'workspace') return /\s/u.test(value) ? 'workspaceFormat' : null;
  // Only an obviously broken email is rejected; anything without "@" is a username.
  return value.includes('@') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value) ? 'identifierFormat' : null;
}

export function focusSignInInput(target: TextInput | null | undefined): void {
  if (!target) return;
  target.focus();
  focusAccessibilityTarget(target as unknown as NativeText);
}

export function MobileSignIn({
  focusInput = focusSignInInput,
}: Readonly<{ focusInput?(target: TextInput | null | undefined): void }> = {}) {
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const inputRefs = useRef<Partial<Record<SignInField, TextInput | null>>>({});
  const submissionGuard = useRef(false);
  const [validationField, setValidationField] = useState<SignInField | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SignInField, ValidationKey>>>({});
  const [focusedField, setFocusedField] = useState<SignInField | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const { control, getValues } = useForm<SignInValues>({
    defaultValues: { workspace: readLastWorkspace(), identifier: '', password: '' },
  });
  const forgotUrl = webAppUrl(process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN, '/forgot-password');
  const privacyUrl = safeExternalUrl(process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL);
  const busy = submitting || snapshot.phase === 'STARTING' || snapshot.phase === 'AUTHENTICATING';
  const setFieldError = (field: SignInField, key: ValidationKey | null) => setFieldErrors((current) => {
    if ((current[field] ?? null) === key) return current;
    const { [field]: _removed, ...rest } = current;
    return key ? { ...rest, [field]: key } : rest;
  });
  const openLink = (url: string) => {
    setLinkFailed(false);
    void Promise.resolve().then(() => Linking.openURL(url)).catch(() => setLinkFailed(true));
  };
  const submit = async () => {
    if (submissionGuard.current || busy) return;
    const values = getValues();
    const invalid = Object.fromEntries(SIGN_IN_FIELDS.flatMap((field) => {
      const key = validateField(field, values[field]);
      return key ? [[field, key]] : [];
    })) as Partial<Record<SignInField, ValidationKey>>;
    const parsed = SignInSchema.safeParse(values);
    const firstInvalid = SIGN_IN_FIELDS.find((field) => invalid[field]);
    if (firstInvalid || !parsed.success) {
      if (!firstInvalid) return;
      setFieldErrors(invalid);
      setValidationField(firstInvalid);
      focusInput(inputRefs.current[firstInvalid]);
      return;
    }
    submissionGuard.current = true;
    setFieldErrors({});
    setValidationField(null);
    setSubmitting(true);
    setSubmitFailed(false);
    try {
      await runtime.signIn(parsed.data);
      // Remember the workspace only once the runtime accepted the credentials (a failure keeps its error code or phase).
      try {
        const next = runtime.getSnapshot();
        if (!next.errorCode && !UNAUTHENTICATED_PHASES.includes(next.phase)) rememberWorkspace(parsed.data.workspace);
      } catch { /* Not remembering is harmless. */ }
    } catch {
      setSubmitFailed(true);
    } finally {
      submissionGuard.current = false;
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.screen}>
      <EnterTransition kind="container" style={styles.header}>
        <Image accessible={false} source={require('../../assets/brand-mark.png')} style={styles.mark} testID="sign-in-brand-mark" />
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.appName, { color: palette.text }]}>
          {t('app.name')}
        </Text>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.tagline, { color: palette.mutedText }]} testID="sign-in-tagline">
          {t('runtime.signIn.tagline')}
        </Text>
      </EnterTransition>
      <EnterTransition delay={80} kind="container">
        <View style={[styles.card, elevation.card]} testID="production-sign-in">
          <Text accessibilityRole="header" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.title, { color: palette.text }]}>{t('runtime.signIn.title')}</Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.mutedText }]}>{t('runtime.signIn.description')}</Text>
          {SIGN_IN_FIELDS.map((name) => (
            <Controller
              control={control}
              key={name}
              name={name}
              render={({ field: { onBlur, onChange, value } }) => {
                const errorKey = fieldErrors[name];
                const invalid = errorKey !== undefined;
                return (
                  <View style={styles.field}>
                    <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.text }]}>{t(`runtime.signIn.${name}`)}</Text>
                    {/* Constant border width: focus and error only recolour the edge, so nothing shifts. */}
                    <View style={[styles.inputRow, {
                      backgroundColor: palette.background,
                      borderColor: invalid ? palette.critical : focusedField === name ? palette.action : palette.border,
                      borderRadius: tokens.radius.card,
                      minHeight: tokens.size.minimumOperationalRow,
                    }]}>
                      <Ionicons accessible={false} color={focusedField === name ? palette.action : palette.mutedText} name={FIELD_ICONS[name]} size={22} style={styles.leadingIcon} />
                      <TextInput
                        accessibilityLabel={t(`runtime.signIn.${name}`)}
                        accessibilityHint={errorKey ? t(`runtime.signIn.validation.${errorKey}`) : undefined}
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
                        onBlur={() => {
                          setFocusedField((current) => current === name ? null : current);
                          setFieldError(name, validateField(name, getValues(name)));
                          onBlur();
                        }}
                        onChangeText={(nextValue) => {
                          onChange(nextValue);
                          // Once a message is showing it follows the value, so it clears the moment the fix is typed.
                          if (fieldErrors[name]) setFieldError(name, validateField(name, nextValue));
                          if (validationField === name && !validateField(name, nextValue)) setValidationField(null);
                        }}
                        onFocus={() => setFocusedField(name)}
                        ref={(target) => { inputRefs.current[name] = target; }}
                        secureTextEntry={name === 'password' && !passwordVisible}
                        // A remembered workspace is replaced, not appended to, by whatever is typed or pasted next.
                        selectTextOnFocus={name === 'workspace'}
                        style={[styles.input, { color: palette.text }]}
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
                          style={styles.eye}
                          testID="sign-in-password-visibility"
                        >
                          <Ionicons accessible={false} color={palette.mutedText} name={passwordVisible ? 'eye-off-outline' : 'eye-outline'} size={24} />
                        </MotionPressable>
                      ) : null}
                    </View>
                    {errorKey ? (
                      <Text
                        maxFontSizeMultiplier={tokens.type.maximumScale}
                        style={[styles.fieldError, { color: palette.critical }]}
                        testID={`sign-in-${name}-error`}
                      >
                        {`× ${t(`runtime.signIn.validation.${errorKey}`)}`}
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
          <Button
            busy={busy}
            label={t(busy ? 'runtime.signIn.working' : 'runtime.signIn.action')}
            onPress={() => void submit()}
            operational
            showSpinner
            testID="sign-in-submit"
            variant="primary"
          />
          {forgotUrl ? (
            <MotionPressable
              accessibilityRole="link"
              onPress={() => openLink(forgotUrl)}
              style={styles.link}
              testID="sign-in-forgot-password"
            >
              <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.linkLabel, { color: palette.action }]}>
                {t('runtime.signIn.forgotPassword')}
              </Text>
            </MotionPressable>
          ) : null}
          {linkFailed ? (
            <Text accessibilityLiveRegion="polite" accessibilityRole="alert" maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.body, { color: palette.critical }]} testID="sign-in-link-error">
              {t('field.more.actionFailed')}
            </Text>
          ) : null}
        </View>
      </EnterTransition>
      <View style={styles.footer}>
        <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.helper, { color: palette.mutedText }]} testID="sign-in-organisation-note">
          {t('runtime.signIn.organisationAccount')}
        </Text>
        {privacyUrl ? (
          <MotionPressable
            accessibilityRole="link"
            onPress={() => openLink(privacyUrl)}
            style={styles.link}
            testID="sign-in-privacy"
          >
            <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.linkLabel, { color: palette.action }]}>
              {t('runtime.signIn.privacy')}
            </Text>
          </MotionPressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  appName: { fontSize: 24, fontWeight: '800', textAlign: 'center', writingDirection: 'auto' },
  body: { fontSize: 16, lineHeight: 24, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 24, borderWidth: 1, gap: 20, padding: 20 },
  eye: { alignItems: 'center', justifyContent: 'center', minHeight: 48, minWidth: 48 },
  field: { gap: 8 },
  fieldError: { fontSize: 14, fontWeight: '700', lineHeight: 21, textAlign: 'auto', writingDirection: 'auto' },
  footer: { alignItems: 'center', columnGap: 8, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  header: { alignItems: 'center', gap: 8, paddingVertical: 8 },
  helper: { fontSize: 14, lineHeight: 20, textAlign: 'center', writingDirection: 'auto' },
  input: { flex: 1, fontSize: 17, minHeight: 52, paddingHorizontal: 4, paddingVertical: 12, textAlign: 'auto', writingDirection: 'auto' },
  inputRow: { alignItems: 'center', borderWidth: 2, flexDirection: 'row', paddingStart: 14 },
  label: { fontSize: 16, fontWeight: '700', textAlign: 'auto', writingDirection: 'auto' },
  leadingIcon: { marginEnd: 8 },
  link: { alignItems: 'center', alignSelf: 'center', justifyContent: 'center', minHeight: 48, paddingHorizontal: 8 },
  linkLabel: { fontSize: 15, fontWeight: '700', textAlign: 'center', writingDirection: 'auto' },
  mark: { borderRadius: 16, height: 64, width: 64 },
  screen: { gap: 20 },
  tagline: { fontSize: 15, lineHeight: 22, textAlign: 'center', writingDirection: 'auto' },
  title: { fontSize: 24, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  validationSummary: { borderRadius: 10, borderWidth: 2, gap: 4, padding: 12 },
});
