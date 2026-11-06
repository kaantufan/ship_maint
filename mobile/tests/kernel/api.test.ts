import {
  MobileApiClient,
  MobileProtocolError,
  MobileRequestAbortedError,
  MobileTransportError,
  parseBootstrapResponse,
  parseMobileMeResponse,
} from '@/api/client';
import { MobilePublicAuthGateway } from '@/runtime/authGateway';

const ids = {
  companyId: '00000000-0000-4000-8000-000000000001',
  principalId: '00000000-0000-4000-8000-000000000002',
  facilityId: '00000000-0000-4000-8000-000000000003',
};

const ACCOUNT_ACCESS_REVISION = 'a'.repeat(64);
const fullAccess = {
  state: 'ACTIVE' as const,
  mode: 'FULL' as const,
  dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
  support: { email: null, url: null },
  checkoutEnabled: false as const,
};
const readOnlyAccess = {
  ...fullAccess,
  state: 'READ_ONLY_GRACE' as const,
  mode: 'READ_ONLY' as const,
  dates: { ...fullAccess.dates, readOnlyEndsAt: '2026-08-12T00:00:00.000Z' },
};
const blockedAccess = {
  ...fullAccess,
  state: 'SUSPENDED' as const,
  mode: 'BLOCKED' as const,
};

function contractHeaders(contractVersion: string | null = '2'): Headers {
  const headers = new Headers();
  if (contractVersion !== null) headers.set('x-neryth-mobile-contract-version', contractVersion);
  return headers;
}

