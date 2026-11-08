import * as Crypto from 'expo-crypto';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { MobileApiError } from '@/api/client';
import { useAppTheme } from '@/design/theme';
import { formatLocalizedDateTime } from '@/presentation/localizedFormatters';
import { workStatusTranslationKey } from '@/i18n/fieldLabels';
import {
  canMutateWork,
  canReviewWork,
  fieldProjectionScope,
} from '@/runtime/fieldOperations';
import { useMobileRuntime } from '@/runtime/context';
import { useInbox, useOperationalProjection, useRequestDetail, useRequests, useWorkDetail } from '@/field/queries';
import { Button } from './Button';
import { FieldRecordCard } from './FieldRecordCard';
import { FieldProjectionState } from './FieldProjectionState';
import { FieldStatePanel } from './FieldStatePanel';

function QueryState({ online, pending, error, empty, retry }: {
  online: boolean; pending: boolean; error: boolean; empty: boolean; retry(): void;
}) {
  if (!online) return <FieldStatePanel state="offlineNoCache" testID="field-offline-no-cache" />;
  if (pending) return <FieldStatePanel state="loading" testID="field-loading" />;
  if (error) return <FieldStatePanel onRetry={retry} state="stale" testID="field-error" />;
  if (empty) return <FieldStatePanel state="empty" testID="field-empty" />;
  return null;
}

