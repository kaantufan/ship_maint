import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { workStatusTranslationKey } from '@/i18n/fieldLabels';
import { canMutateWork, canReviewWork } from '@/runtime/fieldOperations';
import { useMobileRuntime } from '@/runtime/context';
import { useInbox, useOperationalProjection, useRequestDetail, useRequests, useWorkDetail } from '@/field/queries';
import { FieldRecordCard } from './FieldRecordCard';
import { FieldStatePanel } from './FieldStatePanel';
import { RequestComposer } from './RequestComposer';

function QueryState({ online, pending, error, empty, retry }: {
  online: boolean; pending: boolean; error: boolean; empty: boolean; retry(): void;
}) {
  if (!online) return <FieldStatePanel state="offlineNoCache" testID="field-offline-no-cache" />;
  if (pending) return <FieldStatePanel state="loading" testID="field-loading" />;
  if (error) return <FieldStatePanel onRetry={retry} state="stale" testID="field-error" />;
  if (empty) return <FieldStatePanel state="empty" testID="field-empty" />;
  return null;
}

function WorkDetail({ workOrderId }: { workOrderId: string }) {
  const { t } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const { runtime } = useMobileRuntime();
  const queryClient = useQueryClient();
  const detail = useWorkDetail(workOrderId);
  const context = runtime.field.context();
  const [reviewComment, setReviewComment] = useState('');
  const command = useMutation({
    mutationFn: (value: Parameters<typeof runtime.field.commandWorkOrder>[1]) => runtime.field.commandWorkOrder(workOrderId, value),
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: ['mobile-field'] }),
  });
  if (!detail.enabled || detail.query.isPending || detail.query.isError || !detail.query.data) {
    return <QueryState online={detail.snapshot.online} pending={detail.query.isPending} error={detail.query.isError} empty={false} retry={() => void detail.query.refetch()} />;
  }
  const work = detail.query.data.workOrder;
  const reviewAllowed = canReviewWork(context) && work.approval?.status === 'PENDING';
  const mutateAllowed = canMutateWork(context);
  return (
    <FieldRecordCard detail={work.description} status={t(workStatusTranslationKey(work.status))} testID="work-detail-card" title={work.title}>
      <Text style={[styles.meta, { color: palette.mutedText }]}>{t('field.work.priorityValue', { priority: t(`field.priority.${work.priority}`) })}</Text>
      {work.asset ? <Text style={[styles.meta, { color: palette.mutedText }]}>{t('field.work.assetValue', { asset: work.asset.name })}</Text> : null}
      {detail.query.data.timer ? <Text style={[styles.meta, { color: palette.warning }]}>{t('field.work.timerRunning', { time: detail.query.data.timer.startedAt ?? t('context.neverSynced') })}</Text> : null}
      {detail.query.data.inventoryItems.length > 0 ? <Text style={[styles.meta, { color: palette.mutedText }]}>{t('field.work.inventoryAvailable', { count: detail.query.data.inventoryItems.length })}</Text> : null}
      {mutateAllowed && work.waitReasonCode ? (
        <Action label={t('field.work.resume')} busy={command.isPending} onPress={() => command.mutate({ command: 'RESUME', expectedVersion: work.version })} testID="work-resume" />
      ) : null}
      {mutateAllowed && !work.waitReasonCode ? (
        <Action label={t('field.work.defer')} busy={command.isPending} onPress={() => command.mutate({ command: 'DEFER', expectedVersion: work.version, reasonCode: 'WAITING_OTHER' })} testID="work-defer" />
      ) : null}
      {reviewAllowed ? (
        <>
          <TextInput
            accessibilityLabel={t('field.work.reviewComment')}
            maxLength={1_000}
            onChangeText={setReviewComment}
            placeholder={t('field.work.reviewCommentPlaceholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, { borderColor: palette.border, color: palette.text, minHeight: tokens.size.minimumTouchTarget }]}
            value={reviewComment}
          />
          <View style={styles.actions}>
            <Action label={t('field.work.approve')} busy={command.isPending} onPress={() => command.mutate({ command: 'APPROVE', expectedVersion: work.version, ...(reviewComment.trim() ? { reviewComment: reviewComment.trim() } : {}) })} testID="work-approve" />
            <Action disabled={!reviewComment.trim()} label={t('field.work.requestCorrection')} busy={command.isPending} onPress={() => command.mutate({ command: 'REQUEST_CORRECTION', expectedVersion: work.version, reviewComment: reviewComment.trim() })} testID="work-correction" />
          </View>
        </>
      ) : null}
      {command.isError ? <Text accessibilityRole="alert" style={[styles.meta, { color: palette.critical }]}>{t('field.work.commandFailed')}</Text> : null}
    </FieldRecordCard>
  );
}

function Action({ label, onPress, busy, disabled = false, testID }: {
  label: string; onPress(): void; busy: boolean; disabled?: boolean; testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled }} disabled={busy || disabled} onPress={onPress} style={[styles.button, { backgroundColor: palette.action, minHeight: tokens.size.minimumTouchTarget, opacity: busy || disabled ? 0.55 : 1 }]} testID={testID}><Text style={{ color: palette.onAction, fontWeight: '800' }}>{label}</Text></Pressable>;
}

