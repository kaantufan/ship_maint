import type {
  MobileAccountAccessMode,
  FacilityCapabilityManifest,
  MobileContextualQrRequest,
  MobileDeepLinkAuthorizationRequest,
  MobileFieldRequestCreate,
  MobilePushRegistration,
  MobileSyncRecoveryCommand,
  MobileWorkOrderCommand,
} from '@neryth/shared/mobile';

import type { MobileApiClient } from '@/api/client';

export const MOBILE_FIELD_CAPABILITIES = {
  assetsRead: 'maintenance.read',
  workRead: 'work-orders.read',
  workWrite: 'work-orders.write',
  inventoryRead: 'inventory.read',
  inventoryWrite: 'inventory.write',
} as const;

export const MOBILE_APPROVAL_COMMANDS_AVAILABLE = false;

export type MobileFieldContext = {
  online: boolean;
  phase: string;
  accountAccessMode: MobileAccountAccessMode | null;
  accountAccessRevision: string | null;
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
  return context.principal?.role !== 'VIEWER';
}

export function canRecoverSyncOperation(context: MobileFieldContext): boolean {
  const role = context.principal?.role;
  return role !== undefined && !['VIEWER', 'REQUESTER'].includes(role) && Boolean(context.facility);
}

function fingerprint(context: MobileFieldContext): string {
  return [context.principal?.companyId, context.principal?.principalId, context.principal?.authzVersion,
    context.principal?.role, context.facility?.id, context.accountAccessMode,
    context.accountAccessRevision, context.writeAuthority].join(':');
}

export class MobileFieldOperationsRuntime {
  constructor(private readonly dependencies: {
    getApi: () => MobileApiClient | null;
    getContext: () => MobileFieldContext;
  }) {}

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

  async searchAssets(search = '', limit = 20, signal?: AbortSignal) {
    const { api, context, fingerprint: captured } = this.requireOnline(canReadAssets);
    return this.coherent(captured, api.searchAssets(context.facility!.id, search, limit, signal));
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

  async commandWorkOrder(
    workOrderId: string,
    command: MobileClientWorkOrderCommand,
    signal?: AbortSignal,
  ) {
    const required = command.command === 'APPROVE' || command.command === 'REQUEST_CORRECTION'
      ? canReviewWork : canMutateWork;
    const { api, context, fingerprint: captured } = this.requireOnline(required, true);
    if (!MOBILE_APPROVAL_COMMANDS_AVAILABLE
      && (command.command === 'APPROVE' || command.command === 'REQUEST_CORRECTION')) {
      throw new MobileFieldRuntimeError('MOBILE_APPROVAL_COMMAND_UNAVAILABLE');
    }
    return this.coherent(captured, api.commandWorkOrder(workOrderId, {
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: context.facility!.id,
      ...command,
    } as MobileWorkOrderCommand, signal));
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
