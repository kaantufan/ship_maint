import {
  CanonicalApiErrorSchema,
  FacilityCapabilityManifestSchema,
  MobileAssetDetailSchema,
  MobileAssetListResponseSchema,
  MobileAttachmentCompleteRequestSchema,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentInitRequestSchema,
  MobileChangePageSchema,
  MobileContextualQrRequestSchema,
  MobileDeepLinkAuthorizationRequestSchema,
  MobileDeepLinkAuthorizationResponseSchema,
  MobileDeletionRequestCreateResponseSchema,
  MobileDeletionRequestCreateSchema,
  MobileFieldRequestCreateSchema,
  MobileFieldRequestListResponseSchema,
  MobileFieldRequestSchema,
  MobileInboxResponseSchema,
  MobileOperationResultSchema,
  MobileOperationalProjectionSchema,
  MobilePrincipalSnapshotSchema,
  MobilePushRegistrationResponseSchema,
  MobilePushRegistrationSchema,
  MobileQrAuthorizationResponseSchema,
  MobileSyncBatchRequestSchema,
  MobileSyncRecoveryCommandResponseSchema,
  MobileSyncRecoveryCommandSchema,
  MobileWorkOrderCommandResponseSchema,
  MobileWorkOrderCommandSchema,
  MobileWorkOrderDetailResponseSchema,
  OfflineAuthorizationLeaseSchema,
  type MobileSyncBatchRequest,
  type MobileSyncRecoveryCommand,
  type MobileAttachmentCompleteRequest,
  type MobileAttachmentInitRequest,
  type MobileContextualQrRequest,
  type MobileDeepLinkAuthorizationRequest,
  type MobileDeletionRequestCreate,
  type MobileFieldRequestCreate,
  type MobilePushRegistration,
  type MobileWorkOrderCommand,
} from '@neryth/shared/mobile';
import { z } from 'zod';
import type { MemoryAccessSession } from '@/auth/session';

export const MOBILE_CURRENT_PROTOCOL_VERSION = 2;
export const MOBILE_MINIMUM_PROTOCOL_VERSION = MOBILE_CURRENT_PROTOCOL_VERSION - 1;
export const MOBILE_SUPPORTED_SCHEMA_VERSION = 1;
export const MOBILE_DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

const FacilityEntrySchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  manifest: z.unknown(),
}).strict();

export const MobileMeResponseSchema = z.object({
  principal: z.unknown(),
  facilities: z.array(FacilityEntrySchema),
  authorizationRevision: z.string().min(1),
  protocolSupport: z.object({
    current: z.number().int(), minimum: z.number().int(), supported: z.array(z.number().int()),
  }).strict(),
  killSwitches: z.object({
    mobileAccessDisabled: z.boolean(), offlineWritesDisabled: z.boolean(), pushRegistrationDisabled: z.boolean(),
    pushDeliveryDisabled: z.boolean(), fieldOperationsDisabled: z.boolean(), realtimeDisabled: z.boolean(),
  }).strict(),
  deliveryReadiness: z.object({ pushProviderVerified: z.boolean(), integrityProviderVerified: z.boolean() }).strict(),
  offlineLeasePolicy: z.object({
    defaultDays: z.number().int().positive(), maximumDays: z.number().int().positive(), requiresCurrentAuthorization: z.boolean(),
  }).strict(),
}).strict();

const LeaseResponseSchema = z.object({
  lease: z.unknown(),
  leaseToken: z.string().min(1),
  authorizationRevision: z.string().min(1),
}).strict();

const BootstrapResponseSchema = MobileMeResponseSchema.extend({ leases: z.array(LeaseResponseSchema) }).strict();
const MultipartIntentSchema = z.object({
  uploadId: z.string().min(1).max(4_096),
  expiresAt: z.string().datetime({ offset: true }),
  parts: z.array(z.object({
    partNumber: z.number().int().min(1).max(10_000),
    url: z.string().url().refine((value) => value.startsWith('https://')),
    headers: z.record(z.string(), z.string()).optional(),
  }).strict()).min(1).max(10_000),
}).strict();
const AttachmentInitResponseSchema = z.object({
  descriptor: z.unknown(),
  multipartIntent: MultipartIntentSchema.nullable(),
  initializationStatus: z.enum(['READY', 'PENDING', 'TERMINAL']),
  retryable: z.boolean(),
  retryAfterSeconds: z.number().int().positive().optional(),
}).strict();
const BatchReceiptWireSchema = z.object({
  protocolVersion: z.number().int(), schemaVersion: z.number().int(), batchId: z.string().uuid(),
  status: z.string().min(1), replayed: z.boolean().optional(), operations: z.array(z.unknown()),
}).strict();

