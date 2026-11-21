import type {
  MobileAccountAccessMode,
  FacilityCapabilityManifest,
  MobileContextualQrRequest,
  MobileDeepLinkAuthorizationRequest,
  MobileFieldRequestCreate,
  MobilePushRegistration,
  MobileSyncRecoveryCommand,
  MobileWorkOrderCommand,
  MobileWorkOrderCommandResponse,
  MobileAssetDetail,
  MobileAssetSummary,
  MobileFieldRequest,
  MobileFieldRequestListResponse,
  MobileInboxResponse,
} from '@neryth/shared/mobile';

import type { MobileAiChatInput, MobileApiClient } from '@/api/client';
import { MobileTransportError } from '@/api/client';
import {
  FieldProjectionCache,
  fieldAuthorizationFingerprint,
  type FieldProjectionKind,
  type FieldProjectionResult,
  type FieldProjectionScope,
  type FieldProjectionStorage,
} from '@/field/projectionCache';

export const MOBILE_FIELD_CAPABILITIES = {
  assetsRead: 'maintenance.read',
  workRead: 'work-orders.read',
  workWrite: 'work-orders.write',
  inventoryRead: 'inventory.read',
  inventoryWrite: 'inventory.write',
} as const;

export type MobileFieldContext = {
  online: boolean;
  phase: string;
  accountAccessMode: MobileAccountAccessMode | null;
  accountAccessRevision: string | null;
  /** Full wire authorization revision for the current bootstrap authority epoch. */
  authorizationRevision: string | null;
  writeAuthority: 'UNKNOWN' | 'VERIFYING' | 'FULL' | 'FROZEN';
  deviceId: string | null;
  principal: {
    companyId: string;
    principalId: string;
    role: 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
    authzVersion: number;
  } | null;
  facility: {
    id: string;
    name: string;
    manifest: FacilityCapabilityManifest;
  } | null;
  killSwitches: {
    mobileAccessDisabled: boolean;
    offlineWritesDisabled: boolean;
    pushRegistrationDisabled: boolean;
    pushDeliveryDisabled: boolean;
    fieldOperationsDisabled: boolean;
    realtimeDisabled: boolean;
  } | null;
};

type WithoutWireScope<T> = T extends unknown
  ? Omit<T, 'protocolVersion' | 'schemaVersion' | 'facilityId'>
  : never;
export type MobileClientWorkOrderCommand = WithoutWireScope<MobileWorkOrderCommand>;
type MobileClientReviewCommand = Extract<
  MobileClientWorkOrderCommand,
  { command: 'APPROVE' | 'REQUEST_CORRECTION' }
>;
type MobileReviewCommandResponse = Extract<MobileWorkOrderCommandResponse, { review: unknown }>;
export type MobileClientSyncRecoveryCommand = WithoutWireScope<MobileSyncRecoveryCommand>;

export class MobileFieldRuntimeError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'MobileFieldRuntimeError';
  }
}

export function canReadAssets(context: MobileFieldContext): boolean {
  return context.principal?.role !== 'REQUESTER'
    && context.facility?.manifest.capabilities[MOBILE_FIELD_CAPABILITIES.assetsRead] === true;
}

export function canReadWork(context: MobileFieldContext): boolean {
  return context.principal?.role !== 'REQUESTER'
    && context.facility?.manifest.capabilities[MOBILE_FIELD_CAPABILITIES.workRead] === true;
}

export function canReadInbox(context: MobileFieldContext): boolean {
  return Boolean(context.principal)
    && context.facility?.manifest.capabilities[MOBILE_FIELD_CAPABILITIES.workRead] === true;
}

export function canMutateWork(context: MobileFieldContext): boolean {
  const role = context.principal?.role;
  return role !== undefined && !['VIEWER', 'REQUESTER'].includes(role)
    && context.facility?.manifest.capabilities[MOBILE_FIELD_CAPABILITIES.workWrite] === true;
}

