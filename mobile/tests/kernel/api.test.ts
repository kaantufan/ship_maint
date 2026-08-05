import {
  MobileApiClient,
  MobileProtocolError,
  MobileRequestAbortedError,
  MobileTransportError,
  parseBootstrapResponse,
  parseMobileMeResponse,
} from '@/api/client';

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
};

describe('mobile API schema boundary', () => {
  const value = {
    principal: {
      protocolVersion: 2, schemaVersion: 1, companyId: ids.companyId, principalId: ids.principalId,
      email: 'tech@example.com', displayName: 'Tech', role: 'TECHNICIAN', assignedFacilityIds: [ids.facilityId],
      authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z',
    },
    facilities: [{
      id: ids.facilityId, name: 'Vessel A', manifest: {
        protocolVersion: 2, schemaVersion: 1, companyId: ids.companyId, facilityId: ids.facilityId,
        sector: 'MARITIME', capabilities: { WORK_ORDERS_READ: true }, terminology: { asset: 'Equipment' },
        authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z',
      },
    }],
    authorizationRevision: 'fingerprint',
    protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
    killSwitches: { mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false },
    deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
    offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
  };

  it('validates shared Zod 3 contracts without composing them into local Zod 4 schemas', () => {
    expect(parseMobileMeResponse(value).principal.role).toBe('TECHNICIAN');
    expect(() => parseMobileMeResponse({ ...value, principal: { ...value.principal, companyId: 'foreign' } })).toThrow();
    expect(() => parseMobileMeResponse({
      ...value, principal: { ...value.principal, protocolVersion: 999 },
    })).toThrow(MobileProtocolError);
  });

  it('separates bootstrap leases before applying the strict /me boundary', () => {
    const lease = {
      protocolVersion: 2, schemaVersion: 1,
      leaseId: '00000000-0000-4000-8000-000000000004',
      deviceId: '00000000-0000-4000-8000-000000000005',
      companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId,
      authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    };
    const parsed = parseBootstrapResponse({
      ...value,
      leases: [{ lease, leaseToken: 'signed-lease', authorizationRevision: 'fingerprint' }],
    });
    expect(parsed.leases[0]?.lease.deviceId).toBe(lease.deviceId);
    expect(parseMobileMeResponse(value)).not.toHaveProperty('leases');
  });

  it('classifies a malformed 2xx receipt as a protocol failure rather than transport retry', async () => {
    const response = {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({
        protocolVersion: 2, schemaVersion: 1,
        batchId: '00000000-0000-4000-8000-000000000009',
        status: 'ACCEPTED', operations: [{ hostile: 'not-an-operation-receipt' }],
      }),
    } as unknown as Response;
    const session = {
      currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn(),
    };
    const client = new MobileApiClient('https://api.neryth.test', session as never, jest.fn(async () => response));
    await expect(client.pollBatch('00000000-0000-4000-8000-000000000009'))
      .rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('rejects a syntactically valid response from unsupported schema version 999', async () => {
    const response = {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({
        protocolVersion: 2, schemaVersion: 999,
        batchId: '00000000-0000-4000-8000-000000000009', status: 'ACCEPTED', operations: [],
      }),
    } as unknown as Response;
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, jest.fn(async () => response));
    await expect(client.pollBatch('00000000-0000-4000-8000-000000000009'))
      .rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('rejects a syntactically valid response from unsupported protocol version 999', async () => {
    const response = {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({
        protocolVersion: 999, schemaVersion: 1,
        batchId: '00000000-0000-4000-8000-000000000009', status: 'ACCEPTED', operations: [],
      }),
    } as unknown as Response;
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, jest.fn(async () => response));
    await expect(client.pollBatch('00000000-0000-4000-8000-000000000009'))
      .rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('bounds a half-open fetch and classifies its timeout as retryable transport loss', async () => {
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn((_url: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(() => undefined));
      const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
      const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch, 5_000);
      const request = client.pollBatch('00000000-0000-4000-8000-000000000009');
      const rejection = expect(request).rejects.toBeInstanceOf(MobileTransportError);
      await jest.advanceTimersByTimeAsync(5_000);
      await rejection;
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves caller cancellation as non-transport failure while sharing the abort controller', async () => {
    const caller = new AbortController();
    const fetcher = jest.fn((_url: RequestInfo | URL, _init?: RequestInit) => new Promise<Response>(() => undefined));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    const request = client.pollBatch('00000000-0000-4000-8000-000000000009', caller.signal);
    caller.abort();
    await expect(request).rejects.toBeInstanceOf(MobileRequestAbortedError);
  });

  it('keeps the N-1 wire strict and infers one final empty change page locally', async () => {
    const pages = [{
      protocolVersion: 1, schemaVersion: 1, cursor: null, nextCursor: 'opaque-next',
      changes: [{
        sequence: '1', changeId: '00000000-0000-4000-8000-000000000010',
        companyId: ids.companyId, facilityId: ids.facilityId, entityType: 'WorkOrder',
        entityId: '00000000-0000-4000-8000-000000000011', serverVersion: '1',
        tombstone: false, payload: {}, changedAt: '2026-08-05T00:00:00.000Z',
      }],
    }, {
      protocolVersion: 1, schemaVersion: 1, cursor: 'opaque-next', nextCursor: 'opaque-next', changes: [],
    }];
    const fetcher = jest.fn(async () => ({
      ok: true, status: 200, headers: { get: () => null }, json: async () => pages.shift(),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    const full = await client.changes(ids.facilityId, null, 1);
    expect(full.hasMore).toBe(true);
    const empty = await client.changes(ids.facilityId, full.nextCursor, 1);
    expect(empty.hasMore).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