export function WorkOrderDetail({ workOrderId }: { workOrderId: string }) {
  const { t, i18n } = useTranslation();
  const { palette } = useAppTheme();
  const { runtime, snapshot } = useMobileRuntime();
  const queryClient = useQueryClient();
  const detail = useWorkDetail(workOrderId);
  const context = runtime.field.context();
  const reviewIdentity = useRef<{ intent: string; idempotencyKey: string } | null>(null);
  const reviewFlight = useRef<{ intent: string; promise: Promise<unknown> } | null>(null);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState(false);
  const [reviewReceipt, setReviewReceipt] = useState<{
    command: 'APPROVE' | 'REQUEST_CORRECTION';
    reviewedAt: string;
    scopeIdentity: string;
  } | null>(null);
  const command = useMutation({
    mutationFn: (value: Parameters<typeof runtime.field.commandWorkOrder>[1]) => runtime.field.commandWorkOrder(workOrderId, value),
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: ['mobile-field'] }),
  });
  if (!detail.enabled || detail.query.isPending || detail.query.isError || !detail.query.data) {
    return <QueryState online={detail.snapshot.online} pending={detail.query.isPending} error={detail.query.isError} empty={false} retry={() => void detail.query.refetch()} />;
  }
  const work = detail.query.data.workOrder;
  const currentScope = fieldProjectionScope(context);
  const reviewScopeIdentity = currentScope ? JSON.stringify([
    currentScope.companyId, currentScope.principalId, currentScope.authzVersion,
    currentScope.facilityId, currentScope.deviceId, currentScope.role,
    context.accountAccessRevision, workOrderId, work.version,
  ]) : null;
  const visibleReviewReceipt = reviewReceipt?.scopeIdentity === reviewScopeIdentity
    ? reviewReceipt
    : null;
  const reviewAllowed = canReviewWork(context) && work.approval?.status === 'PENDING';
  const writeEnabled = snapshot.accountAccess?.mode === 'FULL' && snapshot.writeAuthority === 'FULL';
  const mutateAllowed = writeEnabled && canMutateWork(context);
  const reviewEnabled = reviewAllowed
    && context.phase === 'READY'
    && context.online
    && context.accountAccessMode === 'FULL'
    && context.accountAccessRevision !== null
    && context.writeAuthority === 'FULL'
    && context.killSwitches?.mobileAccessDisabled !== true
    && context.killSwitches?.fieldOperationsDisabled !== true
    && writeEnabled
    && !visibleReviewReceipt;
  const busy = command.isPending || reviewBusy;

  const invalidateCurrentScope = () => {
    const scope = fieldProjectionScope(runtime.field.context());
    if (!scope) return Promise.resolve();
    const currentQueryPartition = [
      scope.companyId,
      scope.principalId,
      scope.facilityId,
      scope.authzVersion,
      scope.authorizationRevision,
      scope.deviceId,
    ] as const;
    return queryClient.invalidateQueries({
      predicate: ({ queryKey }) => queryKey[0] === 'mobile-field'
        && currentQueryPartition.every((dimension, index) => queryKey[index + 2] === dimension),
    });
  };

  const submitReview = (reviewCommand: 'APPROVE' | 'REQUEST_CORRECTION'): Promise<unknown> => {
    const normalizedComment = reviewComment.trim();
    if (!reviewEnabled || busy || (reviewCommand === 'REQUEST_CORRECTION' && normalizedComment.length === 0)) {
      return Promise.resolve(null);
    }
    const scope = fieldProjectionScope(runtime.field.context());
    if (!scope) return Promise.resolve(null);
    const scopeIdentity = JSON.stringify([
      scope.companyId, scope.principalId, scope.authzVersion, scope.facilityId,
      scope.deviceId, scope.role, context.accountAccessRevision, workOrderId, work.version,
    ]);
    const intent = JSON.stringify([
      scope.companyId, scope.principalId, scope.authzVersion, scope.facilityId, scope.deviceId,
      context.accountAccessRevision, context.writeAuthority, workOrderId, work.version,
      reviewCommand, reviewCommand === 'REQUEST_CORRECTION' ? normalizedComment : null,
    ]);
    const active = reviewFlight.current;
    if (active) return active.intent === intent ? active.promise : Promise.resolve(null);
    if (reviewIdentity.current?.intent !== intent) {
      reviewIdentity.current = { intent, idempotencyKey: Crypto.randomUUID() };
    }

    setReviewBusy(true);
    setReviewError(false);
    const input = reviewCommand === 'APPROVE'
      ? {
          command: 'APPROVE' as const,
          expectedVersion: work.version,
          idempotencyKey: reviewIdentity.current.idempotencyKey,
        }
      : {
          command: 'REQUEST_CORRECTION' as const,
          expectedVersion: work.version,
          idempotencyKey: reviewIdentity.current.idempotencyKey,
          reviewComment: normalizedComment,
        };
    const promise = runtime.field.commandWorkOrder(workOrderId, input).then((response) => {
      if (!('review' in response)) throw new Error('MOBILE_WORK_REVIEW_RECEIPT_INVALID');
      setReviewReceipt({
        command: response.review.command,
        reviewedAt: response.review.reviewedAt,
        scopeIdentity,
      });
      void invalidateCurrentScope().catch(() => undefined);
      return response;
    }).catch((error: unknown) => {
      setReviewError(true);
      if (error instanceof MobileApiError && [401, 403, 409].includes(error.status)) {
        void invalidateCurrentScope().catch(() => undefined);
      }
      return null;
    }).finally(() => {
      if (reviewFlight.current?.intent === intent) reviewFlight.current = null;
      setReviewBusy(false);
    });
    reviewFlight.current = { intent, promise };
    return promise;
  };

  return (
    <FieldRecordCard detail={work.description} status={t(workStatusTranslationKey(work.status))} testID="work-detail-card" title={work.title}>
      <Text style={[styles.meta, { color: palette.mutedText }]}>{t('field.work.priorityValue', { priority: t(`field.priority.${work.priority}`) })}</Text>
      {work.asset ? <Text style={[styles.meta, { color: palette.mutedText }]}>{t('field.work.assetValue', { asset: work.asset.name })}</Text> : null}
      {detail.query.data.timer ? <Text style={[styles.meta, { color: palette.warning }]}>{t('field.work.timerRunning', {
        time: detail.query.data.timer.startedAt
          ? formatLocalizedDateTime(detail.query.data.timer.startedAt, i18n.resolvedLanguage ?? i18n.language)
          : t('context.neverSynced'),
      })}</Text> : null}
      {detail.query.data.inventoryItems.length > 0 ? <Text style={[styles.meta, { color: palette.mutedText }]}>{t('field.work.inventoryAvailable', { count: detail.query.data.inventoryItems.length })}</Text> : null}
      {mutateAllowed && work.waitReasonCode ? (
        <Button operational label={t('field.work.resume')} busy={busy} onPress={() => command.mutate({ command: 'RESUME', expectedVersion: work.version })} testID="work-resume" />
      ) : null}
      {mutateAllowed && !work.waitReasonCode ? (
        <Button operational label={t('field.work.defer')} busy={busy} onPress={() => command.mutate({ command: 'DEFER', expectedVersion: work.version, reasonCode: 'WAITING_OTHER' })} testID="work-defer" />
      ) : null}
      {reviewAllowed && !visibleReviewReceipt ? (
        <View style={styles.review}>
          <Text style={[styles.label, { color: palette.text }]}>{t('field.work.reviewComment')}</Text>
          <TextInput
            accessibilityLabel={t('field.work.reviewComment')}
            editable={reviewEnabled && !busy}
            maxLength={1_000}
            multiline
            onChangeText={setReviewComment}
            placeholder={t('field.work.reviewCommentPlaceholder')}
            placeholderTextColor={palette.mutedText}
            style={[styles.input, { borderColor: palette.border, color: palette.text }]}
            testID="work-review-comment"
            value={reviewComment}
          />
          <View style={styles.actions}>
            <Button operational variant="primary" disabled={!reviewEnabled} label={t('field.work.approve')} busy={busy} onPress={() => { void submitReview('APPROVE'); }} testID="work-approve" />
            <Button operational disabled={!reviewEnabled || reviewComment.trim().length === 0} label={t('field.work.requestCorrection')} busy={busy} onPress={() => { void submitReview('REQUEST_CORRECTION'); }} testID="work-correction" />
          </View>
        </View>
      ) : null}
      {visibleReviewReceipt ? (
        <View accessibilityLiveRegion="polite" style={styles.review} testID="work-review-receipt">
          <Text style={[styles.meta, { color: palette.success }]}>
            {t(visibleReviewReceipt.command === 'APPROVE' ? 'field.work.approve' : 'field.work.requestCorrection')}
          </Text>
          <Text style={[styles.meta, { color: palette.mutedText }]}>
            {t('workExecution.sync.receiptAt', {
              time: formatLocalizedDateTime(
                visibleReviewReceipt.reviewedAt,
                i18n.resolvedLanguage ?? i18n.language,
              ),
            })}
          </Text>
        </View>
      ) : null}
      {command.isError || reviewError ? <Text accessibilityRole="alert" style={[styles.meta, { color: palette.critical }]}>{t('field.work.commandFailed')}</Text> : null}
    </FieldRecordCard>
  );
}

