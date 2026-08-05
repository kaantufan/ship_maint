import {
  CanonicalApiErrorSchema,
  FacilityCapabilityManifestSchema,
  MobileChangePageSchema,
  MobileOperationResultSchema,
  MobilePrincipalSnapshotSchema,
  MobileSyncBatchRequestSchema,
  OfflineAuthorizationLeaseSchema,
  type MobileSyncBatchRequest,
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
const BatchReceiptWireSchema = z.object({
  protocolVersion: z.number().int(), schemaVersion: z.number().int(), batchId: z.string().uuid(),
  status: z.string().min(1), replayed: z.boolean().optional(), operations: z.array(z.unknown()),
}).strict();

function parseBatchReceipt(value: unknown) {
  return parseProtocolBoundary(() => {
    const parsed = BatchReceiptWireSchema.parse(value);
    assertSupportedVersion(parsed);
    const operations = parsed.operations.map((operation) => MobileOperationResultSchema.parse(operation));
    for (const operation of operations) {
      assertSupportedVersion(operation);
      if (operation.protocolVersion !== parsed.protocolVersion || operation.schemaVersion !== parsed.schemaVersion) {
        throw new Error('MOBILE_PROTOCOL_VERSION_MISMATCH');
      }
    }
    return { ...parsed, operations };
  });
}

function assertSupportedVersion(value: { protocolVersion: number; schemaVersion: number }): void {
  if (value.protocolVersion < MOBILE_MINIMUM_PROTOCOL_VERSION
    || value.protocolVersion > MOBILE_CURRENT_PROTOCOL_VERSION
    || value.schemaVersion !== MOBILE_SUPPORTED_SCHEMA_VERSION) {
    throw new Error('MOBILE_PROTOCOL_UNSUPPORTED');
  }
}

function parseProtocolBoundary<T>(parser: () => T): T {
  try { return parser(); } catch { throw new MobileProtocolError(); }
}

export function parseMobileMeResponse(value: unknown) {
  return parseProtocolBoundary(() => {
    const parsed = MobileMeResponseSchema.parse(value);
    const principal = MobilePrincipalSnapshotSchema.parse(parsed.principal);
    assertSupportedVersion(principal);
    const facilities = parsed.facilities.map((facility) => {
      const manifest = FacilityCapabilityManifestSchema.parse(facility.manifest);
      assertSupportedVersion(manifest);
      if (manifest.companyId !== principal.companyId || manifest.facilityId !== facility.id) {
        throw new Error('MOBILE_PRINCIPAL_SCOPE_MISMATCH');
      }
      return { ...facility, manifest };
    });
    return { ...parsed, principal, facilities };
  });
}

function parseLeaseResponse(value: unknown) {
  return parseProtocolBoundary(() => {
    const parsed = LeaseResponseSchema.parse(value);
    const lease = OfflineAuthorizationLeaseSchema.parse(parsed.lease);
    assertSupportedVersion(lease);
    return { ...parsed, lease };
  });
}

export function parseBootstrapResponse(value: unknown) {
  return parseProtocolBoundary(() => {
    const parsed = BootstrapResponseSchema.parse(value);
    const { leases, ...meWire } = parsed;
    const me = parseMobileMeResponse(meWire);
    return { ...me, leases: leases.map(parseLeaseResponse) };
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
  ) {
    if (!/^https:\/\//.test(baseUrl)) throw new TypeError('Mobile API requires HTTPS');
    if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) throw new TypeError('Mobile API timeout must be positive');
  }

  private async request(path: string, init: RequestInit, retry = true): Promise<{ body: unknown; response: Response }> {
    const accessToken = this.session.currentAccessToken();
    if (!accessToken) throw new MobileApiError(401, 'SIGN_IN_REQUIRED', 'Sign in is required', null);
    const callerSignal = init.signal;
    const controller = new AbortController();
    let rejectBoundary!: (reason: Error) => void;
    const cancellationBoundary = new Promise<never>((_resolve, reject) => { rejectBoundary = reject; });
    const abortFromCaller = () => {
      controller.abort(callerSignal?.reason);
      rejectBoundary(new MobileRequestAbortedError());
    };
    if (callerSignal?.aborted) abortFromCaller();
    else callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    const timeout = setTimeout(() => {
      controller.abort(new Error('MOBILE_REQUEST_TIMEOUT'));
      rejectBoundary(new MobileTransportError());
    }, this.requestTimeoutMs);
    let response: Response;
    try {
      response = await Promise.race([
        this.fetcher(`${this.baseUrl}${path}`, {
          ...init,
          signal: controller.signal,
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers, Authorization: `Bearer ${accessToken}` },
        }),
        cancellationBoundary,
      ]);
    } catch (error) {
      if (error instanceof MobileRequestAbortedError || error instanceof MobileTransportError) throw error;
      throw new MobileTransportError();
    } finally {
      clearTimeout(timeout);
      callerSignal?.removeEventListener('abort', abortFromCaller);
    }
    if (response.status === 401 && retry) {
      const replacement = await this.session.accessTokenAfterUnauthorized(accessToken);
      return this.request(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${replacement}` } }, false);
    }
    let body: unknown;
    try { body = await response.json(); } catch { throw new MobileApiError(response.status, 'MOBILE_RESPONSE_INVALID', 'Mobile API returned invalid JSON', null); }
    if (!response.ok) {
      const parsed = CanonicalApiErrorSchema.safeParse(body);
      if (!parsed.success) throw new MobileApiError(response.status, 'MOBILE_RESPONSE_INVALID', 'Mobile API returned an invalid error', null);
      throw new MobileApiError(response.status, parsed.data.error.code, parsed.data.error.message, response.headers.get('Retry-After'));
    }
    return { body, response };
  }

  async me(signal?: AbortSignal) {
    return parseMobileMeResponse((await this.request('/api/v1/mobile/me', { method: 'GET', ...(signal ? { signal } : {}) })).body);
  }
  async bootstrap(signal?: AbortSignal) {
    return parseBootstrapResponse((await this.request('/api/v1/mobile/bootstrap', {
      method: 'POST', body: '{}', ...(signal ? { signal } : {}),
    })).body);
  }
  async refreshLease(facilityId: string, requestedDays?: number, signal?: AbortSignal) {
    return parseLeaseResponse((await this.request('/api/v1/mobile/offline-lease/refresh', {
      method: 'POST', ...(signal ? { signal } : {}),
      body: JSON.stringify({ facilityId, ...(requestedDays === undefined ? {} : { requestedDays }) }),
    })).body);
  }
  async logout(signal?: AbortSignal) {
    return (await this.request('/api/v1/mobile/auth/logout', {
      method: 'POST', body: '{}', ...(signal ? { signal } : {}),
    }, false)).body;
  }
  async submitBatch(batch: MobileSyncBatchRequest, signal?: AbortSignal) {
    MobileSyncBatchRequestSchema.parse(batch);
    return this.submitBatchWire(JSON.stringify(batch), signal);
  }
  async submitBatchWire(wireBatchJson: string, signal?: AbortSignal) {
    let decoded: unknown;
    try { decoded = JSON.parse(wireBatchJson); } catch { throw new MobileProtocolError(); }
    parseProtocolBoundary(() => MobileSyncBatchRequestSchema.parse(decoded));
    return parseBatchReceipt((await this.request('/api/v1/mobile/sync/batches', {
      method: 'POST', body: wireBatchJson, ...(signal ? { signal } : {}),
    })).body);
  }
  async pollBatch(batchId: string, signal?: AbortSignal) {
    return parseBatchReceipt((await this.request(`/api/v1/mobile/sync/batches/${encodeURIComponent(batchId)}`, {
      method: 'GET', ...(signal ? { signal } : {}),
    })).body);
  }
  async changes(facilityId: string, cursor: string | null, limit = 100, signal?: AbortSignal) {
    const query = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) });
    const body = (await this.request(`/api/v1/mobile/sync/changes?${query.toString()}`, {
      method: 'GET', ...(signal ? { signal } : {}), headers: { 'x-neryth-facility-id': facilityId },
    })).body;
    const page = parseProtocolBoundary(() => MobileChangePageSchema.parse(body));
    parseProtocolBoundary(() => assertSupportedVersion(page));
    return { ...page, hasMore: page.changes.length >= limit };
  }
}
