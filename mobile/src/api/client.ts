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
    return { ...parsed, operations: parsed.operations.map((operation) => MobileOperationResultSchema.parse(operation)) };
  });
}

function parseProtocolBoundary<T>(parser: () => T): T {
  try { return parser(); } catch { throw new MobileProtocolError(); }
}

export function parseMobileMeResponse(value: unknown) {
  const parsed = MobileMeResponseSchema.parse(value);
  return {
    ...parsed,
    principal: MobilePrincipalSnapshotSchema.parse(parsed.principal),
    facilities: parsed.facilities.map((facility) => ({
      ...facility,
      manifest: FacilityCapabilityManifestSchema.parse(facility.manifest),
    })),
  };
}

function parseLeaseResponse(value: unknown) {
  const parsed = LeaseResponseSchema.parse(value);
  return { ...parsed, lease: OfflineAuthorizationLeaseSchema.parse(parsed.lease) };
}

export function parseBootstrapResponse(value: unknown) {
  const parsed = BootstrapResponseSchema.parse(value);
  const { leases, ...meWire } = parsed;
  const me = parseMobileMeResponse(meWire);
  return { ...me, leases: leases.map(parseLeaseResponse) };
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

export class MobileApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly session: MemoryAccessSession,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    if (!/^https:\/\//.test(baseUrl)) throw new TypeError('Mobile API requires HTTPS');
  }

  private async request(path: string, init: RequestInit, retry = true): Promise<{ body: unknown; response: Response }> {
    const accessToken = this.session.currentAccessToken();
    if (!accessToken) throw new MobileApiError(401, 'SIGN_IN_REQUIRED', 'Sign in is required', null);
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        ...init,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...init.headers, Authorization: `Bearer ${accessToken}` },
      });
    } catch {
      throw new MobileTransportError();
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

  async me() { return parseMobileMeResponse((await this.request('/api/v1/mobile/me', { method: 'GET' })).body); }
  async bootstrap() { return parseBootstrapResponse((await this.request('/api/v1/mobile/bootstrap', { method: 'POST', body: '{}' })).body); }
  async refreshLease(facilityId: string, requestedDays?: number) {
    return parseLeaseResponse((await this.request('/api/v1/mobile/offline-lease/refresh', {
      method: 'POST', body: JSON.stringify({ facilityId, ...(requestedDays === undefined ? {} : { requestedDays }) }),
    })).body);
  }
  async logout() {
    return (await this.request('/api/v1/mobile/auth/logout', { method: 'POST', body: '{}' }, false)).body;
  }
  async submitBatch(batch: MobileSyncBatchRequest) {
    MobileSyncBatchRequestSchema.parse(batch);
    return this.submitBatchWire(JSON.stringify(batch));
  }
  async submitBatchWire(wireBatchJson: string) {
    let decoded: unknown;
    try { decoded = JSON.parse(wireBatchJson); } catch { throw new MobileProtocolError(); }
    parseProtocolBoundary(() => MobileSyncBatchRequestSchema.parse(decoded));
    return parseBatchReceipt((await this.request('/api/v1/mobile/sync/batches', { method: 'POST', body: wireBatchJson })).body);
  }
  async pollBatch(batchId: string) {
    return parseBatchReceipt((await this.request(`/api/v1/mobile/sync/batches/${encodeURIComponent(batchId)}`, { method: 'GET' })).body);
  }
  async changes(facilityId: string, cursor: string | null, limit = 100) {
    const query = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) });
    const body = (await this.request(`/api/v1/mobile/sync/changes?${query.toString()}`, {
      method: 'GET', headers: { 'x-neryth-facility-id': facilityId },
    })).body;
    const page = parseProtocolBoundary(() => MobileChangePageSchema.parse(body));
    return { ...page, hasMore: page.hasMore ?? page.changes.length >= limit };
  }
}