export function RequestDetail({ requestId }: { requestId: string }) {
  const { t } = useTranslation();
  const { snapshot } = useMobileRuntime();
  const requestDetail = useRequestDetail(requestId);
  if (!snapshot.activeFacility) return <FieldStatePanel state="permissionDenied" testID="work-no-facility" />;
  return (
    <FieldProjectionState
      empty={false}
      error={requestDetail.query.error}
      onRetry={() => void requestDetail.query.refetch()}
      pending={requestDetail.query.isPending}
      online={snapshot.online}
      state={requestDetail.query.data?.state}
      testID="request-detail"
    >
      {requestDetail.query.data?.data ? <FieldRecordCard
        detail={requestDetail.query.data.data.description}
        status={t(workStatusTranslationKey(requestDetail.query.data.data.status))}
        testID="request-detail-card"
        title={requestDetail.query.data.data.title}
      /> : null}
    </FieldProjectionState>
  );
}

export function RequestList({ onOpen }: { onOpen(recordId: string): void }) {
  const { t } = useTranslation();
  const { snapshot } = useMobileRuntime();
  const requests = useRequests();
  const requestRecords = requests.query.data?.data?.requests ?? [];
  return (
    <FieldProjectionState
      empty={requestRecords.length === 0}
      error={requests.query.error}
      onRetry={() => void requests.query.refetch()}
      pending={requests.query.isPending}
      online={snapshot.online}
      state={requests.query.data?.state}
      testID="requests"
      emptyTitle={t('field.requests.emptyTitle')}
    >
      {requestRecords.map((request) => <FieldRecordCard actionLabel={t('actions.open')} detail={request.description} key={request.id} onPress={() => onOpen(request.id)} status={t(workStatusTranslationKey(request.status))} testID={`request-${request.id}`} title={request.title} />)}
    </FieldProjectionState>
  );
}