function parseBatchReceipt(value: unknown, expectedProtocolVersion?: number) {
  return parseProtocolBoundary(() => {
    const parsed = BatchReceiptWireSchema.parse(value);
    assertSupportedVersion(parsed, expectedProtocolVersion);
    const operations = parsed.operations.map((operation) => MobileOperationResultSchema.parse(operation));
    for (const operation of operations) {
      assertSupportedVersion(operation, expectedProtocolVersion);
      if (operation.protocolVersion !== parsed.protocolVersion || operation.schemaVersion !== parsed.schemaVersion) {
        throw new Error('MOBILE_PROTOCOL_VERSION_MISMATCH');
      }
    }
    return { ...parsed, operations };
  });
}

function assertSupportedVersion(
  value: { protocolVersion: number; schemaVersion: number },
  expectedProtocolVersion?: number,
): void {
  if (value.protocolVersion < MOBILE_MINIMUM_PROTOCOL_VERSION
    || value.protocolVersion > MOBILE_CURRENT_PROTOCOL_VERSION
    || value.schemaVersion !== MOBILE_SUPPORTED_SCHEMA_VERSION
    || (expectedProtocolVersion !== undefined && value.protocolVersion !== expectedProtocolVersion)) {
    throw new Error('MOBILE_PROTOCOL_UNSUPPORTED');
  }
}

function parseProtocolBoundary<T>(parser: () => T): T {
  try { return parser(); } catch { throw new MobileProtocolError(); }
}

export function parseMobileMeResponse(value: unknown, expectedProtocolVersion?: number) {
  return parseProtocolBoundary(() => {
    const parsed = MobileMeResponseSchema.parse(value);
    const principal = MobilePrincipalSnapshotSchema.parse(parsed.principal);
    assertSupportedVersion(principal, expectedProtocolVersion);
    const facilities = parsed.facilities.map((facility) => {
      const manifest = FacilityCapabilityManifestSchema.parse(facility.manifest);
      assertSupportedVersion(manifest, expectedProtocolVersion);
      if (manifest.protocolVersion !== principal.protocolVersion
        || manifest.schemaVersion !== principal.schemaVersion
        || manifest.companyId !== principal.companyId
        || manifest.facilityId !== facility.id
        || manifest.authzVersion !== principal.authzVersion
        || !principal.assignedFacilityIds.includes(facility.id)) {
        throw new Error('MOBILE_PRINCIPAL_SCOPE_MISMATCH');
      }
      return { ...facility, manifest };
    });
    const facilityIds = new Set(facilities.map((facility) => facility.id));
    if (facilityIds.size !== facilities.length
      || principal.assignedFacilityIds.some((facilityId) => !facilityIds.has(facilityId))) {
      throw new Error('MOBILE_PRINCIPAL_SCOPE_MISMATCH');
    }
    return { ...parsed, principal, facilities };
  });
}

function parseLeaseResponse(value: unknown, expectedProtocolVersion?: number) {
  return parseProtocolBoundary(() => {
    const parsed = LeaseResponseSchema.parse(value);
    const lease = OfflineAuthorizationLeaseSchema.parse(parsed.lease);
    assertSupportedVersion(lease, expectedProtocolVersion);
    return { ...parsed, lease };
  });
}

export function parseBootstrapResponse(value: unknown, expectedProtocolVersion?: number) {
  return parseProtocolBoundary(() => {
    const parsed = BootstrapResponseSchema.parse(value);
    const { leases, ...meWire } = parsed;
    const me = parseMobileMeResponse(meWire, expectedProtocolVersion);
    const negotiatedVersion = expectedProtocolVersion ?? me.principal.protocolVersion;
    const parsedLeases = leases.map((lease) => parseLeaseResponse(lease, negotiatedVersion));
    for (const entry of parsedLeases) {
      if (entry.lease.companyId !== me.principal.companyId
        || entry.lease.principalId !== me.principal.principalId
        || entry.lease.authzVersion !== me.principal.authzVersion
        || !me.principal.assignedFacilityIds.includes(entry.lease.facilityId)) {
        throw new MobileProtocolError();
      }
    }
    return { ...me, leases: parsedLeases };
  });
}

export class MobileApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly retryAfter: string | null) {
    super(message);
    this.name = 'MobileApiError';
  }
}

export class MobileProtocolError extends Error {
  readonly code = 'MOBILE_PROTOCOL_INVALID';
  constructor() {
    super('Mobile API response violated the supported protocol');
    this.name = 'MobileProtocolError';
  }
}