function mobileResponse(body: unknown, contractVersion: string | null = '2', status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: contractHeaders(contractVersion),
    json: async () => body,
  } as unknown as Response;
}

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

  it('requires current protocol and contract headers on public auth requests and responses', async () => {
    const workspace = { workspaceToken: 'workspace', expiresInSeconds: 300, next: 'CHALLENGE' };
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => mobileResponse(workspace));
    const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
    await expect(gateway.discoverWorkspace('neryth')).resolves.toEqual(workspace);
    const requestHeaders = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(requestHeaders.get('x-neryth-mobile-protocol-version')).toBe('2');
    expect(requestHeaders.get('x-neryth-mobile-contract-version')).toBe('2');

    for (const responseContract of [null, '1', '02']) {
      const invalidGateway = new MobilePublicAuthGateway(
        'https://api.neryth.test',
        jest.fn(async () => mobileResponse(workspace, responseContract)) as typeof fetch,
      );
      await expect(invalidGateway.discoverWorkspace('neryth')).rejects.toBeInstanceOf(MobileProtocolError);
    }
  });

  it('parses every public session response through the strict v2 outcome schemas', async () => {
    const meV2 = { ...value, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION };
    const responses = [
      {
        outcome: 'SESSION', accessToken: 'access-ro', refreshToken: 'refresh-ro', tokenType: 'Bearer',
        expiresInSeconds: 900, deviceId: ids.facilityId,
        deviceSessionId: '00000000-0000-4000-8000-000000000004', integrityVerification: 'METADATA_ONLY',
        accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
      },
      { outcome: 'RESTRICTED', accountAccess: blockedAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION },
      {
        outcome: 'PRIVACY_ONLY', privacyStatusToken: 'privacy', tokenType: 'Bearer',
        expiresInSeconds: 900, access: 'PRIVACY_STATUS_ONLY',
      },
      {
        accessToken: 'access-refresh', refreshToken: 'refresh-refresh', tokenType: 'Bearer', expiresInSeconds: 900,
        accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
      },
      meV2,
      { ...meV2, leases: [] },
    ];
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => mobileResponse(responses.shift()));
    const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
    const credentials = { challengeToken: 'challenge', identifier: 'tech@example.com', password: 'secret' };

    await expect(gateway.login(credentials)).resolves.toMatchObject({ outcome: 'SESSION', accountAccess: readOnlyAccess });
    await expect(gateway.login(credentials)).resolves.toMatchObject({ outcome: 'RESTRICTED', accountAccess: blockedAccess });
    await expect(gateway.login(credentials)).resolves.toMatchObject({ outcome: 'PRIVACY_ONLY' });
    await expect(gateway.refresh('refresh-ro')).resolves.toMatchObject({ accountAccess: readOnlyAccess });
    await expect(gateway.me('access-ro')).resolves.toEqual(meV2);
    await expect(gateway.bootstrap('access-ro')).resolves.toEqual({ ...meV2, leases: [] });
    for (const [, init] of fetcher.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get('x-neryth-mobile-protocol-version')).toBe('2');
      expect(headers.get('x-neryth-mobile-contract-version')).toBe('2');
    }
  });

  it('rejects a coherent protocol-v1 me graph on the current public boundary', async () => {
    const meV2 = {
      ...value,
      principal: { ...value.principal, protocolVersion: 1 },
      facilities: [{
        ...value.facilities[0]!,
        manifest: { ...value.facilities[0]!.manifest, protocolVersion: 1 },
      }],
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    };
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => mobileResponse(meV2)) as typeof fetch,
    );

    await expect(gateway.me('access')).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('rejects a coherent future-protocol me graph on the current public boundary', async () => {
    const meV2 = {
      ...value,
      principal: { ...value.principal, protocolVersion: 999 },
      facilities: [{
        ...value.facilities[0]!,
        manifest: { ...value.facilities[0]!.manifest, protocolVersion: 999 },
      }],
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    };
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => mobileResponse(meV2)) as typeof fetch,
    );

    await expect(gateway.me('access')).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('rejects a coherent future-schema bootstrap graph on the current public boundary', async () => {
    const lease = {
      protocolVersion: 2, schemaVersion: 999,
      leaseId: '00000000-0000-4000-8000-000000000004',
      deviceId: '00000000-0000-4000-8000-000000000005',
      companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId,
      authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    };
    const bootstrapV2 = {
      ...value,
      principal: { ...value.principal, schemaVersion: 999 },
      facilities: [{
        ...value.facilities[0]!,
        manifest: { ...value.facilities[0]!.manifest, schemaVersion: 999 },
      }],
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_ACCESS_REVISION,
      leases: [{
        lease,
        leaseToken: 'signed-lease',
        authorizationRevision: value.authorizationRevision,
        accountAccess: fullAccess,
        accountAccessRevision: ACCOUNT_ACCESS_REVISION,
      }],
    };
    const gateway = new MobilePublicAuthGateway(
      'https://api.neryth.test',
      jest.fn(async () => mobileResponse(bootstrapV2)) as typeof fetch,
    );

    await expect(gateway.bootstrap('access')).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('rejects missing v2 authority fields instead of falling back to legacy session parsers', async () => {
    const legacyLogin = {
      accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer', expiresInSeconds: 900,
      deviceId: ids.facilityId, deviceSessionId: '00000000-0000-4000-8000-000000000004',
      integrityVerification: 'METADATA_ONLY',
    };
    const legacyRefresh = {
      accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer', expiresInSeconds: 900,
    };
    const fetcher = jest.fn(async () => mobileResponse(legacyLogin));
    const gateway = new MobilePublicAuthGateway('https://api.neryth.test', fetcher as typeof fetch);
    await expect(gateway.login({ challengeToken: 'challenge', identifier: 'tech', password: 'secret' }))
      .rejects.toBeInstanceOf(MobileProtocolError);
    fetcher.mockImplementationOnce(async () => mobileResponse(legacyRefresh));
    await expect(gateway.refresh('refresh')).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('requires contract v2 on authenticated requests and every response boundary', async () => {
    const receipt = {
      protocolVersion: 2, schemaVersion: 1,
      batchId: '00000000-0000-4000-8000-000000000009', status: 'ACCEPTED', operations: [],
    };
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => mobileResponse(receipt));
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    await expect(client.pollBatch(receipt.batchId)).resolves.toEqual(receipt);
    const requestHeaders = new Headers(fetcher.mock.calls[0]?.[1]?.headers);
    expect(requestHeaders.get('x-neryth-mobile-protocol-version')).toBe('2');
    expect(requestHeaders.get('x-neryth-mobile-contract-version')).toBe('2');

    for (const responseContract of [null, '1', '02']) {
      const invalidClient = new MobileApiClient(
        'https://api.neryth.test',
        session as never,
        jest.fn(async () => mobileResponse(receipt, responseContract)) as typeof fetch,
      );
      await expect(invalidClient.pollBatch(receipt.batchId)).rejects.toBeInstanceOf(MobileProtocolError);
    }

    const accessTokenAfterUnauthorized = jest.fn();
    const invalidUnauthorizedClient = new MobileApiClient(
      'https://api.neryth.test',
      { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized } as never,
      jest.fn(async () => mobileResponse({}, null, 401)) as typeof fetch,
    );
    await expect(invalidUnauthorizedClient.pollBatch(receipt.batchId)).rejects.toBeInstanceOf(MobileProtocolError);
    expect(accessTokenAfterUnauthorized).not.toHaveBeenCalled();
  });

  it('parses me, bootstrap and lease responses only through strict v2 schemas', async () => {
    const meV2 = { ...value, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION };
    const lease = {
      protocolVersion: 2, schemaVersion: 1,
      leaseId: '00000000-0000-4000-8000-000000000004',
      deviceId: '00000000-0000-4000-8000-000000000005',
      companyId: ids.companyId, principalId: ids.principalId, facilityId: ids.facilityId,
      authzVersion: 7, issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-12T00:00:00.000Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    };
    const leaseV2 = {
      lease, leaseToken: 'signed-lease', authorizationRevision: 'fingerprint',
      accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    };
    const responses = [meV2, { ...meV2, leases: [leaseV2] }, leaseV2];
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const fetcher = jest.fn(async () => mobileResponse(responses.shift()));
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    await expect(client.me()).resolves.toEqual(meV2);
    await expect(client.bootstrap()).resolves.toEqual({ ...meV2, leases: [leaseV2] });
    await expect(client.refreshLease(ids.facilityId)).resolves.toEqual(leaseV2);

    for (const [invalidBody, invoke] of [
      [{ ...meV2, accountAccessRevision: undefined }, (invalidClient: MobileApiClient) => invalidClient.me()],
      [{ ...meV2, accountAccessRevision: undefined, leases: [] }, (invalidClient: MobileApiClient) => invalidClient.bootstrap()],
      [{ ...leaseV2, accountAccessRevision: undefined }, (invalidClient: MobileApiClient) => invalidClient.refreshLease(ids.facilityId)],
    ] as const) {
      const invalidClient = new MobileApiClient(
        'https://api.neryth.test', session as never,
        jest.fn(async () => mobileResponse(invalidBody)) as typeof fetch,
      );
      await expect(invoke(invalidClient)).rejects.toBeInstanceOf(MobileProtocolError);
    }
  });

  it('keeps the strict legacy me parser as a separate compatibility boundary', () => {
    expect(parseMobileMeResponse(value).principal.role).toBe('TECHNICIAN');
    expect(() => parseMobileMeResponse({
      ...value, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    })).toThrow(MobileProtocolError);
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

  it('strictly lists current-principal devices and parses exact revoke receipts', async () => {
    const currentDevice = {
      deviceId: '00000000-0000-4000-8000-000000000005',
      deviceName: 'Bridge iPhone',
      platform: 'IOS',
      osVersion: '18.0',
      appVersion: '2.0.0',
      registeredAt: '2026-08-20T10:00:00.000Z',
      lastSeenAt: '2026-08-27T10:00:00.000Z',
      isCurrent: true,
      status: 'ACTIVE',
    };
    const fetcher = jest.fn()
      .mockResolvedValueOnce(mobileResponse({ devices: [currentDevice] }))
      .mockResolvedValueOnce(mobileResponse({ revoked: true }));
    const session = {
      currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn(),
    };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.listDevices()).resolves.toEqual({ devices: [currentDevice] });
    await expect(client.revokeDevice(currentDevice.deviceId)).resolves.toEqual({ revoked: true });
    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['https://api.neryth.test/api/v1/mobile/devices', 'GET'],
      [`https://api.neryth.test/api/v1/mobile/devices/${currentDevice.deviceId}`, 'DELETE'],
    ]);

    const malformed = new MobileApiClient(
      'https://api.neryth.test', session as never,
      jest.fn(async () => mobileResponse({ devices: [{ ...currentDevice, publicKey: 'secret' }] })) as typeof fetch,
    );
    await expect(malformed.listDevices()).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('keeps the strict legacy bootstrap parser as a separate compatibility boundary', () => {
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
    expect(() => parseBootstrapResponse({
      ...value,
      accountAccess: fullAccess,
      accountAccessRevision: ACCOUNT_ACCESS_REVISION,
      leases: [],
    })).toThrow(MobileProtocolError);
  });

  it('classifies a malformed 2xx receipt as a protocol failure rather than transport retry', async () => {
    const response = {
      ok: true, status: 200, headers: contractHeaders(),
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
      ok: true, status: 200, headers: contractHeaders(),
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
      ok: true, status: 200, headers: contractHeaders(),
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
        ok: true, status: 200, headers: contractHeaders(), json: () => new Promise<unknown>(() => undefined),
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
      ok: true, status: 200, headers: contractHeaders(), json: () => new Promise<unknown>(() => undefined),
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
        ok: false, status: 401, headers: contractHeaders(), json: async () => ({}),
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
      ok: false, status: 401, headers: contractHeaders(), json: async () => ({}),
    }, {
      ok: true, status: 200, headers: contractHeaders(), json: async () => ({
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
      contract: new Headers(init?.headers).get('x-neryth-mobile-contract-version'),
    }))).toEqual([
      { authorization: 'Bearer expired-access', protocol: '1', contract: '2' },
      { authorization: 'Bearer replacement-access', protocol: '1', contract: '2' },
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
        ok: true, status: 200, headers: contractHeaders(), json: () => body,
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
      ok: true, status: 202, headers: contractHeaders(),
      json: async () => ({
        protocolVersion: 1, schemaVersion: 1, batchId: v1Batch.batchId, status: 'ACCEPTED', operations: [],
      }),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);
    const exactDurableWire = `  ${JSON.stringify(v1Batch)}\n`;
    await expect(client.submitBatchWire(exactDurableWire)).resolves.toMatchObject({ protocolVersion: 1 });
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('x-neryth-mobile-protocol-version')).toBe('1');
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('x-neryth-mobile-contract-version')).toBe('2');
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
      headers: contractHeaders(),
      json: async () => ({
        operationId,
        action: 'CORRECT',
        outcome: 'CORRECTION_REQUIRED',
        state: 'CONFLICT',
        baseVersion: '4',
        availableAt: '2026-08-09T12:00:00.000Z',
        processedAt: '2026-08-09T12:00:00.000Z',
        terminal: true,
        replayed: false,
      }),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.recoverSyncOperation(command)).resolves.toMatchObject({ outcome: 'CORRECTION_REQUIRED' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      `https://api.neryth.test/api/v1/mobile/field/sync-operations/${operationId}/recovery`,
    );
    const init = fetcher.mock.calls[0]?.[1];
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(command);
    expect(new Headers(init?.headers).get('x-neryth-facility-id')).toBe(ids.facilityId);
    expect(new Headers(init?.headers).get('x-neryth-mobile-protocol-version')).toBe('2');
  });

  it('sends and parses an exact idempotent supervisor review receipt', async () => {
    const workOrderId = '00000000-0000-4000-8000-000000000077';
    const recordId = '00000000-0000-4000-8000-000000000078';
    const command = {
      protocolVersion: 2 as const,
      schemaVersion: 1 as const,
      facilityId: ids.facilityId,
      command: 'APPROVE' as const,
      expectedVersion: 7,
      idempotencyKey: '00000000-0000-4000-8000-000000000079',
    };
    const receipt = {
      review: {
        workOrderId,
        recordId,
        command: 'APPROVE',
        status: 'APPROVED',
        expectedVersion: 7,
        reviewedAt: '2026-08-27T08:00:00.000Z',
      },
      replayed: false,
    };
    const fetcher = jest.fn(async (
      _url: RequestInfo | URL,
      _init?: RequestInit,
    ) => mobileResponse(receipt));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.commandWorkOrder(workOrderId, command)).resolves.toEqual(receipt);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      `https://api.neryth.test/api/v1/mobile/field/work-orders/${workOrderId}/commands`,
    );
    const init = fetcher.mock.calls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toEqual(command);
    expect(new Headers(init?.headers).get('x-neryth-facility-id')).toBe(ids.facilityId);
  });

  it('rejects a malformed or command/status-mismatched supervisor receipt', async () => {
    const workOrderId = '00000000-0000-4000-8000-000000000077';
    const command = {
      protocolVersion: 2 as const,
      schemaVersion: 1 as const,
      facilityId: ids.facilityId,
      command: 'APPROVE' as const,
      expectedVersion: 7,
      idempotencyKey: '00000000-0000-4000-8000-000000000079',
    };
    const fetcher = jest.fn(async (
      _url: RequestInfo | URL,
      _init?: RequestInit,
    ) => mobileResponse({
      review: {
        workOrderId,
        recordId: '00000000-0000-4000-8000-000000000078',
        command: 'APPROVE', status: 'REJECTED', expectedVersion: 7,
        reviewedAt: '2026-08-27T08:00:00.000Z',
      },
      replayed: false,
    }));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.commandWorkOrder(workOrderId, command)).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('parses attachment completion through the shared scanner and availability boundary', async () => {
    const attachmentId = '00000000-0000-4000-8000-000000000088';
    const request = { attachmentId, uploadId: 'opaque-upload', parts: [{ partNumber: 1, etag: 'etag-1' }] };
    const bodies = [
      { attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true },
      { attachmentId, state: 'AVAILABLE', scannerStatus: 'PENDING', available: true },
    ];
    const fetcher = jest.fn(async () => ({
      ok: true, status: 200, headers: contractHeaders(), json: async () => bodies.shift(),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch);

    await expect(client.attachmentComplete(request)).resolves.toEqual({
      attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
    });
    await expect(client.attachmentComplete(request)).rejects.toBeInstanceOf(MobileProtocolError);
  });

  it('fetches privacy deletion status with only the call-scoped privacy credential', async () => {
    const privacyToken = 'privacy-secret-never-persisted';
    const status = {
      deletionRequest: {
        deletionRequestId: '00000000-0000-4000-8000-000000000088',
        status: 'PROCESSING',
        requestedAt: '2026-08-26T09:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
      },
    };
    const session = {
      currentAccessToken: jest.fn(() => null),
      accessTokenAfterUnauthorized: jest.fn(),
    };
    let capturedUrl: RequestInfo | URL | undefined;
    let capturedInit: RequestInit | undefined;
    const fetcher = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return mobileResponse(status);
    });
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch, 15_000, 1);

    await expect(client.currentDeletionRequest(privacyToken)).resolves.toEqual(status);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(capturedUrl).toBe('https://api.neryth.test/api/v1/mobile/privacy/deletion-requests/current');
    const headers = new Headers(capturedInit?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${privacyToken}`);
    expect(headers.get('x-neryth-mobile-protocol-version')).toBe('2');
    expect(headers.get('x-neryth-mobile-contract-version')).toBe('2');
    expect(capturedInit?.body).toBeUndefined();
    expect(session.currentAccessToken).not.toHaveBeenCalled();
    expect(session.accessTokenAfterUnauthorized).not.toHaveBeenCalled();
    expect(JSON.stringify(client)).not.toContain(privacyToken);
  });

  it('sends currentPassword only on the current create contract and supports normal-session status recovery', async () => {
    const createResponse = {
      deletionRequestId: '00000000-0000-4000-8000-000000000088',
      status: 'PSEUDONYMIZATION_PENDING',
      requestedAt: '2026-08-26T09:00:00.000Z',
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
      replayed: false,
      privacyStatusToken: 'privacy-status-secret',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY',
    };
    const currentResponse = { deletionRequest: {
      deletionRequestId: createResponse.deletionRequestId,
      status: 'PROCESSING',
      requestedAt: createResponse.requestedAt,
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true,
    } };
    const responses = [mobileResponse(createResponse, '2', 202), mobileResponse(currentResponse)];
    const fetcher = jest.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responses.shift()!);
    const session = {
      currentAccessToken: jest.fn(() => 'normal-session-access'),
      accessTokenAfterUnauthorized: jest.fn(),
    };
    const client = new MobileApiClient(
      'https://api.neryth.test', session as never, fetcher as typeof fetch,
    );

    await expect(client.createDeletionRequest({
      protocolVersion: 2,
      schemaVersion: 1,
      confirmation: 'DELETE_MY_ACCOUNT',
      currentPassword: ' exact password ',
      reason: 'bounded reason',
    })).resolves.toEqual(createResponse);
    await expect(client.recoverCurrentDeletionRequest()).resolves.toEqual(currentResponse);

    const createInit = fetcher.mock.calls[0]?.[1];
    expect(JSON.parse(String(createInit?.body))).toEqual({
      protocolVersion: 2,
      schemaVersion: 1,
      confirmation: 'DELETE_MY_ACCOUNT',
      currentPassword: ' exact password ',
      reason: 'bounded reason',
    });
    const recoveryHeaders = new Headers(fetcher.mock.calls[1]?.[1]?.headers);
    expect(recoveryHeaders.get('authorization')).toBe('Bearer normal-session-access');
    expect(recoveryHeaders.get('x-neryth-mobile-protocol-version')).toBe('2');
    expect(session.accessTokenAfterUnauthorized).not.toHaveBeenCalled();
  });

  it('fails privacy status responses closed on wrong contract, malformed status or invalid credentials', async () => {
    const privacyToken = 'privacy-secret-never-leaked';
    const session = { currentAccessToken: jest.fn(), accessTokenAfterUnauthorized: jest.fn() };
    const validStatus = {
      deletionRequest: {
        deletionRequestId: '00000000-0000-4000-8000-000000000088',
        status: 'PROCESSING',
        requestedAt: '2026-08-26T09:00:00.000Z',
        pseudonymizationComplete: false,
        legalAuditReferencesPreserved: true,
      },
    };
    const responses = [
      mobileResponse(validStatus, '1'),
      mobileResponse({ deletionRequest: { ...validStatus.deletionRequest, status: 'UNKNOWN_PROVIDER_STATE' } }),
      mobileResponse({ error: { code: 'MOBILE_TOKEN_INVALID', message: 'Mobile token is invalid or expired' } }, '2', 401),
      mobileResponse({ error: { code: 'MOBILE_TOKEN_INVALID', message: `Rejected ${privacyToken}` } }, '2', 401),
    ];
    const client = new MobileApiClient(
      'https://api.neryth.test', session as never,
      jest.fn(async () => responses.shift()!) as typeof fetch,
    );

    await expect(client.currentDeletionRequest(privacyToken)).rejects.toBeInstanceOf(MobileProtocolError);
    await expect(client.currentDeletionRequest(privacyToken)).rejects.toBeInstanceOf(MobileProtocolError);
    const rejection = await client.currentDeletionRequest(privacyToken).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(Error);
    expect(JSON.stringify(rejection)).not.toContain(privacyToken);
    const hostileRejection = await client.currentDeletionRequest(privacyToken).catch((error: unknown) => error);
    expect(String(hostileRejection)).not.toContain(privacyToken);
    expect(session.currentAccessToken).not.toHaveBeenCalled();
    expect(session.accessTokenAfterUnauthorized).not.toHaveBeenCalled();
  });

  it('keeps the privacy status deadline active while response JSON hangs', async () => {
    jest.useFakeTimers();
    try {
      const response = {
        ok: true, status: 200, headers: contractHeaders(), json: () => new Promise<unknown>(() => undefined),
      } as unknown as Response;
      const client = new MobileApiClient(
        'https://api.neryth.test',
        { currentAccessToken: jest.fn(), accessTokenAfterUnauthorized: jest.fn() } as never,
        jest.fn(async () => response),
        5_000,
      );
      const request = client.currentDeletionRequest('privacy-secret');
      const rejection = expect(request).rejects.toBeInstanceOf(MobileTransportError);
      await jest.advanceTimersByTimeAsync(5_000);
      await rejection;
    } finally {
      jest.useRealTimers();
    }
  }, 1_000);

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
      ok: true, status: 200, headers: contractHeaders(), json: async () => pages.shift(),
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
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-neryth-mobile-contract-version')))
      .toEqual(['2', '2']);
  });

  it('ends My Work when a full re-served snapshot page does not advance the cursor', async () => {
    const change = {
      sequence: '1', changeId: '00000000-0000-4000-8000-000000000010',
      companyId: ids.companyId, facilityId: ids.facilityId, entityType: 'WorkOrder',
      entityId: '00000000-0000-4000-8000-000000000011', serverVersion: '1',
      tombstone: false, payload: {}, changedAt: '2026-08-05T00:00:00.000Z',
    };
    const pages = [
      { protocolVersion: 2, schemaVersion: 1, cursor: null, nextCursor: 'watermark', changes: [change] },
      { protocolVersion: 2, schemaVersion: 1, cursor: 'watermark', nextCursor: 'watermark', changes: [change] },
    ];
    const fetcher = jest.fn(async () => ({
      ok: true, status: 200, headers: contractHeaders(), json: async () => pages.shift(),
    } as unknown as Response));
    const session = { currentAccessToken: () => 'access-token', accessTokenAfterUnauthorized: jest.fn() };
    const client = new MobileApiClient('https://api.neryth.test', session as never, fetcher as typeof fetch, 15_000);
    expect((await client.myWork(ids.facilityId, null, 1)).hasMore).toBe(true);
    expect((await client.myWork(ids.facilityId, 'watermark', 1)).hasMore).toBe(false);
  });
});
