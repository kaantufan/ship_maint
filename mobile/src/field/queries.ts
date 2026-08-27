import { useQuery } from '@tanstack/react-query';

import { useMobileRuntime } from '@/runtime/context';
import { canReadAssets, canReadInbox, canReadWork } from '@/runtime/fieldOperations';

function useFieldScope() {
  const { runtime, snapshot } = useMobileRuntime();
  const fieldContext = runtime.field.context();
  return {
    runtime,
    snapshot,
    fieldContext,
    companyId: snapshot.principal?.companyId ?? null,
    principalId: snapshot.principal?.principalId ?? null,
    facilityId: snapshot.activeFacility?.id ?? null,
    authzVersion: snapshot.principal?.authzVersion ?? null,
    deviceId: fieldContext.deviceId,
    enabled: snapshot.phase === 'READY'
      && snapshot.online
      && Boolean(snapshot.principal)
      && Boolean(snapshot.activeFacility),
  };
}

export function useRequests() {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: ['mobile-field', 'requests', scope.companyId, scope.principalId, scope.facilityId, scope.authzVersion],
    enabled: scope.enabled,
    queryFn: ({ signal }) => scope.runtime.field.listRequests(50, signal),
  }) };
}

export function useAssets(search: string) {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: ['mobile-field', 'assets', scope.companyId, scope.principalId, scope.facilityId, scope.authzVersion, search],
    enabled: scope.enabled && canReadAssets(scope.fieldContext),
    queryFn: ({ signal }) => scope.runtime.field.searchAssets(search, 50, signal),
  }) };
}

export function useAssetDetail(assetId: string | null) {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: ['mobile-field', 'asset', scope.companyId, scope.principalId, scope.facilityId, scope.authzVersion, assetId],
    enabled: scope.enabled && canReadAssets(scope.fieldContext) && Boolean(assetId),
    queryFn: ({ signal }) => scope.runtime.field.getAsset(assetId!, signal),
  }) };
}

export function useInbox() {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'inbox', scope.companyId, scope.principalId,
      scope.facilityId, scope.authzVersion, scope.deviceId,
    ],
    enabled: scope.enabled && canReadInbox(scope.fieldContext),
    queryFn: ({ signal }) => scope.runtime.field.inbox(50, signal),
  }) };
}

export function useSyncRecoveryReceipts() {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'sync-recovery-receipts', scope.companyId, scope.principalId,
      scope.facilityId, scope.authzVersion, scope.deviceId,
    ],
    enabled: ['READY', 'OFFLINE_READY'].includes(scope.snapshot.phase)
      && Boolean(scope.companyId && scope.principalId && scope.facilityId && scope.authzVersion && scope.deviceId),
    queryFn: () => scope.runtime.syncRecoveryReceipts(),
  }) };
}

export function useWorkDetail(workOrderId: string | null) {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: ['mobile-field', 'work-order', scope.companyId, scope.principalId, scope.facilityId, scope.authzVersion, workOrderId],
    enabled: scope.enabled && canReadWork(scope.fieldContext) && Boolean(workOrderId),
    queryFn: ({ signal }) => scope.runtime.field.getWorkOrder(workOrderId!, signal),
  }) };
}

export function useRequestDetail(requestId: string | null) {
  const scope = useFieldScope();
  return { ...scope, query: useQuery({
    queryKey: ['mobile-field', 'request', scope.companyId, scope.principalId, scope.facilityId, scope.authzVersion, requestId],
    enabled: scope.enabled && Boolean(requestId),
    queryFn: ({ signal }) => scope.runtime.field.getRequest(requestId!, signal),
  }) };
}

export function useOperationalProjection() {
  const scope = useFieldScope();
  const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(scope.snapshot.principal?.role ?? '');
  return { ...scope, query: useQuery({
    queryKey: ['mobile-field', 'operations', scope.companyId, scope.principalId, scope.facilityId, scope.authzVersion],
    enabled: scope.enabled && isAdmin,
    queryFn: ({ signal }) => scope.runtime.field.operationalProjection(signal),
  }) };
}