export class MobileTransportError extends Error {
  readonly code = 'MOBILE_TRANSPORT_UNAVAILABLE';
  constructor() {
    super('Mobile API transport is unavailable');
    this.name = 'MobileTransportError';
  }
}

export class MobileRequestAbortedError extends Error {
  readonly code = 'MOBILE_REQUEST_ABORTED';
  constructor() {
    super('Mobile API request was cancelled');
    this.name = 'MobileRequestAbortedError';
  }
}

export class MobileApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly session: MemoryAccessSession,
    private readonly fetcher: typeof fetch = fetch,
    private readonly requestTimeoutMs = MOBILE_DEFAULT_REQUEST_TIMEOUT_MS,
    private readonly protocolVersion = MOBILE_CURRENT_PROTOCOL_VERSION,
  ) {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/'
      || url.search || url.hash) throw new TypeError('Mobile API requires an HTTPS origin');
    this.baseUrl = url.origin;
    if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) throw new TypeError('Mobile API timeout must be positive');
    if (!Number.isInteger(protocolVersion)
      || protocolVersion < MOBILE_MINIMUM_PROTOCOL_VERSION
      || protocolVersion > MOBILE_CURRENT_PROTOCOL_VERSION) {
      throw new TypeError('Mobile API protocol version is unsupported');
    }
  }

  private async withDeadline<T>(callerSignal: AbortSignal | undefined, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (callerSignal?.aborted) throw new MobileRequestAbortedError();
    const controller = new AbortController();
    let boundaryError: MobileRequestAbortedError | MobileTransportError | null = null;
    let rejectBoundary!: (reason: Error) => void;
    const cancellationBoundary = new Promise<never>((_resolve, reject) => { rejectBoundary = reject; });
    const failBoundary = (error: MobileRequestAbortedError | MobileTransportError) => {
      if (boundaryError) return;
      boundaryError = error;
      controller.abort(error);
      rejectBoundary(error);
    };
    const abortFromCaller = () => failBoundary(new MobileRequestAbortedError());
    callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeout = setTimeout(
      () => failBoundary(new MobileTransportError()),
      this.requestTimeoutMs,
    );
    try {
      return await Promise.race([task(controller.signal), cancellationBoundary]);
    } catch (error) {
      if (boundaryError) throw boundaryError;
      throw error;
    } finally {
      clearTimeout(timeout);
      callerSignal?.removeEventListener('abort', abortFromCaller);
    }
  }

  private async request(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    retry = true,
    requestProtocolVersion = this.protocolVersion,
    accessTokenOverride?: string,
  ): Promise<{ body: unknown; response: Response }> {
    const accessToken = accessTokenOverride ?? this.session.currentAccessToken();
    if (!accessToken) throw new MobileApiError(401, 'SIGN_IN_REQUIRED', 'Sign in is required', null);
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        ...init,
        signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...init.headers,
          'x-neryth-mobile-protocol-version': String(requestProtocolVersion),
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      throw new MobileTransportError();
    }
    if (response.status === 401 && retry) {
      const replacement = await this.session.accessTokenAfterUnauthorized(accessToken);
      if (signal.aborted) throw signal.reason;
      return this.request(path, init, signal, false, requestProtocolVersion, replacement);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      throw new MobileApiError(response.status, 'MOBILE_RESPONSE_INVALID', 'Mobile API returned invalid JSON', null);
    }
    if (!response.ok) {
      const parsed = CanonicalApiErrorSchema.safeParse(body);
      if (!parsed.success) throw new MobileApiError(response.status, 'MOBILE_RESPONSE_INVALID', 'Mobile API returned an invalid error', null);
      throw new MobileApiError(response.status, parsed.data.error.code, parsed.data.error.message, response.headers.get('Retry-After'));
    }
    return { body, response };
  }

  private async requestParsed<T>(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    schema: { parse(value: unknown): T },
    retry = true,
    requestProtocolVersion = this.protocolVersion,
  ): Promise<T> {
    const body = (await this.request(path, init, signal, retry, requestProtocolVersion)).body;
    return parseProtocolBoundary(() => schema.parse(body));
  }

  async me(signal?: AbortSignal) {
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseMobileMeResponse(
        (await this.request('/api/v1/mobile/me', { method: 'GET' }, deadlineSignal)).body,
        this.protocolVersion,
      ));
  }
  async bootstrap(signal?: AbortSignal) {
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseBootstrapResponse((await this.request(
        '/api/v1/mobile/bootstrap', { method: 'POST', body: '{}' }, deadlineSignal,
      )).body, this.protocolVersion));
  }
  async refreshLease(facilityId: string, requestedDays?: number, signal?: AbortSignal) {
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseLeaseResponse((await this.request('/api/v1/mobile/offline-lease/refresh', {
        method: 'POST',
        body: JSON.stringify({ facilityId, ...(requestedDays === undefined ? {} : { requestedDays }) }),
      }, deadlineSignal)).body, this.protocolVersion));
  }
  async logout(signal?: AbortSignal) {
    return this.withDeadline(signal, async (deadlineSignal) =>
      (await this.request('/api/v1/mobile/auth/logout', {
        method: 'POST', body: '{}',
      }, deadlineSignal, false)).body);
  }
  async submitBatch(batch: MobileSyncBatchRequest, signal?: AbortSignal) {
    MobileSyncBatchRequestSchema.parse(batch);
    return this.submitBatchWire(JSON.stringify(batch), signal);
  }
  async submitBatchWire(wireBatchJson: string, signal?: AbortSignal) {
    let decoded: unknown;
    try { decoded = JSON.parse(wireBatchJson); } catch { throw new MobileProtocolError(); }
    const batch = parseProtocolBoundary(() => MobileSyncBatchRequestSchema.parse(decoded));
    parseProtocolBoundary(() => assertSupportedVersion(batch));
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseBatchReceipt((await this.request('/api/v1/mobile/sync/batches', {
        method: 'POST', body: wireBatchJson,
      }, deadlineSignal, true, batch.protocolVersion)).body, batch.protocolVersion));
  }
  async pollBatch(batchId: string, signal?: AbortSignal, expectedProtocolVersion = this.protocolVersion) {
    parseProtocolBoundary(() => assertSupportedVersion({
      protocolVersion: expectedProtocolVersion,
      schemaVersion: MOBILE_SUPPORTED_SCHEMA_VERSION,
    }));
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseBatchReceipt((await this.request(
        `/api/v1/mobile/sync/batches/${encodeURIComponent(batchId)}`,
        { method: 'GET' }, deadlineSignal, true, expectedProtocolVersion,
      )).body, expectedProtocolVersion));
  }
  async changes(facilityId: string, cursor: string | null, limit = 100, signal?: AbortSignal) {
    const query = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) });
    return this.withDeadline(signal, async (deadlineSignal) => {
      const body = (await this.request(`/api/v1/mobile/sync/changes?${query.toString()}`, {
        method: 'GET', headers: { 'x-neryth-facility-id': facilityId },
      }, deadlineSignal)).body;
      const page = parseProtocolBoundary(() => MobileChangePageSchema.parse(body));
      parseProtocolBoundary(() => assertSupportedVersion(page, this.protocolVersion));
      return { ...page, hasMore: page.changes.length >= limit };
    });
  }

  async myWork(facilityId: string, cursor: string | null, limit = 50, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: String(limit), ...(cursor ? { cursor } : {}) });
    return this.withDeadline(signal, async (deadlineSignal) => {
      const body = (await this.request(`/api/v1/mobile/field/my-work?${query.toString()}`, {
        method: 'GET', headers: { 'x-neryth-facility-id': facilityId },
      }, deadlineSignal)).body;
      const page = parseProtocolBoundary(() => MobileChangePageSchema.parse(body));
      parseProtocolBoundary(() => assertSupportedVersion(page, this.protocolVersion));
      return { ...page, hasMore: page.changes.length >= limit };
    });
  }

  async listRequests(facilityId: string, limit = 20, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: String(limit) });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/requests?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileFieldRequestListResponseSchema));
  }

  async getRequest(facilityId: string, requestId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: '1' });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/requests/${encodeURIComponent(requestId)}?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileFieldRequestSchema));
  }

  async createRequest(input: MobileFieldRequestCreate, signal?: AbortSignal) {
    const request = MobileFieldRequestCreateSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed('/api/v1/mobile/field/requests', {
        method: 'POST', body: JSON.stringify(request), headers: { 'x-neryth-facility-id': request.facilityId },
      }, deadlineSignal, MobileFieldRequestSchema, true, request.protocolVersion));
  }

  async searchAssets(facilityId: string, search = '', limit = 20, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, query: search, limit: String(limit) });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/assets?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileAssetListResponseSchema));
  }

  async getAsset(facilityId: string, assetId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: '1' });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/assets/${encodeURIComponent(assetId)}?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileAssetDetailSchema));
  }

  async authorizeQr(input: MobileContextualQrRequest, signal?: AbortSignal) {
    const request = MobileContextualQrRequestSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed('/api/v1/mobile/field/qr/authorize', {
        method: 'POST', body: JSON.stringify(request), headers: { 'x-neryth-facility-id': request.facilityId },
      }, deadlineSignal, MobileQrAuthorizationResponseSchema, true, request.protocolVersion));
  }

  async getWorkOrder(facilityId: string, workOrderId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: '1' });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/work-orders/${encodeURIComponent(workOrderId)}?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileWorkOrderDetailResponseSchema));
  }

  async commandWorkOrder(workOrderId: string, input: MobileWorkOrderCommand, signal?: AbortSignal) {
    const command = MobileWorkOrderCommandSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/work-orders/${encodeURIComponent(workOrderId)}/commands`,
        { method: 'POST', body: JSON.stringify(command), headers: { 'x-neryth-facility-id': command.facilityId } },
        deadlineSignal, MobileWorkOrderCommandResponseSchema, true, command.protocolVersion));
  }

  async inbox(facilityId: string, limit = 20, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: String(limit) });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/inbox?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileInboxResponseSchema));
  }

  async recoverSyncOperation(input: MobileSyncRecoveryCommand, signal?: AbortSignal) {
    const command = MobileSyncRecoveryCommandSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
      `/api/v1/mobile/field/sync-operations/${encodeURIComponent(command.operationId)}/recovery`,
      {
        method: 'POST',
        body: JSON.stringify(command),
        headers: { 'x-neryth-facility-id': command.facilityId },
      },
      deadlineSignal,
      MobileSyncRecoveryCommandResponseSchema,
      true,
      command.protocolVersion,
    ));
  }

  async operationalProjection(facilityId: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ facilityId, limit: '50' });
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/field/operations?${query.toString()}`,
        { method: 'GET', headers: { 'x-neryth-facility-id': facilityId } }, deadlineSignal,
        MobileOperationalProjectionSchema));
  }

  async authorizeDeepLink(input: MobileDeepLinkAuthorizationRequest, signal?: AbortSignal) {
    const request = MobileDeepLinkAuthorizationRequestSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed('/api/v1/mobile/deep-links/authorize', {
        method: 'POST', body: JSON.stringify(request), headers: { 'x-neryth-facility-id': request.facilityId },
      }, deadlineSignal, MobileDeepLinkAuthorizationResponseSchema, true, request.protocolVersion));
  }

  async registerPushToken(input: MobilePushRegistration, signal?: AbortSignal) {
    const registration = MobilePushRegistrationSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/devices/${encodeURIComponent(registration.deviceId)}/push-token`,
        { method: 'PUT', body: JSON.stringify(registration) }, deadlineSignal,
        MobilePushRegistrationResponseSchema, true, registration.protocolVersion));
  }

  async createDeletionRequest(input: MobileDeletionRequestCreate, signal?: AbortSignal) {
    const request = MobileDeletionRequestCreateSchema.parse(input);
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed('/api/v1/mobile/privacy/deletion-requests', {
        method: 'POST', body: JSON.stringify(request),
      }, deadlineSignal, MobileDeletionRequestCreateResponseSchema, false, request.protocolVersion));
  }

  async attachmentInit(request: MobileAttachmentInitRequest, signal?: AbortSignal) {
    const parsedRequest = MobileAttachmentInitRequestSchema.parse(request);
    return this.withDeadline(signal, async (deadlineSignal) => {
      const wire = AttachmentInitResponseSchema.parse((await this.request('/api/v1/mobile/attachments/init', {
        method: 'POST', body: JSON.stringify(parsedRequest),
      }, deadlineSignal, true, parsedRequest.protocolVersion)).body);
      const descriptor = MobileAttachmentDescriptorSchema.parse(wire.descriptor);
      if (descriptor.protocolVersion !== parsedRequest.protocolVersion
        || descriptor.schemaVersion !== parsedRequest.schemaVersion) throw new MobileProtocolError();
      return { ...wire, descriptor };
    });
  }

  async attachmentComplete(request: MobileAttachmentCompleteRequest, signal?: AbortSignal) {
    const parsedRequest = MobileAttachmentCompleteRequestSchema.parse(request);
    return this.withDeadline(signal, async (deadlineSignal) =>
      (await this.request(
        `/api/v1/mobile/attachments/${encodeURIComponent(parsedRequest.attachmentId)}/complete`,
        { method: 'POST', body: JSON.stringify(parsedRequest) }, deadlineSignal,
      )).body);
  }
}
