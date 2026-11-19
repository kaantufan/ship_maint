import * as Crypto from 'expo-crypto';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { StyleSheet, TextInput, View } from 'react-native';
import { AppText as Text } from './AppText';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';
import { canCreateRequest } from '@/runtime/fieldOperations';
import { Button } from './Button';
import { FoundationPanel } from './FoundationPanel';
import { MotionPressable } from './motion';
import { SuccessNotice } from './SuccessNotice';

const RequestFormSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(5_000),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
});
type RequestForm = z.infer<typeof RequestFormSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// assetId/assetName arrive from the asset screen's "create a request for this asset"; the id is re-validated by the server.
export function RequestComposer({ assetId: requestedAssetId = null, assetName = null }: { assetId?: string | null; assetName?: string | null } = {}) {
  const assetId = requestedAssetId !== null && UUID.test(requestedAssetId) ? requestedAssetId : null;
  const { t } = useTranslation();
  const { palette, tokens, elevation } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const queryClient = useQueryClient();
  const requestIdentity = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const form = useForm<RequestForm>({
    resolver: zodResolver(RequestFormSchema),
    defaultValues: { title: '', description: '', priority: 'MEDIUM' },
  });
  const mutation = useMutation({
    mutationFn: (value: RequestForm) => {
      const fingerprint = JSON.stringify([value.title.trim(), value.description.trim(), value.priority, assetId]);
      if (requestIdentity.current?.fingerprint !== fingerprint) {
        requestIdentity.current = { fingerprint, requestId: Crypto.randomUUID() };
      }
      return runtime.field.createRequest({
        requestId: requestIdentity.current.requestId,
        title: value.title,
        description: value.description,
        priority: value.priority,
        assetId,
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
    <View style={[styles.card, elevation.card, { borderRadius: tokens.radius.card }]} testID="request-composer">
      {assetId && assetName ? <Text style={[styles.body, { color: palette.mutedText }]} testID="request-asset">{t('field.requests.forAsset', { asset: assetName })}</Text> : null}
      {!snapshot.online ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.warning }]}>{t('field.requests.onlineRequired')}</Text> : null}
      <Controller control={form.control} name="title" render={({ field, fieldState }) => (
        <View style={styles.field}>
          <Text style={[styles.label, { color: palette.text }]}>{t('field.requests.titleLabel')}</Text>
          <TextInput
            accessibilityLabel={t('field.requests.titleLabel')}
            maxLength={160}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            placeholder={t('field.requests.titlePlaceholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, { borderColor: fieldState.error ? palette.critical : palette.fieldBorder, borderRadius: tokens.radius.control, color: palette.text, minHeight: tokens.size.field }]}
            testID="request-title"
            value={field.value}
          />
          {fieldState.error ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="request-title-error">{t('field.requests.titleRequired')}</Text> : null}
        </View>
      )} />
      <Controller control={form.control} name="description" render={({ field, fieldState }) => (
        <View style={styles.field}>
          <Text style={[styles.label, { color: palette.text }]}>{t('field.requests.descriptionLabel')}</Text>
          <TextInput
            accessibilityLabel={t('field.requests.descriptionLabel')}
            maxLength={5_000}
            multiline
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            placeholder={t('field.requests.descriptionPlaceholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, styles.multiline, { borderColor: fieldState.error ? palette.critical : palette.fieldBorder, borderRadius: tokens.radius.control, color: palette.text }]}
            testID="request-description"
            value={field.value}
          />
          {fieldState.error ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]} testID="request-description-error">{t('field.requests.descriptionRequired')}</Text> : null}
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
                backgroundColor: field.value === priority ? palette.action : palette.fill,
                borderRadius: tokens.radius.pill,
                minHeight: tokens.size.minimumTouchTarget,
              }]}
            >
              <Text style={{ color: field.value === priority ? palette.onAction : palette.text, fontWeight: '600' }}>{t(`field.priority.${priority}`)}</Text>
            </MotionPressable>
          )} />
        ))}
      </View>
      <Button
        busy={mutation.isPending}
        disabled={disabled}
        label={t(mutation.isPending ? 'field.requests.creating' : 'field.requests.create')}
        onPress={form.handleSubmit((value) => mutation.mutate(value))}
        testID="request-submit"
        variant="primary"
      />
      {mutation.isError ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.critical }]}>{t('field.requests.createFailed')}</Text> : null}
      {mutation.isSuccess ? <SuccessNotice message={t('field.requests.created')} testID="request-created" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  card: { gap: 12, padding: 16 },
  field: { gap: 6 },
  input: { borderWidth: 1, fontSize: 16, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  label: { fontSize: 15, fontWeight: '600', textAlign: 'auto', writingDirection: 'auto' },
  multiline: { minHeight: 96, paddingTop: 12, textAlignVertical: 'top' },
  priorities: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  priority: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
});
