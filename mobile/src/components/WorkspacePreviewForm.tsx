import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { z } from 'zod';

import { useAppTheme } from '@/design/theme';

const workspaceSchema = z.object({
  domain: z.string().trim().min(1).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i),
});

type WorkspaceForm = z.infer<typeof workspaceSchema>;

export function WorkspacePreviewForm() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const [validatedDomain, setValidatedDomain] = useState<string | null>(null);
  const { control, formState, handleSubmit } = useForm<WorkspaceForm>({
    defaultValues: { domain: '' },
    resolver: zodResolver(workspaceSchema),
    mode: 'onBlur',
  });

  const validateLocally = ({ domain }: WorkspaceForm) => {
    setValidatedDomain(domain.trim().toLowerCase());
  };

  return (
    <View style={[styles.container, { backgroundColor: palette.surface, borderColor: palette.border, borderRadius: tokens.radius.lg }]}>
      <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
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
              autoCapitalize="none"
              autoCorrect={false}
              onBlur={onBlur}
              onChangeText={onChange}
              placeholder={t('workspace.domainPlaceholder')}
              placeholderTextColor={palette.mutedText}
              style={[
                styles.input,
                {
                  borderColor: formState.errors.domain ? palette.critical : palette.border,
                  color: palette.text,
                  minHeight: tokens.size.minimumTouchTarget,
                  textAlign: 'auto',
                  writingDirection: 'auto',
                },
              ]}
              testID="workspace-domain-input"
              value={value}
            />
            {formState.errors.domain ? (
              <Text accessibilityRole="alert" style={[styles.error, { color: palette.critical }]}>
                {value.trim() ? t('workspace.invalid') : t('workspace.required')}
              </Text>
            ) : null}
          </View>
        )}
      />
      <Pressable
        accessibilityLabel={t('workspace.submit')}
        accessibilityRole="button"
        onPress={handleSubmit(validateLocally)}
        style={({ pressed }) => [
          styles.submit,
          {
            backgroundColor: pressed ? palette.border : palette.action,
            minHeight: tokens.size.minimumTouchTarget,
          },
        ]}
        testID="workspace-preview-submit"
      >
        <Text style={[styles.submitLabel, { color: palette.onAction }]}> {t('workspace.submit')} </Text>
      </Pressable>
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
    borderWidth: 1,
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
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'auto',
    writingDirection: 'auto',
  },
  input: {
    borderRadius: 8,
    borderWidth: 1,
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
  submit: {
    alignItems: 'center',
    borderRadius: 8,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  submitLabel: {
    fontSize: 16,
    fontWeight: '800',
  },
});
