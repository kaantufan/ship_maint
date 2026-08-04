import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { z } from 'zod';

import { useAppTheme } from '@/design/theme';
import { directionForLocale } from '@/i18n';

const workspaceSchema = z.object({
  domain: z.string().trim().min(1).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i),
});

type WorkspaceForm = z.infer<typeof workspaceSchema>;

export function WorkspacePreviewForm() {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const direction = directionForLocale(i18n.language);
  const { control, formState, handleSubmit } = useForm<WorkspaceForm>({
    defaultValues: { domain: '' },
    resolver: zodResolver(workspaceSchema),
    mode: 'onBlur',
  });

  const validateLocally = () => undefined;

  return (
    <View style={[styles.container, { backgroundColor: palette.surface, borderColor: palette.border, borderRadius: tokens.radius.lg }]}>
      <Text accessibilityRole="header" style={[styles.heading, { color: palette.text, textAlign: direction.textAlign }]}>
        {t('workspace.heading')}
      </Text>
      <Controller
        control={control}
        name="domain"
        render={({ field: { onBlur, onChange, value } }) => (
          <View style={styles.field}>
            <Text style={[styles.label, { color: palette.text, textAlign: direction.textAlign }]}>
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
                  textAlign: direction.textAlign,
                  writingDirection: direction.writingDirection,
                },
              ]}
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
      >
        <Text style={[styles.submitLabel, { color: palette.onAction }]}> {t('workspace.submit')} </Text>
      </Pressable>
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