export function WorkBoard() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ recordId?: string; kind?: string }>();
  const { runtime, snapshot } = useMobileRuntime();
  const role = snapshot.principal?.role;
  const requester = role === 'REQUESTER';
  const requests = useRequests();
  const inbox = useInbox();
  const operational = useOperationalProjection();
  const requestDetail = useRequestDetail(params.kind === 'REQUEST' ? params.recordId ?? null : null);
  const context = runtime.field.context();

  if (!snapshot.activeFacility) return <FieldStatePanel state="permissionDenied" testID="work-no-facility" />;
  if (params.recordId) {
    return (
      <View style={styles.stack}>
        <Action label={t('actions.back')} busy={false} onPress={() => router.replace('/(tabs)/work')} testID="work-back" />
        {params.kind === 'REQUEST'
          ? requestDetail.query.data
            ? <FieldRecordCard detail={requestDetail.query.data.description} status={t(workStatusTranslationKey(requestDetail.query.data.status))} testID="request-detail-card" title={requestDetail.query.data.title} />
            : <QueryState online={snapshot.online} pending={requestDetail.query.isPending} error={requestDetail.query.isError} empty={false} retry={() => void requestDetail.query.refetch()} />
          : <WorkDetail workOrderId={params.recordId} />}
      </View>
    );
  }
  if (requester) {
    const records = requests.query.data?.requests ?? [];
    return (
      <View style={styles.stack}>
        <RequestComposer />
        <QueryState online={snapshot.online} pending={requests.query.isPending} error={requests.query.isError} empty={records.length === 0} retry={() => void requests.query.refetch()} />
        {records.map((request) => <FieldRecordCard actionLabel={t('actions.open')} detail={request.description} key={request.id} onPress={() => router.push({ pathname: '/(tabs)/work', params: { recordId: request.id, kind: 'REQUEST' } })} status={t(workStatusTranslationKey(request.status))} testID={`request-${request.id}`} title={request.title} />)}
      </View>
    );
  }
  if (!context.facility?.manifest.capabilities['work-orders.read']) return <FieldStatePanel state="permissionDenied" testID="work-denied" />;
  const records = (inbox.query.data?.items ?? []).filter((item) => item.kind === 'WORK_ORDER');
  return (
    <View style={styles.stack}>
      {['ADMIN', 'SUPER_ADMIN'].includes(role ?? '') && operational.query.data ? (
        <FieldRecordCard detail={t('field.work.operationalSummary', {
          approvals: operational.query.data.pendingApprovals,
          sync: operational.query.data.syncAttention,
          stock: operational.query.data.outOfStockItems,
        })} testID="operational-projection" title={t('field.work.operationsTitle')} />
      ) : null}
      <QueryState online={snapshot.online} pending={inbox.query.isPending} error={inbox.query.isError} empty={records.length === 0} retry={() => void inbox.query.refetch()} />
      {records.map((item) => item.kind === 'WORK_ORDER' ? <FieldRecordCard actionLabel={t('actions.open')} key={item.recordId} onPress={() => router.push({ pathname: '/(tabs)/work', params: { recordId: item.recordId, kind: 'WORK_ORDER' } })} status={t(workStatusTranslationKey(item.state))} testID={`work-${item.recordId}`} title={item.title} /> : null)}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { alignItems: 'center', borderRadius: 10, justifyContent: 'center', paddingHorizontal: 16 },
  input: { borderRadius: 10, borderWidth: 1, fontSize: 16, paddingHorizontal: 12, textAlign: 'auto', writingDirection: 'auto' },
  meta: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  stack: { gap: 12 },
});