// Operational summary (ADMIN/SUPER_ADMIN only) plus every work order the facility inbox projects.
export function FacilityWorkList({ onOpen }: { onOpen(recordId: string): void }) {
  const { t } = useTranslation();
  const { runtime, snapshot } = useMobileRuntime();
  const role = runtime.field.context().principal?.role;
  const inbox = useInbox();
  const operational = useOperationalProjection();
  const records = (inbox.query.data?.data?.items ?? []).filter((item) => item.kind === 'WORK_ORDER');
  return (
    <View style={styles.stack}>
      {['ADMIN', 'SUPER_ADMIN'].includes(role ?? '') && operational.query.data ? (
        <FieldRecordCard detail={t('field.work.operationalSummary', {
          approvals: operational.query.data.pendingApprovals,
          sync: operational.query.data.syncAttention,
          stock: operational.query.data.outOfStockItems,
        })} testID="operational-projection" title={t('field.work.operationsTitle')} />
      ) : null}
      <FieldProjectionState
        empty={records.length === 0}
        error={inbox.query.error}
        onRetry={() => void inbox.query.refetch()}
        pending={inbox.query.isPending}
        online={snapshot.online}
        state={inbox.query.data?.state}
        testID="facility-work"
      >
        {records.map((item) => item.kind === 'WORK_ORDER' ? <FieldRecordCard actionLabel={t('actions.open')} key={item.recordId} onPress={() => onOpen(item.recordId)} status={t(workStatusTranslationKey(item.state))} testID={`facility-work-${item.recordId}`} title={item.title} /> : null)}
      </FieldProjectionState>
    </View>
  );
}

// Reviewer queue: completed work orders from the facility inbox.
export function ApprovalsList({ onOpen }: { onOpen(recordId: string): void }) {
  const { t } = useTranslation();
  const { runtime, snapshot } = useMobileRuntime();
  const inbox = useInbox();
  // The tab disappears when the role loses review rights but stays mounted, so fail closed here.
  if (!canReviewWork(runtime.field.context())) return <FieldStatePanel state="permissionDenied" testID="approvals-denied" />;
  const records = (inbox.query.data?.data?.items ?? []).filter((item) => item.kind === 'WORK_ORDER' && item.state === 'COMPLETED');
  return (
    <FieldProjectionState
      empty={records.length === 0}
      error={inbox.query.error}
      onRetry={() => void inbox.query.refetch()}
      pending={inbox.query.isPending}
      online={snapshot.online}
      state={inbox.query.data?.state}
      testID="approvals"
    >
      {records.map((item) => item.kind === 'WORK_ORDER' ? <FieldRecordCard actionLabel={t('actions.open')} key={item.recordId} onPress={() => onOpen(item.recordId)} status={t(workStatusTranslationKey(item.state))} testID={`work-${item.recordId}`} title={item.title} /> : null)}
    </FieldProjectionState>
  );
}

// Requester/viewer board: their own requests. Creating one lives on the request/new screen.
export function WorkBoard() {
  const router = useRouter();
  const { snapshot } = useMobileRuntime();
  if (!snapshot.activeFacility) return <FieldStatePanel state="permissionDenied" testID="work-no-facility" />;
  return (
    <View style={styles.stack}>
      <RequestList onOpen={(recordId) => router.push({ pathname: '/(tabs)/(home)/request/[recordId]', params: { recordId } })} />
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderRadius: 10, borderWidth: 1, fontSize: 16, minHeight: 96, padding: 12, textAlign: 'auto', textAlignVertical: 'top', writingDirection: 'auto' },
  label: { fontSize: 15, fontWeight: '800', textAlign: 'auto', writingDirection: 'auto' },
  meta: { fontSize: 15, lineHeight: 22, textAlign: 'auto', writingDirection: 'auto' },
  review: { gap: 8 },
  stack: { gap: 12 },
});
