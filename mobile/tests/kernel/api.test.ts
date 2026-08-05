import { MobileApiClient, MobileProtocolError, parseBootstrapResponse, parseMobileMeResponse } from '@/api/client';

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
});
