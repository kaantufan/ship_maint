import * as Crypto from 'expo-crypto';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import { canCreateRequest } from '@/runtime/fieldOperations';
import { FoundationPanel } from './FoundationPanel';
import { MotionPressable } from './motion';

const RequestFormSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(5_000),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
});
type RequestForm = z.infer<typeof RequestFormSchema>;

export function RequestComposer() {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const queryClient = useQueryClient();
  const requestIdentity = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const form = useForm<RequestForm>({
    resolver: zodResolver(RequestFormSchema),
    defaultValues: { title: '', description: '', priority: 'MEDIUM' },
  });
  const mutation = useMutation({
    mutationFn: (value: RequestForm) => {
      const fingerprint = JSON.stringify([value.title.trim(), value.description.trim(), value.priority]);
      if (requestIdentity.current?.fingerprint !== fingerprint) {
        requestIdentity.current = { fingerprint, requestId: Crypto.randomUUID() };
      }
      return runtime.field.createRequest({
        requestId: requestIdentity.current.requestId,
        title: value.title,
        description: value.description,
        priority: value.priority,
        assetId: null,
      });
    },
    onSuccess: async () => {
      requestIdentity.current = null;
      form.reset();
      await queryClient.invalidateQueries({ queryKey: ['mobile-field', 'requests'] });
    },
  });
  const canWrite = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const disabled = !snapshot.online || mutation.isPending;

  if (!canCreateRequest(runtime.field.context())) return null;

  if (!canWrite) {
    return (
      <FoundationPanel
        descriptionKey="accountAccess.readOnly.requestMutationPaused"
        titleKey="accountAccess.readOnly.actionsPausedTitle"
        testID="request-read-only"
      />
    );
  }

  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="request-composer">
      <Text accessibilityRole="header" style={[styles.title, { color: palette.text }]}>{t('field.requests.createTitle')}</Text>
      {!snapshot.online ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.warning }]}>{t('field.requests.onlineRequired')}</Text> : null}
      <Controller control={form.control} name="title" render={({ field, fieldState }) => (
        <View style={styles.field}>
          <Text style={[styles.label, { color: palette.text }]}>{t('field.requests.titleLabel')}</Text>
          <TextInput
            accessibilityLabel={t('field.requests.titleLabel')}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            placeholder={t('field.requests.titlePlaceholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, { borderColor: fieldState.error ? palette.critical : palette.border, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
            testID="request-title"
            value={field.value}
          />
        </View>
      )} />
      <Controller control={form.control} name="description" render={({ field, fieldState }) => (
        <View style={styles.field}>
          <Text style={[styles.label, { color: palette.text }]}>{t('field.requests.descriptionLabel')}</Text>
          <TextInput
            accessibilityLabel={t('field.requests.descriptionLabel')}
            multiline
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            placeholder={t('field.requests.descriptionPlaceholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, styles.multiline, { borderColor: fieldState.error ? palette.critical : palette.border, color: palette.text }]}
            testID="request-description"
            value={field.value}
          />
        </View>
      )} />
      <Text style={[styles.label, { color: palette.text }]}>{t('field.requests.priorityLabel')}</Text>
      <View accessibilityRole="radiogroup" style={styles.priorities}>
        {(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const).map((priority) => (
          <Controller key={priority} control={form.control} name="priority" render={({ field }) => (
            <MotionPressable
              accessibilityRole="radio"
              accessibilityState={{ checked: field.value === priority }}
              onPress={() => field.onChange(priority)}
              style={[styles.priority, {
                backgroundColor: field.value === priority ? palette.action : palette.surface,
                borderColor: field.value === priority ? palette.action : palette.border,
                minHeight: tokens.size.minimumTouchTarget,
              }]}
            >
              <Text style={{ color: field.value === priority ? palette.onAction : palette.text, fontWeight: '800' }}>{t(`field.priority.${priority}`)}</Text>
            </MotionPressable>
          )} />
        ))}
      </View>
      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ busy: mutation.isPending, disabled }}
        disabled={disabled}
        onPress={form.handleSubmit((value) => mutation.mutate(value))}
        style={[styles.submit, { backgroundColor: palette.action, minHeight: tokens.size.minimumTouchTarget, opacity: disabled ? 0.55 : 1 }]}
        testID="request-submit"
      >
        <Text style={[styles.submitText, { color: palette.onAction }]}>{t(mutation.isPending ? 'field.requests.creating' : 'field.requests.create')}</Text>
      </MotionPressable>
      {mutation.isError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>{t('states.needsAction.label')}</Text> : null}
      {mutation.isSuccess ? <Text accessibilityLiveRegion="polite" style={[styles.body, { color: palette.success }]}>{t('field.requests.created')}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  card: { borderRadius: 24, borderWidth: 1, gap: 12, padding: 16 },
  field: { gap: 6 },
  input: { borderRadius: 10, borderWidth: 1, fontSize: 16, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  label: { fontSize: 15, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  multiline: { minHeight: 96, paddingTop: 12, textAlignVertical: 'top' },
  priorities: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  priority: { alignItems: 'center', borderRadius: 24, borderWidth: 1, justifyContent: 'center', paddingHorizontal: 12 },
  submit: { alignItems: 'center', borderRadius: 24, justifyContent: 'center', paddingHorizontal: 16 },
  submitText: { fontSize: 16, fontWeight: '800' },
  title: { fontSize: 18, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
});
