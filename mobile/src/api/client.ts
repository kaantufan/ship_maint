import {
  MOBILE_CURRENT_CONTRACT_VERSION,
  MOBILE_CURRENT_PROTOCOL_VERSION,
  MOBILE_MINIMUM_PROTOCOL_VERSION,
  MOBILE_SCHEMA_VERSION,
  CanonicalApiErrorSchema,
  FacilityCapabilityManifestSchema,
  MobileAssetDetailSchema,
  MobileAssetListResponseSchema,
  MobileAttachmentCompleteRequestSchema,
  MobileAttachmentCompleteResponseSchema,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentInitRequestSchema,
  MobileAttachmentInitResponseSchema,
  MobileBootstrapResponseSchema,
  MobileBootstrapV2ResponseSchema,
  MobileChangePageSchema,
  MobileContextualQrRequestSchema,
  MobileDeepLinkAuthorizationRequestSchema,
  MobileDeepLinkAuthorizationResponseSchema,
  MobileDeletionRequestCreateResponseSchema,
  MobileDeletionRequestCreateSchema,
  MobileDeletionRequestCurrentResponseSchema,
  MobileDeviceListResponseSchema,
  MobileDeviceRevocationResponseSchema,
  MobileFieldRequestCreateSchema,
  MobileFieldRequestListResponseSchema,
  MobileFieldRequestSchema,
  MobileInboxResponseSchema,
  MobileLeaseResponseSchema,
  MobileLeaseV2ResponseSchema,
  MobileMeResponseSchema,
  MobileMeV2ResponseSchema,
  MobileOperationalProjectionSchema,
  MobilePrincipalSnapshotSchema,
  MobilePushRegistrationResponseSchema,
  MobilePushRegistrationSchema,
  MobileQrAuthorizationResponseSchema,
  MobileSyncBatchRequestSchema,
  MobileSyncBatchReceiptResponseSchema,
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
import { emitSyncProgress, type SyncProgressPoint } from '@/sync/progressDiagnostics';

export { MobileMeResponseSchema } from '@neryth/shared/mobile';

export { MOBILE_CURRENT_CONTRACT_VERSION, MOBILE_CURRENT_PROTOCOL_VERSION, MOBILE_MINIMUM_PROTOCOL_VERSION };
export const MOBILE_SUPPORTED_SCHEMA_VERSION = MOBILE_SCHEMA_VERSION;
export const MOBILE_DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
// Server worst case is ~90 s provider + 8 s translation + retrieval; aborting earlier would drop an answer whose quota is already spent.
export const MOBILE_AI_REQUEST_TIMEOUT_MS = 150_000;
const MobileAiChatResponseSchema = z.strictObject({
  answer: z.string(),
  code: z.literal('INSUFFICIENT_EVIDENCE').nullable(),
  conversationId: z.string().uuid(),
  sources: z.array(z.strictObject({ title: z.string().nullable(), page: z.number().int().nullable() })),
});
export interface MobileAiChatInput {
  message: string;
  chatbotType: 'HELP' | 'MANUAL';
  facilityId: string;
  conversationId?: string;
  language?: string;
}
const MOBILE_DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseBatchReceipt(value: unknown, expectedProtocolVersion?: number) {
  return parseProtocolBoundary(() => {
    const parsed = MobileSyncBatchReceiptResponseSchema.parse(value);
    assertSupportedVersion(parsed, expectedProtocolVersion);
    for (const operation of parsed.operations) {
      assertSupportedVersion(operation, expectedProtocolVersion);
      if (operation.protocolVersion !== parsed.protocolVersion || operation.schemaVersion !== parsed.schemaVersion) {
        throw new Error('MOBILE_PROTOCOL_VERSION_MISMATCH');
      }
    }
    return parsed;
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
    const parsed = MobileLeaseResponseSchema.parse(value);
    const lease = OfflineAuthorizationLeaseSchema.parse(parsed.lease);
    assertSupportedVersion(lease, expectedProtocolVersion);
    return { ...parsed, lease };
  });
}

function parseLeaseV2Response(value: unknown, expectedProtocolVersion: number) {
  return parseProtocolBoundary(() => {
    const parsed = MobileLeaseV2ResponseSchema.parse(value);
    assertSupportedVersion(parsed.lease, expectedProtocolVersion);
    return parsed;
  });
}

function parseMobileMeV2Response(value: unknown, expectedProtocolVersion: number) {
  return parseProtocolBoundary(() => {
    const parsed = MobileMeV2ResponseSchema.parse(value);
    assertSupportedVersion(parsed.principal, expectedProtocolVersion);
    return parsed;
  });
}

function parseBootstrapV2Response(value: unknown, expectedProtocolVersion: number) {
  return parseProtocolBoundary(() => {
    const parsed = MobileBootstrapV2ResponseSchema.parse(value);
    assertSupportedVersion(parsed.principal, expectedProtocolVersion);
    for (const lease of parsed.leases) assertSupportedVersion(lease.lease, expectedProtocolVersion);
    return parsed;
  });
}

export function parseBootstrapResponse(value: unknown, expectedProtocolVersion?: number) {
  return parseProtocolBoundary(() => {
    const parsed = MobileBootstrapResponseSchema.parse(value);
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

export function assertCurrentMobileContract(response: Response): void {
  if (response.headers.get('x-neryth-mobile-contract-version') !== String(MOBILE_CURRENT_CONTRACT_VERSION)) {
    throw new MobileProtocolError();
  }
}

export class MobileApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly session: MemoryAccessSession,
    private readonly fetcher: typeof fetch = fetch,
    private readonly requestTimeoutMs = MOBILE_DEFAULT_REQUEST_TIMEOUT_MS,
    private readonly protocolVersion = MOBILE_CURRENT_PROTOCOL_VERSION,
    private readonly diagnostic?: (point: SyncProgressPoint) => void,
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

  private recordDiagnostic(stage: SyncProgressPoint['stage'], status: SyncProgressPoint['status']): void {
    emitSyncProgress(this.diagnostic, { stage, status, state: 'UNKNOWN' });
  }

  private async withDeadline<T>(
    callerSignal: AbortSignal | undefined,
    task: (signal: AbortSignal) => Promise<T>,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<T> {
    this.recordDiagnostic('API_REQUEST', 'START');
    if (callerSignal?.aborted) {
      this.recordDiagnostic('API_ABORT', 'FAIL');
      throw new MobileRequestAbortedError();
    }
    const controller = new AbortController();
    let boundaryError: MobileRequestAbortedError | MobileTransportError | null = null;
    let rejectBoundary!: (reason: Error) => void;
    const cancellationBoundary = new Promise<never>((_resolve, reject) => { rejectBoundary = reject; });
    const failBoundary = (error: MobileRequestAbortedError | MobileTransportError, stage: 'API_ABORT' | 'API_TIMEOUT') => {
      if (boundaryError) return;
      boundaryError = error;
      this.recordDiagnostic(stage, 'FAIL');
      controller.abort(error);
      rejectBoundary(error);
    };
    const abortFromCaller = () => failBoundary(new MobileRequestAbortedError(), 'API_ABORT');
    callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeout = setTimeout(
      () => failBoundary(new MobileTransportError(), 'API_TIMEOUT'),
      timeoutMs,
    );
    try {
      const result = await Promise.race([task(controller.signal), cancellationBoundary]);
      this.recordDiagnostic('API_REQUEST', 'PASS');
      return result;
    } catch (error) {
      const winningError = boundaryError ?? error;
      this.recordDiagnostic('API_REQUEST', 'FAIL');
      if (winningError instanceof MobileProtocolError) this.recordDiagnostic('API_PROTOCOL', 'FAIL');
      throw winningError;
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
    if (!accessToken) {
      this.recordDiagnostic('API_SESSION', 'FAIL');
      throw new MobileApiError(401, 'SIGN_IN_REQUIRED', 'Sign in is required', null);
    }
    let response: Response;
    try {
      this.recordDiagnostic('API_FETCH', 'START');
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        ...init,
        signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...init.headers,
          'x-neryth-mobile-protocol-version': String(requestProtocolVersion),
          'x-neryth-mobile-contract-version': String(MOBILE_CURRENT_CONTRACT_VERSION),
          Authorization: `Bearer ${accessToken}`,
        },
      });
      if (!signal.aborted) this.recordDiagnostic('API_FETCH', 'PASS');
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      this.recordDiagnostic('API_FETCH', 'FAIL');
      throw new MobileTransportError();
    }
    try { assertCurrentMobileContract(response); } catch (error) {
      if (!signal.aborted) this.recordDiagnostic('API_CONTRACT', 'FAIL');
      throw error;
    }
    if (response.status === 401 && retry) {
      let replacement: string;
      try {
        this.recordDiagnostic('API_REFRESH', 'START');
        replacement = await this.session.accessTokenAfterUnauthorized(accessToken);
        if (!signal.aborted) this.recordDiagnostic('API_REFRESH', 'PASS');
      } catch (error) {
        if (!signal.aborted) this.recordDiagnostic('API_REFRESH', 'FAIL');
        throw error;
      }
      if (signal.aborted) throw signal.reason;
      return this.request(path, init, signal, false, requestProtocolVersion, replacement);
    }
    let body: unknown;
    try {
      if (!signal.aborted) this.recordDiagnostic('API_JSON', 'START');
      body = await response.json();
      if (!signal.aborted) this.recordDiagnostic('API_JSON', 'PASS');
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      this.recordDiagnostic('API_JSON', 'FAIL');
      throw new MobileApiError(response.status, 'MOBILE_RESPONSE_INVALID', 'Mobile API returned invalid JSON', null);
    }
    if (!response.ok) {
      if (!signal.aborted) this.recordDiagnostic('API_HTTP', 'FAIL');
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
      parseMobileMeV2Response(
        (await this.request('/api/v1/mobile/me', { method: 'GET' }, deadlineSignal)).body,
        this.protocolVersion,
      ));
  }
  async bootstrap(signal?: AbortSignal) {
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseBootstrapV2Response((await this.request(
        '/api/v1/mobile/bootstrap', { method: 'POST', body: '{}' }, deadlineSignal,
      )).body, this.protocolVersion));
  }
  async refreshLease(facilityId: string, requestedDays?: number, signal?: AbortSignal) {
    return this.withDeadline(signal, async (deadlineSignal) =>
      parseLeaseV2Response((await this.request('/api/v1/mobile/offline-lease/refresh', {
        method: 'POST',
        body: JSON.stringify({ facilityId, ...(requestedDays === undefined ? {} : { requestedDays }) }),
      }, deadlineSignal)).body, this.protocolVersion));
  }
  async listDevices(signal?: AbortSignal) {
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
      '/api/v1/mobile/devices',
      { method: 'GET' },
      deadlineSignal,
      MobileDeviceListResponseSchema,
    ));
  }
  async revokeDevice(deviceId: string, signal?: AbortSignal) {
    if (!MOBILE_DEVICE_ID_PATTERN.test(deviceId)) throw new MobileProtocolError();
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
      `/api/v1/mobile/devices/${encodeURIComponent(deviceId)}`,
      { method: 'DELETE' },
      deadlineSignal,
      MobileDeviceRevocationResponseSchema,
    ));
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
      // An exhausted watermark makes the server re-serve the full snapshot with the same
      // cursor; a full page that does not advance the cursor is therefore the last page.
      return { ...page, hasMore: page.changes.length >= limit && page.nextCursor !== page.cursor };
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

  async aiChat(input: MobileAiChatInput, signal?: AbortSignal) {
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed('/api/v1/mobile/ai/chat', {
        method: 'POST', body: JSON.stringify(input), headers: { 'x-neryth-facility-id': input.facilityId },
      }, deadlineSignal, MobileAiChatResponseSchema), MOBILE_AI_REQUEST_TIMEOUT_MS);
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

  async currentDeletionRequest(privacyStatusToken: string, signal?: AbortSignal) {
    if (!privacyStatusToken
      || privacyStatusToken.length > 16_384
      || privacyStatusToken.trim() !== privacyStatusToken
      || /\s/.test(privacyStatusToken)) {
      throw new MobileApiError(
        401,
        'MOBILE_TOKEN_INVALID',
        'Mobile status credential is invalid or expired',
        null,
      );
    }
    return this.withDeadline(signal, async (deadlineSignal) => {
      let body: unknown;
      try {
        ({ body } = await this.request(
          '/api/v1/mobile/privacy/deletion-requests/current',
          { method: 'GET' },
          deadlineSignal,
          false,
          MOBILE_CURRENT_PROTOCOL_VERSION,
          privacyStatusToken,
        ));
      } catch (error) {
        if (error instanceof MobileApiError) {
          throw new MobileApiError(
            error.status,
            error.code,
            'Mobile status request could not be completed',
            error.retryAfter,
          );
        }
        throw error;
      }
      return parseProtocolBoundary(() => MobileDeletionRequestCurrentResponseSchema.parse(body));
    });
  }

  async recoverCurrentDeletionRequest(signal?: AbortSignal) {
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
      '/api/v1/mobile/privacy/deletion-requests/current',
      { method: 'GET' },
      deadlineSignal,
      MobileDeletionRequestCurrentResponseSchema,
      false,
      MOBILE_CURRENT_PROTOCOL_VERSION,
    ));
  }

  async attachmentInit(request: MobileAttachmentInitRequest, signal?: AbortSignal) {
    const parsedRequest = MobileAttachmentInitRequestSchema.parse(request);
    return this.withDeadline(signal, async (deadlineSignal) => {
      const wire = MobileAttachmentInitResponseSchema.parse((await this.request('/api/v1/mobile/attachments/init', {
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
    return this.withDeadline(signal, (deadlineSignal) => this.requestParsed(
        `/api/v1/mobile/attachments/${encodeURIComponent(parsedRequest.attachmentId)}/complete`,
        { method: 'POST', body: JSON.stringify(parsedRequest) }, deadlineSignal,
        MobileAttachmentCompleteResponseSchema,
      ));
  }
}
