import { useQuery } from '@tanstack/react-query';

import { useMobileRuntime } from '@/runtime/context';
import { canonicalFieldCapabilityFingerprint, canonicalFieldQueryHash } from './projectionCache';
import { canReadWork, fieldProjectionScope } from '@/runtime/fieldOperations';

function useFieldScope() {
  const { runtime, snapshot } = useMobileRuntime();
  const fieldContext = runtime.field.context();
  const projectionScope = fieldProjectionScope(fieldContext);
  return {
    runtime,
    snapshot,
    fieldContext,
    companyId: projectionScope?.companyId ?? null,
    principalId: projectionScope?.principalId ?? null,
    facilityId: projectionScope?.facilityId ?? null,
    authzVersion: projectionScope?.authzVersion ?? null,
    authorizationRevision: projectionScope?.authorizationRevision ?? null,
    deviceId: projectionScope?.deviceId ?? null,
    role: projectionScope?.role ?? null,
    capabilityFingerprint: projectionScope ? canonicalFieldCapabilityFingerprint(projectionScope) : null,
    enabled: ['READY', 'OFFLINE_READY'].includes(snapshot.phase)
      && projectionScope !== null,
    onlineEnabled: snapshot.phase === 'READY' && snapshot.online && projectionScope !== null,
  };
}

export function useRequests() {
  const scope = useFieldScope();
  const queryHash = canonicalFieldQueryHash({ limit: 50 });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'requests', scope.companyId, scope.principalId, scope.facilityId,
      scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.enabled,
    queryFn: ({ signal }) => scope.runtime.field.listRequestsProjection(50, signal),
  }) };
}

export function useAssets(search: string) {
  const scope = useFieldScope();
  const normalizedSearch = search.trim();
  const queryHash = canonicalFieldQueryHash({ limit: 50, search: normalizedSearch });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'assets', scope.companyId, scope.principalId, scope.facilityId,
      scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.enabled,
    queryFn: ({ signal }) => scope.runtime.field.searchAssetsProjection(normalizedSearch, 50, signal),
  }) };
}

export function useAssetDetail(assetId: string | null) {
  const scope = useFieldScope();
  const queryHash = canonicalFieldQueryHash({ assetId });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'asset', scope.companyId, scope.principalId, scope.facilityId,
      scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.enabled && Boolean(assetId),
    queryFn: ({ signal }) => scope.runtime.field.getAssetProjection(assetId!, signal),
  }) };
}

export function useInbox() {
  const scope = useFieldScope();
  const queryHash = canonicalFieldQueryHash({ limit: 50 });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'inbox', scope.companyId, scope.principalId,
      scope.facilityId, scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.enabled,
    queryFn: async ({ signal }) => {
      const result = await scope.runtime.field.inboxProjection(50, signal);
      return { ...result, items: result.data?.items ?? [] };
    },
  }) };
}

export function useSyncRecoveryReceipts() {
  const scope = useFieldScope();
  const queryHash = canonicalFieldQueryHash({ projection: 'sync-recovery-receipts' });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'sync-recovery-receipts', scope.companyId, scope.principalId,
      scope.facilityId, scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: ['READY', 'OFFLINE_READY'].includes(scope.snapshot.phase)
      && Boolean(scope.companyId && scope.principalId && scope.facilityId && scope.authzVersion
        && scope.authorizationRevision && scope.deviceId),
    queryFn: () => scope.runtime.syncRecoveryReceipts(),
  }) };
}

export function useWorkDetail(workOrderId: string | null) {
  const scope = useFieldScope();
  const queryHash = canonicalFieldQueryHash({ workOrderId });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'work-order', scope.companyId, scope.principalId, scope.facilityId,
      scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.onlineEnabled && canReadWork(scope.fieldContext) && Boolean(workOrderId),
    queryFn: ({ signal }) => scope.runtime.field.getWorkOrder(workOrderId!, signal),
  }) };
}

export function useRequestDetail(requestId: string | null) {
  const scope = useFieldScope();
  const queryHash = canonicalFieldQueryHash({ requestId });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'request', scope.companyId, scope.principalId, scope.facilityId,
      scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.enabled && Boolean(requestId),
    queryFn: ({ signal }) => scope.runtime.field.getRequestProjection(requestId!, signal),
  }) };
}

export function useOperationalProjection() {
  const scope = useFieldScope();
  const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(scope.snapshot.principal?.role ?? '');
  const queryHash = canonicalFieldQueryHash({ projection: 'operations' });
  return { ...scope, query: useQuery({
    queryKey: [
      'mobile-field', 'operations', scope.companyId, scope.principalId, scope.facilityId,
      scope.authzVersion, scope.authorizationRevision, scope.deviceId, scope.role,
      scope.capabilityFingerprint, queryHash,
    ],
    enabled: scope.onlineEnabled && isAdmin,
    queryFn: ({ signal }) => scope.runtime.field.operationalProjection(signal),
  }) };
}
