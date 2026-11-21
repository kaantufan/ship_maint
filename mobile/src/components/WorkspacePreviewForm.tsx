import { Controller, useForm } from 'react-hook-form';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, TextInput, View, type Text as NativeText } from 'react-native';
import { AppText as Text } from './AppText';
import { z } from 'zod';

import { focusAccessibilityTarget } from '@/accessibility/focus';
import { useAppTheme } from '@/design/theme';
import { Button } from './Button';

const workspaceSchema = z.object({
  domain: z.string().trim().min(1).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i),
});

type WorkspaceForm = z.infer<typeof workspaceSchema>;

export function focusWorkspaceInput(target: TextInput | null | undefined): void {
  if (!target) return;
  target.focus();
  focusAccessibilityTarget(target as unknown as NativeText);
}

export function WorkspacePreviewForm({
  focusInput = focusWorkspaceInput,
}: Readonly<{ focusInput?(target: TextInput | null | undefined): void }> = {}) {
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const [validatedDomain, setValidatedDomain] = useState<string | null>(null);
  const [invalidDomain, setInvalidDomain] = useState(false);
  const [focused, setFocused] = useState(false);
  const domainRef = useRef<TextInput | null>(null);
  const { control, getValues } = useForm<WorkspaceForm>({
    defaultValues: { domain: '' },
  });

  const submit = () => {
    const parsed = workspaceSchema.safeParse(getValues());
    if (parsed.success) {
      setInvalidDomain(false);
      setValidatedDomain(parsed.data.domain.trim().toLowerCase());
      return;
    }
    setValidatedDomain(null);
    setInvalidDomain(true);
    focusInput(domainRef.current);
  };

  return (
    <View style={[styles.container, elevation.card, { borderRadius: tokens.radius.card }]}>
      <Text accessibilityRole="header" style={[styles.heading, tokens.typography.headline, { color: palette.text }]}>
        {t('workspace.heading')}
      </Text>
      <Controller
        control={control}
        name="domain"
        render={({ field: { onBlur, onChange, value } }) => (
          <View style={styles.field}>
            <Text style={[styles.label, { color: palette.text }]}>
              {t('workspace.domain')}
            </Text>
            <TextInput
              accessibilityLabel={t('workspace.domain')}
              accessibilityHint={invalidDomain
                ? value.trim() ? t('workspace.invalid') : t('workspace.required')
                : undefined}
              autoCapitalize="none"
              autoCorrect={false}
              onBlur={() => { setFocused(false); onBlur(); }}
              onChangeText={(nextValue) => { onChange(nextValue); setInvalidDomain(false); }}
              onFocus={() => setFocused(true)}
              placeholder={t('workspace.domainPlaceholder')}
              placeholderTextColor={palette.mutedText}
              style={[
                styles.input,
                {
                  borderColor: invalidDomain ? palette.critical : focused ? palette.focus : palette.fieldBorder,
                  borderWidth: invalidDomain || focused
                    ? tokens.accessibility.focusIndicatorWidth
                    : 1,
                  borderRadius: tokens.radius.control,
                  color: palette.text,
                  minHeight: tokens.size.field,
                  textAlign: 'auto',
                  writingDirection: 'auto',
                },
              ]}
              ref={domainRef}
              testID="workspace-domain-input"
              value={value}
            />
            {invalidDomain ? (
              <Text
                maxFontSizeMultiplier={tokens.type.maximumScale}
                style={[styles.error, { color: palette.critical }]}
                testID="workspace-domain-error"
              >
                {`× ${value.trim() ? t('workspace.invalid') : t('workspace.required')}`}
              </Text>
            ) : null}
          </View>
        )}
      />
      <Button
        accessibilityLabel={t('workspace.submit')}
        label={t('workspace.submit')}
        onPress={() => void submit()}
        testID="workspace-preview-submit"
        variant="primary"
      />
      {invalidDomain ? (
        <View
          accessible
          accessibilityLabel={`${t('validation.title')}. ${t('validation.firstErrorMessage', { field: t('workspace.domain') })}`}
          accessibilityLiveRegion="assertive"
          accessibilityRole="alert"
          style={[styles.validationSummary, { backgroundColor: palette.criticalBg, borderRadius: tokens.radius.control }]}
          testID="workspace-validation-summary"
        >
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.label, { color: palette.critical }]}>
            {t('validation.title')}
          </Text>
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.result, { color: palette.text }]}>
            {t('validation.firstErrorMessage', { field: t('workspace.domain') })}
          </Text>
        </View>
      ) : null}
      {validatedDomain ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.result, { color: palette.success }]}
          testID="workspace-preview-result"
        >
          {t('workspace.validPreview', { domain: validatedDomain })}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 16,
    padding: 16,
  },
  error: {
    fontSize: 14,
    fontWeight: '600',
  },
  field: {
    gap: 8,
  },
  heading: {
    fontWeight: '700',
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  input: {
    fontSize: 16,
    paddingHorizontal: 12,
  },
  label: {
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  result: {
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 20,
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  validationSummary: { gap: 4, padding: 12 },
});
