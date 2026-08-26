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

const v1Batch = {
  protocolVersion: 1, schemaVersion: 1,
  batchId: '00000000-0000-4000-8000-000000000009',
  deviceId: '00000000-0000-4000-8000-000000000005',
  principalId: ids.principalId, companyId: ids.companyId, facilityId: ids.facilityId,
  authzVersion: 7, offlineLeaseToken: 'signed-lease', clientTimestamp: '2026-08-05T00:00:00.000Z',
  operations: [{
    protocolVersion: 1, schemaVersion: 1,
    opId: '00000000-0000-4000-8000-000000000010',
    batchId: '00000000-0000-4000-8000-000000000009',
    deviceId: '00000000-0000-4000-8000-000000000005',
    principalId: ids.principalId, companyId: ids.companyId, facilityId: ids.facilityId,
    authzVersion: 7, operationType: 'WORK_ORDER_START', entityType: 'WorkOrder',
    entityId: '00000000-0000-4000-8000-000000000011', baseVersion: '1',
    clientTimestamp: '2026-08-05T00:00:00.000Z', payloadHash: '0'.repeat(64),
    dependencyIds: [], idempotencyKey: 'v1-op', deviceSignature: 'A'.repeat(86), payload: {}, state: 'QUEUED',
  }],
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
    killSwitches: {
      mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false,
      pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false,
    },
    deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
    offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
  };

  it.each([
    'http://api.neryth.example',
    'https://user:secret@api.neryth.example',
    'https://api.neryth.example/mobile',
    'https://api.neryth.example?tenant=forged',
    'https://api.neryth.example#fragment',
  ])('rejects a non-origin API base before transport: %s', (origin) => {
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    expect(() => new MobileApiClient(origin, session as never)).toThrow('HTTPS origin');
  });

  it('validates shared Zod 3 contracts without composing them into local Zod 4 schemas', () => {
    expect(parseMobileMeResponse(value).principal.role).toBe('TECHNICIAN');
    expect(() => parseMobileMeResponse({ ...value, principal: { ...value.principal, companyId: 'foreign' } })).toThrow();
    expect(() => parseMobileMeResponse({
      ...value, principal: { ...value.principal, protocolVersion: 999 },
    })).toThrow(MobileProtocolError);
    expect(() => parseMobileMeResponse({
      ...value,
      facilities: [{ ...value.facilities[0], manifest: { ...value.facilities[0]!.manifest, protocolVersion: 1 } }],
    })).toThrow(MobileProtocolError);
    expect(() => parseMobileMeResponse(value, 1)).toThrow(MobileProtocolError);
    const foreignFacilityId = '00000000-0000-4000-8000-000000000099';
    expect(() => parseMobileMeResponse({
      ...value,
      facilities: [{
        ...value.facilities[0],
        id: foreignFacilityId,
        manifest: { ...value.facilities[0]!.manifest, facilityId: foreignFacilityId },
      }],
    })).toThrow(MobileProtocolError);
    expect(() => parseMobileMeResponse({ ...value, facilities: [] })).toThrow(MobileProtocolError);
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

  it('keeps the deadline active when headers resolve but response.json hangs and ignores abort', async () => {
    jest.useFakeTimers();
    try {
      const response = {
        ok: true, status: 200, headers: { get: () => null }, json: () => new Promise<unknown>(() => undefined),
      } as unknown as Response;
      const fetcher = jest.fn(async () => response);
      const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
      const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch, 5_000);
      const request = client.pollBatch('00000000-0000-4000-8000-000000000009');
      const rejection = expect(request).rejects.toBeInstanceOf(MobileTransportError);
      await jest.advanceTimersByTimeAsync(5_000);
      await rejection;
    } finally {
      jest.useRealTimers();
    }
  }, 1_000);

  it('keeps caller cancellation active while a resolved response body hangs', async () => {
    const caller = new AbortController();
    const response = {
      ok: true, status: 200, headers: { get: () => null }, json: () => new Promise<unknown>(() => undefined),
    } as unknown as Response;
    const fetcher = jest.fn(async () => response);
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    const request = client.pollBatch('00000000-0000-4000-8000-000000000009', caller.signal);
    caller.abort();
    await expect(request).rejects.toBeInstanceOf(MobileRequestAbortedError);
  }, 1_000);

  it('keeps one deadline across a 401 refresh chain instead of resetting the budget', async () => {
    jest.useFakeTimers();
    try {
      const unauthorized = {
        ok: false, status: 401, headers: { get: () => null }, json: async () => ({}),
      } as unknown as Response;
      const session = {
        currentAccessToken: () => 'expired-access',
        accessTokenAfterUnauthorized: jest.fn(() => new Promise<string>(() => undefined)),
      };
      const client = new MobileApiClient(
        'https://api.neryth.test', session as never, jest.fn(async () => unauthorized), 5_000,
      );
      const request = client.pollBatch('00000000-0000-4000-8000-000000000009');
      const rejection = expect(request).rejects.toBeInstanceOf(MobileTransportError);
      await jest.advanceTimersByTimeAsync(5_000);
      await rejection;
      expect(session.accessTokenAfterUnauthorized).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  }, 1_000);

  it('uses the exact replacement token for its one 401 retry without protocol ambiguity', async () => {
    const responses = [{
      ok: false, status: 401, headers: { get: () => null }, json: async () => ({}),
    }, {
      ok: true, status: 200, headers: { get: () => null }, json: async () => ({
        protocolVersion: 1, schemaVersion: 1, batchId: v1Batch.batchId, status: 'ACCEPTED', operations: [],
      }),
    }] as unknown as Response[];
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responses.shift()!);
    const session = {
      currentAccessToken: () => 'expired-access',
      accessTokenAfterUnauthorized: jest.fn(async () => 'replacement-access'),
    };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch, 15_000, 1);
    await expect(client.pollBatch(v1Batch.batchId, undefined, 1)).resolves.toMatchObject({ protocolVersion: 1 });
    expect(fetcher.mock.calls.map(([, init]) => ({
      authorization: new Headers(init?.headers).get('authorization'),
      protocol: new Headers(init?.headers).get('x-neryth-mobile-protocol-version'),
    }))).toEqual([
      { authorization: 'Bearer expired-access', protocol: '1' },
      { authorization: 'Bearer replacement-access', protocol: '1' },
    ]);
  });

  it('keeps timer and caller listener installed through body consumption, then cleans both', async () => {
    jest.useFakeTimers();
    const caller = new AbortController();
    const removeListener = jest.spyOn(caller.signal, 'removeEventListener');
    try {
      let resolveBody!: (body: unknown) => void;
      const body = new Promise<unknown>((resolve) => { resolveBody = resolve; });
      const response = {
        ok: true, status: 200, headers: { get: () => null }, json: () => body,
      } as unknown as Response;
      const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
      const client = new MobileApiClient('https://api.neryth.test', session as never, jest.fn(async () => response));
      const request = client.pollBatch(v1Batch.batchId, caller.signal, 1);
      await Promise.resolve();
      expect(jest.getTimerCount()).toBe(1);
      resolveBody({ protocolVersion: 1, schemaVersion: 1, batchId: v1Batch.batchId, status: 'ACCEPTED', operations: [] });
      await expect(request).resolves.toMatchObject({ protocolVersion: 1 });
      expect(jest.getTimerCount()).toBe(0);
      expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    } finally {
      removeListener.mockRestore();
      jest.useRealTimers();
    }
  });

  it('negotiates a protocol-1 batch without conflicting header or response versions', async () => {
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true, status: 202, headers: { get: () => null },
      json: async () => ({
        protocolVersion: 1, schemaVersion: 1, batchId: v1Batch.batchId, status: 'ACCEPTED', operations: [],
      }),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    const exactDurableWire = `  ${JSON.stringify(v1Batch)}\n`;
    await expect(client.submitBatchWire(exactDurableWire)).resolves.toMatchObject({ protocolVersion: 1 });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('x-neryth-mobile-protocol-version')).toBe('1');
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(exactDurableWire);
  });

  it('sends a strict recovery command to the operation-scoped endpoint and parses terminal truth', async () => {
    const operationId = '00000000-0000-4000-8000-000000000077';
    const command = {
      protocolVersion: 2 as const,
      schemaVersion: 1 as const,
      facilityId: ids.facilityId,
      operationId,
      expectedState: 'CONFLICT' as const,
      expectedBaseVersion: '4',
      idempotencyKey: 'correct-conflict-v4',
      action: 'CORRECT' as const,
    };
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        operationId,
        action: 'CORRECT',
        outcome: 'CORRECTED',
        state: 'ACCEPTED',
        baseVersion: '5',
        availableAt: '2026-08-09T12:00:00.000Z',
        processedAt: '2026-08-09T12:00:00.000Z',
        terminal: false,
        replayed: false,
      }),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.recoverSyncOperation(command)).resolves.toMatchObject({ outcome: 'CORRECTED' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      `https://api.neryth.test/api/v1/mobile/field/sync-operations/${operationId}/recovery`,
    );
    const init = fetcher.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(command);
    expect(new Headers(init?.headers).get('x-neryth-facility-id')).toBe(ids.facilityId);
    expect(new Headers(init?.headers).get('x-neryth-mobile-protocol-version')).toBe('2');
  });

  it('parses attachment completion through the shared scanner and availability boundary', async () => {
    const attachmentId = '00000000-0000-4000-8000-000000000088';
    const request = { attachmentId, uploadId: 'opaque-upload', parts: [{ partNumber: 1, etag: 'etag-1' }] };
    const bodies = [
      { attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true },
      { attachmentId, state: 'AVAILABLE', scannerStatus: 'PENDING', available: true },
    ];
    const fetcher = jest.fn(async () => ({
      ok: true, status: 200, headers: { get: () => null }, json: async () => bodies.shift(),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.attachmentComplete(request)).resolves.toEqual({
      attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
    });
    await expect(client.attachmentComplete(request)).rejects.toBeInstanceOf(MobileProtocolError);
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
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => ({
      ok: true, status: 200, headers: { get: () => null }, json: async () => pages.shift(),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch, 15_000, 1);
    const full = await client.changes(ids.facilityId, null, 1);
    expect(full.hasMore).toBe(true);
    const empty = await client.changes(ids.facilityId, full.nextCursor, 1);
    expect(empty.hasMore).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-neryth-mobile-protocol-version')))
      .toEqual(['1', '1']);
  });
});