export function canReviewWork(context: MobileFieldContext): boolean {
  return ['MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(context.principal?.role ?? '') && canMutateWork(context);
}

export function canCreateRequest(context: MobileFieldContext): boolean {
  return Boolean(context.principal) && context.principal?.role !== 'VIEWER';
}

export function canRecoverSyncOperation(context: MobileFieldContext): boolean {
  const role = context.principal?.role;
  return role !== undefined && !['VIEWER', 'REQUESTER'].includes(role) && Boolean(context.facility);
}

export function fieldProjectionScope(context: MobileFieldContext): FieldProjectionScope | null {
  if (!context.principal || !context.facility?.manifest || !context.deviceId) return null;
  if (!context.authorizationRevision) return null;
  return {
    companyId: context.principal.companyId,
    principalId: context.principal.principalId,
    authzVersion: context.principal.authzVersion,
    authorizationRevision: context.authorizationRevision,
    facilityId: context.facility.id,
    deviceId: context.deviceId,
    role: context.principal.role,
    capabilities: context.facility.manifest.capabilities,
  };
}

function fingerprint(context: MobileFieldContext): string {
  const scope = fieldProjectionScope(context);
  return [scope ? fieldAuthorizationFingerprint(scope) : 'NO_FIELD_SCOPE', context.accountAccessMode,
    context.accountAccessRevision, context.writeAuthority].join(':');
}

function normalizeReviewCommand(command: MobileClientReviewCommand): MobileClientReviewCommand {
  if (command.command === 'APPROVE') return command;
  const reviewComment = command.reviewComment.trim();
  if (reviewComment.length < 1 || reviewComment.length > 1_000) {
    throw new MobileFieldRuntimeError('MOBILE_REVIEW_COMMENT_INVALID');
  }
  return { ...command, reviewComment };
}

function isReviewCommand(command: MobileClientWorkOrderCommand): command is MobileClientReviewCommand {
  return command.command === 'APPROVE' || command.command === 'REQUEST_CORRECTION';
}

function assertReviewReceipt(
  response: MobileWorkOrderCommandResponse,
  workOrderId: string,
  command: MobileClientReviewCommand,
): MobileReviewCommandResponse {
  if (!('review' in response)
    || response.review.workOrderId !== workOrderId
    || response.review.command !== command.command
    || response.review.expectedVersion !== command.expectedVersion
    || (command.command === 'APPROVE' && response.review.status !== 'APPROVED')
    || (command.command === 'REQUEST_CORRECTION' && response.review.status !== 'REJECTED')) {
    throw new MobileFieldRuntimeError('MOBILE_WORK_REVIEW_RECEIPT_INVALID');
  }
  return response;
}

export class MobileFieldOperationsRuntime {
  private readonly projectionCache: FieldProjectionCache;
  private readonly workReviewFlights = new Map<string, {
    requestIdentity: string;
    promise: Promise<MobileReviewCommandResponse>;
  }>();

  constructor(private readonly dependencies: {
    getApi: () => MobileApiClient | null;
    getContext: () => MobileFieldContext;
    captureProjectionStorage?: () => FieldProjectionStorage;
    isProjectionStorageCurrent?: (identity: unknown) => boolean;
    wallNow?: () => number;
    trackFlight?: <T>(operation: () => Promise<T>) => Promise<T>;
  }) {
    this.projectionCache = new FieldProjectionCache({
      captureStorage: dependencies.captureProjectionStorage
        ?? (() => ({ database: null, identity: null })),
      ...(dependencies.wallNow ? { wallNow: dependencies.wallNow } : {}),
    });
  }

  context(): MobileFieldContext { return this.dependencies.getContext(); }

  private requireOnline(
    action: (context: MobileFieldContext) => boolean = () => true,
    write = false,
  ) {
    const context = this.dependencies.getContext();
    if (!['READY', 'OFFLINE_READY'].includes(context.phase)) throw new MobileFieldRuntimeError('MOBILE_FIELD_VAULT_LOCKED');
    if (context.killSwitches?.mobileAccessDisabled) throw new MobileFieldRuntimeError('MOBILE_ACCESS_DISABLED');
    if (context.killSwitches?.fieldOperationsDisabled) throw new MobileFieldRuntimeError('MOBILE_FIELD_OPERATIONS_DISABLED');
    if (!context.facility || !context.principal || !action(context)) throw new MobileFieldRuntimeError('MOBILE_FIELD_FORBIDDEN');
    if (write && (context.accountAccessMode !== 'FULL'
      || context.writeAuthority !== 'FULL'
      || context.accountAccessRevision === null)) {
      throw new MobileFieldRuntimeError('MOBILE_WRITE_AUTHORITY_REQUIRED');
    }
    if (!context.online) throw new MobileFieldRuntimeError('MOBILE_FIELD_ONLINE_REQUIRED');
    const api = this.dependencies.getApi();
    if (!api) throw new MobileFieldRuntimeError('MOBILE_FIELD_ONLINE_REQUIRED');
    return { api, context, fingerprint: fingerprint(context) };
  }

  private async coherent<T>(captured: string, operation: Promise<T>): Promise<T> {
    const result = await operation;
    if (fingerprint(this.dependencies.getContext()) !== captured) {
      throw new MobileFieldRuntimeError('MOBILE_AUTHORIZATION_CHANGED');
    }
    return result;
  }

  private projection<T>(input: {
    kind: FieldProjectionKind;
    query: unknown;
    authorized(context: MobileFieldContext): boolean;
    fetch(api: MobileApiClient, context: MobileFieldContext, captured: string): Promise<unknown>;
  }): Promise<FieldProjectionResult<T>> {
    const execute = () => this.resolveProjection<T>(input);
    return this.dependencies.trackFlight
      ? this.dependencies.trackFlight(execute)
      : execute();
  }

  private async resolveProjection<T>(input: {
    kind: FieldProjectionKind;
    query: unknown;
    authorized(context: MobileFieldContext): boolean;
    fetch(api: MobileApiClient, context: MobileFieldContext, captured: string): Promise<unknown>;
  }): Promise<FieldProjectionResult<T>> {
    const context = this.dependencies.getContext();
    const scope = fieldProjectionScope(context);
    const authorized = ['READY', 'OFFLINE_READY'].includes(context.phase)
      && context.killSwitches?.mobileAccessDisabled !== true
      && context.killSwitches?.fieldOperationsDisabled !== true
      && scope !== null
      && input.authorized(context);
    if (!authorized || !scope) {
      return this.projectionCache.resolve({
        authorized: false, mode: 'OFFLINE',
        scope: scope ?? {
          companyId: '', principalId: '', authzVersion: 0, authorizationRevision: '', facilityId: '', deviceId: '',
          role: 'VIEWER', capabilities: {},
        },
        kind: input.kind, query: input.query, isCurrent: () => false,
      });
    }
    const captured = fingerprint(context);
    return this.projectionCache.resolve<T>({
      authorized: true,
      mode: context.phase === 'READY' && context.online ? 'ONLINE' : 'OFFLINE',
      scope,
      kind: input.kind,
      query: input.query,
      isCurrent: (identity) => fingerprint(this.dependencies.getContext()) === captured
        && (this.dependencies.isProjectionStorageCurrent?.(identity) ?? identity === null),
      fetch: async () => {
        const api = this.dependencies.getApi();
        if (!api) throw new MobileTransportError();
        return this.coherent(captured, input.fetch(api, context, captured));
      },
    });
  }

  listRequestsProjection(limit = 20, signal?: AbortSignal) {
    return this.projection<MobileFieldRequestListResponse>({
      kind: 'REQUESTS', query: { limit }, authorized: () => true,
      fetch: (api, context) => api.listRequests(context.facility!.id, limit, signal),
    });
  }

  getRequestProjection(requestId: string, signal?: AbortSignal) {
    return this.projection<MobileFieldRequest>({
      kind: 'REQUEST_DETAIL', query: { requestId }, authorized: () => true,
      fetch: (api, context) => api.getRequest(context.facility!.id, requestId, signal),
    });
  }

  searchAssetsProjection(search = '', limit = 20, signal?: AbortSignal) {
    const normalizedSearch = search.trim();
    return this.projection<{ assets: MobileAssetSummary[] }>({
      kind: 'ASSETS', query: { limit, search: normalizedSearch }, authorized: canReadAssets,
      fetch: (api, context) => api.searchAssets(context.facility!.id, normalizedSearch, limit, signal),
    });
  }

  getAssetProjection(assetId: string, signal?: AbortSignal) {
    return this.projection<MobileAssetDetail>({
      kind: 'ASSET_DETAIL', query: { assetId }, authorized: canReadAssets,
      fetch: (api, context) => api.getAsset(context.facility!.id, assetId, signal),
    });
  }

  inboxProjection(limit = 20, signal?: AbortSignal) {
    return this.projection<MobileInboxResponse>({
      kind: 'INBOX', query: { limit }, authorized: canReadInbox,
      fetch: (api, context) => api.inbox(context.facility!.id, limit, signal),
    });
  }

  async listRequests(limit = 20, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline();
    return this.coherent(captured, api.listRequests(context.facility!.id, limit, signal));
  }

  async getRequest(requestId: string, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline();
    return this.coherent(captured, api.getRequest(context.facility!.id, requestId, signal));
  }

  async createRequest(input: Omit<MobileFieldRequestCreate, 'protocolVersion' | 'schemaVersion' | 'facilityId'>, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canCreateRequest, true);
    return this.coherent(captured, api.createRequest({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: context.facility!.id,
      ...input,
    }, signal));
  }

  async askAssistant(input: Omit<MobileAiChatInput, 'facilityId'>, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline((c) => c.principal?.role !== 'REQUESTER', true);
    return this.coherent(captured, api.aiChat({ ...input, facilityId: context.facility!.id }, signal));
  }

  async searchAssets(search = '', limit = 20, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canReadAssets);
    return this.coherent(captured, api.searchAssets(context.facility!.id, search.trim(), limit, signal));
  }

  async getAsset(assetId: string, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canReadAssets);
    return this.coherent(captured, api.getAsset(context.facility!.id, assetId, signal));
  }

  async authorizeQr(qrValue: string, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canReadAssets);
    const request: MobileContextualQrRequest = {
      protocolVersion: 2, schemaVersion: 1, facilityId: context.facility!.id, qrValue,
    };
    return this.coherent(captured, api.authorizeQr(request, signal));
  }

  async getWorkOrder(workOrderId: string, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canReadWork);
    const detail = await this.coherent(captured, api.getWorkOrder(context.facility!.id, workOrderId, signal));
    if (['VIEWER', 'TECHNICIAN'].includes(context.principal!.role) && detail.workOrder.costs !== undefined) {
      throw new MobileFieldRuntimeError('MOBILE_FIELD_PROJECTION_FORBIDDEN');
    }
    return detail;
  }

  commandWorkOrder(
    workOrderId: string,
    command: MobileClientWorkOrderCommand,
    signal?: AbortSignal,
  ) {
    try {
      const review = isReviewCommand(command);
      const required = review ? canReviewWork : canMutateWork;
      const { api, context, fingerprint: captured } = this.requireOnline(required, true);
      if (review && context.phase !== 'READY') {
        throw new MobileFieldRuntimeError('MOBILE_WRITE_AUTHORITY_REQUIRED');
      }
      if (!review) {
        return this.coherent(captured, api.commandWorkOrder(workOrderId, {
          protocolVersion: 2,
          schemaVersion: 1,
          facilityId: context.facility!.id,
          ...command,
        } as MobileWorkOrderCommand, signal));
      }

      const normalized = normalizeReviewCommand(command);
      const wire: MobileWorkOrderCommand = {
        protocolVersion: 2,
        schemaVersion: 1,
        facilityId: context.facility!.id,
        ...normalized,
      };
      const flightKey = JSON.stringify([
        captured,
        workOrderId,
        normalized.idempotencyKey,
      ]);
      const requestIdentity = JSON.stringify([workOrderId, wire]);
      const existing = this.workReviewFlights.get(flightKey);
      if (existing) {
        return existing.requestIdentity === requestIdentity
          ? existing.promise
          : Promise.reject(new MobileFieldRuntimeError('IDEMPOTENCY_MISMATCH'));
      }

      const transport = Promise.resolve().then(
        () => api.commandWorkOrder(workOrderId, wire, signal),
      );
      const promise = this.coherent(captured, transport).then(
        (response) => assertReviewReceipt(response, workOrderId, normalized),
      );
      const flight = { requestIdentity, promise };
      this.workReviewFlights.set(flightKey, flight);
      const cleanup = () => {
        if (this.workReviewFlights.get(flightKey) === flight) this.workReviewFlights.delete(flightKey);
      };
      void promise.then(cleanup, cleanup);
      return promise;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  async inbox(limit = 20, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canReadInbox);
    return this.coherent(captured, api.inbox(context.facility!.id, limit, signal));
  }

  async recoverSyncOperation(command: MobileClientSyncRecoveryCommand, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canRecoverSyncOperation, true);
    return this.coherent(captured, api.recoverSyncOperation({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: context.facility!.id,
      ...command,
    } as MobileSyncRecoveryCommand, signal));
  }

  async operationalProjection(signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline((value) => (
      ['ADMIN', 'SUPER_ADMIN'].includes(value.principal?.role ?? '')
      && value.facility?.manifest.capabilities[MOBILE_FIELD_CAPABILITIES.workRead] === true
    ));
    return this.coherent(captured, api.operationalProjection(context.facility!.id, signal));
  }

  async authorizeDeepLink(
    input: Omit<MobileDeepLinkAuthorizationRequest, 'protocolVersion' | 'schemaVersion' | 'facilityId'>,
    signal?: AbortSignal,
  ) {
    const { api, context, fingerprint: captured } = this.requireOnline();
    return this.coherent(captured, api.authorizeDeepLink({
      protocolVersion: 2, schemaVersion: 1, facilityId: context.facility!.id, ...input,
    }, signal));
  }

  async registerPush(registration: Omit<MobilePushRegistration, 'protocolVersion' | 'schemaVersion' | 'deviceId'>, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline((value) => (
      value.killSwitches?.pushRegistrationDisabled !== true && Boolean(value.deviceId)
    ), true);
    return this.coherent(captured, api.registerPushToken({
      protocolVersion: 2, schemaVersion: 1, deviceId: context.deviceId!, ...registration,
    }, signal));
  }
}
