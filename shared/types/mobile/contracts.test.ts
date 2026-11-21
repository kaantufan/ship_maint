import { describe, expect, it } from 'vitest';

import {
  CanonicalApiErrorSchema,
  FacilityCapabilityManifestSchema,
  MOBILE_CURRENT_CONTRACT_VERSION,
  MOBILE_CURRENT_PROTOCOL_VERSION,
  MOBILE_MAX_PAYLOAD_BYTES,
  MOBILE_MINIMUM_CONTRACT_VERSION,
  MOBILE_MINIMUM_PROTOCOL_VERSION,
  MOBILE_SCHEMA_VERSION,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentCompleteResponseSchema,
  MobileAttachmentInitRequestSchema,
  MobileAttachmentInitResponseSchema,
  MobileAttachmentState,
  MobileAttachmentResponseStateSchema,
  MobileAssetListResponseSchema,
  MobileAccountAccessModeSchema,
  MobileAccountAccessRevisionSchema,
  MobileAccountAccessSchema,
  MobileAccountAccessStateSchema,
  MobileBootstrapResponseSchema,
  MobileBootstrapV2ResponseSchema,
  MobileChallengeResponseSchema,
  MobileDeviceListResponseSchema,
  MobileChangePageSchema,
  MobileDeviceRegistrationResponseSchema,
  MobileDeviceRevocationResponseSchema,
  MobileDeletionRequestCreateResponseSchema,
  MobileFieldRequestListResponseSchema,
  MobileInboxResponseSchema,
  MobileLeaseResponseSchema,
  MobileLeaseV2ResponseSchema,
  MobileLoginResponseSchema,
  MobileLoginV2ResponseSchema,
  MobilePrivacyLoginResponseSchema,
  MobileMeResponseSchema,
  MobileMeV2ResponseSchema,
  MobileOperationEnvelopeSchema,
  MobileOperationState,
  MobileOperationResultSchema,
  MobilePrincipalSnapshotSchema,
  MobilePushPlatform,
  MobilePushRegistrationSchema,
  MobileRefreshResponseSchema,
  MobileRefreshV2ResponseSchema,
  MobileRealtimeRevocationCauseSchema,
  MobileRealtimeRevocationEnvelopeSchema,
  MobileTokenResponseSchema,
  MobileSyncBatchReceiptResponseSchema,
  MobileSyncBatchRequestSchema,
  MobileWorkspaceResponseSchema,
  OfflineAuthorizationLeaseSchema,
} from './index.js';

const IDS = {
  batchId: '11111111-1111-4111-8111-111111111111',
  companyId: '22222222-2222-4222-8222-222222222222',
  principalId: '33333333-3333-4333-8333-333333333333',
  facilityId: '44444444-4444-4444-8444-444444444444',
  facilityId2: '44444444-4444-4444-8444-444444444445',
  deviceId: '55555555-5555-4555-8555-555555555555',
  deviceId2: '55555555-5555-4555-8555-555555555556',
  leaseId: '66666666-6666-4666-8666-666666666666',
  leaseId2: '66666666-6666-4666-8666-666666666667',
  opId: '77777777-7777-4777-8777-777777777777',
};

const SHA256 = 'a'.repeat(64);
const ACCOUNT_ACCESS_REVISION = 'b'.repeat(64);
const TIMESTAMP = '2026-08-04T12:30:45.123Z';
const CANONICAL_ED25519_SIGNATURE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const AUTHORITY_GRAPH_MISMATCH = 'Mobile authority graph is inconsistent';

function expectAuthorityGraphFailure(
  result: ReturnType<typeof MobileMeV2ResponseSchema.safeParse>
    | ReturnType<typeof MobileBootstrapV2ResponseSchema.safeParse>,
) {
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(result.error.issues).toHaveLength(1);
  expect(result.error.issues[0]).toMatchObject({
    code: 'custom',
    message: AUTHORITY_GRAPH_MISMATCH,
    path: [],
  });
}

describe('mobile wire protocol authority', () => {
  it('exports one immutable current, drain-only minimum, and schema version authority', () => {
    expect(MOBILE_CURRENT_PROTOCOL_VERSION).toBe(2);
    expect(MOBILE_MINIMUM_PROTOCOL_VERSION).toBe(1);
    expect(MOBILE_CURRENT_PROTOCOL_VERSION - MOBILE_MINIMUM_PROTOCOL_VERSION).toBe(1);
    expect(MOBILE_SCHEMA_VERSION).toBe(1);
  });
});

describe('mobile privacy recovery contract', () => {
  it('requires a complete restricted status credential on every accepted deletion receipt', () => {
    const base = {
      deletionRequestId: IDS.opId,
      status: 'PSEUDONYMIZATION_PENDING' as const,
      requestedAt: TIMESTAMP,
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true as const,
      replayed: false,
    };
    const credentials = {
      privacyStatusToken: 'opaque-privacy-token',
      tokenType: 'Bearer' as const,
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY' as const,
    };
    expect(MobileDeletionRequestCreateResponseSchema.safeParse({ ...base, ...credentials }).success).toBe(true);
    expect(MobileDeletionRequestCreateResponseSchema.safeParse(base).success).toBe(false);
    for (const key of Object.keys(credentials) as Array<keyof typeof credentials>) {
      const partial: Partial<typeof credentials> = { ...credentials };
      delete partial[key];
      expect(MobileDeletionRequestCreateResponseSchema.safeParse({ ...base, ...partial }).success).toBe(false);
    }
  });
});

describe('mobile login contract negotiation', () => {
  it('publishes an independent two-version login contract window', () => {
    expect(MOBILE_MINIMUM_CONTRACT_VERSION).toBe(1);
    expect(MOBILE_CURRENT_CONTRACT_VERSION).toBe(2);
  });

  it('keeps legacy login exact while accepting only strict discriminated v2 outcomes', () => {
    const session = {
      accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer' as const,
      expiresInSeconds: 900,
      deviceId: '00000000-0000-4000-8000-000000000003',
      deviceSessionId: '00000000-0000-4000-8000-000000000004',
      integrityVerification: 'METADATA_ONLY' as const,
    };
    const accountAccess = {
      state: 'ACTIVE' as const, mode: 'FULL' as const,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null }, checkoutEnabled: false as const,
    };
    const readOnlyAccess = {
      ...accountAccess,
      state: 'READ_ONLY_GRACE' as const,
      mode: 'READ_ONLY' as const,
      dates: { ...accountAccess.dates, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' },
    };
    const blockedAccess = { ...accountAccess, state: 'SUSPENDED' as const, mode: 'BLOCKED' as const };
    const privacy = {
      privacyStatusToken: 'privacy', tokenType: 'Bearer' as const,
      expiresInSeconds: 900, access: 'PRIVACY_STATUS_ONLY' as const,
    };

    expect(MobileLoginResponseSchema.safeParse(session).success).toBe(true);
    expect(MobileLoginResponseSchema.safeParse({ ...session, outcome: 'SESSION' }).success).toBe(false);
    expect(MobileLoginResponseSchema.safeParse({ ...session, accountAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION }).success).toBe(false);
    expect(MobilePrivacyLoginResponseSchema.safeParse(privacy).success).toBe(true);
    expect(MobilePrivacyLoginResponseSchema.safeParse({
      ...privacy, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(false);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'SESSION', accountAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION, ...session,
    }).success).toBe(true);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'SESSION', accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION, ...session,
    }).success).toBe(true);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'RESTRICTED', accountAccess: blockedAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(true);
    expect(MobileLoginV2ResponseSchema.safeParse({ outcome: 'PRIVACY_ONLY', ...privacy }).success).toBe(true);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'SESSION', accountAccess, ...session,
    }).success).toBe(false);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'SESSION', accountAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION.toUpperCase(), ...session,
    }).success).toBe(false);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'SESSION', accountAccess, accountAccessRevision: 'b'.repeat(63), ...session,
    }).success).toBe(false);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'RESTRICTED', accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(false);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'RESTRICTED', accountAccess: blockedAccess,
    }).success).toBe(false);
    expect(MobileLoginV2ResponseSchema.safeParse({
      outcome: 'PRIVACY_ONLY', ...privacy, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(false);

    for (const leaked of [
      { outcome: 'RESTRICTED', accountAccess: blockedAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION, company: {} },
      { outcome: 'RESTRICTED', accountAccess: blockedAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION, reason: 'billing' },
      { outcome: 'PRIVACY_ONLY', ...privacy, accountAccess },
      { outcome: 'SESSION', accountAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION, ...session, provider: 'PADDLE' },
    ]) expect(MobileLoginV2ResponseSchema.safeParse(leaked).success).toBe(false);
  });
});

describe('mobile account access contract', () => {
  const dates = {
    trialStartedAt: '2026-08-01T00:00:00.000Z',
    trialEndsAt: '2026-08-31T00:00:00.000Z',
    readOnlyEndsAt: null,
  };
  const support = { email: 'support@neryth.com', url: 'https://app.neryth.com/support' };

  it('exports the exact state and mode vocabulary', () => {
    expect(MobileAccountAccessStateSchema.options).toStrictEqual([
      'ACTIVE',
      'TRIAL',
      'READ_ONLY_GRACE',
      'EMAIL_UNVERIFIED',
      'PENDING_ADMIN_APPROVAL',
      'TRIAL_ENDED',
      'SUSPENDED',
      'USER_INACTIVE',
    ]);
    expect(MobileAccountAccessModeSchema.options).toStrictEqual(['FULL', 'READ_ONLY', 'BLOCKED']);
    expect(MobileAccountAccessRevisionSchema.safeParse(ACCOUNT_ACCESS_REVISION).success).toBe(true);
    expect(MobileAccountAccessRevisionSchema.safeParse(ACCOUNT_ACCESS_REVISION.toUpperCase()).success).toBe(false);
    expect(MobileAccountAccessRevisionSchema.safeParse('b'.repeat(63)).success).toBe(false);
    expect(MobileAccountAccessRevisionSchema.safeParse(`${ACCOUNT_ACCESS_REVISION}b`).success).toBe(false);
    expect(MobileAccountAccessRevisionSchema.safeParse(`${ACCOUNT_ACCESS_REVISION}\n`).success).toBe(false);
  });

  it.each([
    ['ACTIVE', 'FULL'],
    ['TRIAL', 'FULL'],
    ['READ_ONLY_GRACE', 'READ_ONLY'],
    ['EMAIL_UNVERIFIED', 'BLOCKED'],
    ['PENDING_ADMIN_APPROVAL', 'BLOCKED'],
    ['TRIAL_ENDED', 'BLOCKED'],
    ['SUSPENDED', 'BLOCKED'],
    ['USER_INACTIVE', 'BLOCKED'],
  ] as const)('accepts only coherent %s/%s access outcomes', (state, mode) => {
    const outcomeDates = state === 'READ_ONLY_GRACE'
      ? { ...dates, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' }
      : dates;
    const outcome = { state, mode, dates: outcomeDates, support, checkoutEnabled: false };
    expect(MobileAccountAccessSchema.safeParse(outcome).success).toBe(true);
    for (const otherMode of MobileAccountAccessModeSchema.options.filter((candidate) => candidate !== mode)) {
      expect(MobileAccountAccessSchema.safeParse({ ...outcome, mode: otherMode }).success).toBe(false);
    }
  });

  it('requires normalized safe support, RFC3339 dates, disabled checkout, and no extra fields', () => {
    const valid = {
      state: 'ACTIVE',
      mode: 'FULL',
      dates,
      support,
      checkoutEnabled: false,
    };
    expect(MobileAccountAccessSchema.safeParse(valid).success).toBe(true);
    expect(MobileAccountAccessSchema.safeParse({ ...valid, support: { ...support, email: ' Support@Neryth.com ' } }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({ ...valid, support: { ...support, url: 'javascript:alert(1)' } }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({ ...valid, dates: { ...dates, trialEndsAt: '2026-08-31' } }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({ ...valid, checkoutEnabled: true }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({ ...valid, price: '$99' }).success).toBe(false);
  });

  it('requires the dates implied by trial and read-only states', () => {
    const trial = {
      state: 'TRIAL', mode: 'FULL', dates, support, checkoutEnabled: false,
    };
    expect(MobileAccountAccessSchema.safeParse({
      ...trial,
      dates: { ...dates, trialStartedAt: null },
    }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({
      ...trial,
      dates: { ...dates, trialEndsAt: null },
    }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({
      ...trial,
      state: 'READ_ONLY_GRACE',
      mode: 'READ_ONLY',
      dates: { ...dates, readOnlyEndsAt: null },
    }).success).toBe(false);
  });

  it.each([
    ['ACTIVE', 'FULL'],
    ['READ_ONLY_GRACE', 'READ_ONLY'],
    ['SUSPENDED', 'BLOCKED'],
  ] as const)('enforces global trial-date parity and ordering for %s', (state, mode) => {
    const base = {
      state,
      mode,
      dates: {
        trialStartedAt: '2026-08-01T00:00:00.000Z',
        trialEndsAt: '2026-08-31T00:00:00.000Z',
        readOnlyEndsAt: state === 'READ_ONLY_GRACE' ? '2026-09-07T00:00:00.000Z' : null,
      },
      support,
      checkoutEnabled: false,
    };
    expect(MobileAccountAccessSchema.safeParse({
      ...base,
      dates: { ...base.dates, trialStartedAt: null },
    }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({
      ...base,
      dates: { ...base.dates, trialEndsAt: null },
    }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({
      ...base,
      dates: { ...base.dates, trialEndsAt: base.dates.trialStartedAt },
    }).success).toBe(false);
    expect(MobileAccountAccessSchema.safeParse({
      ...base,
      dates: {
        ...base.dates,
        trialStartedAt: '2026-09-01T00:00:00.000Z',
        trialEndsAt: '2026-08-31T00:00:00.000Z',
      },
    }).success).toBe(false);
  });
});

function operation(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 1,
    schemaVersion: 1,
    opId: IDS.opId,
    batchId: IDS.batchId,
    deviceId: IDS.deviceId,
    principalId: IDS.principalId,
    companyId: IDS.companyId,
    facilityId: IDS.facilityId,
    authzVersion: 1,
    operationType: 'WORK_ORDER_START',
    entityType: 'workOrder',
    entityId: '88888888-8888-4888-8888-888888888888',
    baseVersion: null,
    clientTimestamp: TIMESTAMP,
    payloadHash: SHA256,
    dependencyIds: [],
    idempotencyKey: 'mobile-op-77777777',
    deviceSignature: CANONICAL_ED25519_SIGNATURE,
    payload: { workOrderId: '88888888-8888-4888-8888-888888888888' },
    state: MobileOperationState.QUEUED,
    ...overrides,
  };
}

function batch(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 1,
    schemaVersion: 1,
    batchId: IDS.batchId,
    deviceId: IDS.deviceId,
    principalId: IDS.principalId,
    companyId: IDS.companyId,
    facilityId: IDS.facilityId,
    authzVersion: 1,
    offlineLeaseToken: 'lease.v1.opaque-signed-token',
    clientTimestamp: TIMESTAMP,
    operations: [operation()],
    ...overrides,
  };
}

function payloadWithExactUtf8ByteLength(byteLength: number) {
  const objectOverhead = new TextEncoder().encode('{"text":""}').byteLength;
  return { text: 'a'.repeat(byteLength - objectOverhead) };
}

describe('mobile runtime contracts', () => {
  it('exports strict public-auth and device response boundaries', () => {
    expect(MobileWorkspaceResponseSchema.safeParse({
      workspaceToken: 'opaque-workspace-token',
      expiresInSeconds: 300,
      next: 'CHALLENGE',
    }).success).toBe(true);
    expect(MobileChallengeResponseSchema.safeParse({
      challenge: 'opaque-challenge',
      challengeToken: 'opaque-challenge-token',
      expiresInSeconds: 120,
      integrityVerification: 'METADATA_ONLY',
    }).success).toBe(true);
    const login = {
      accessToken: 'opaque-access-token',
      refreshToken: 'opaque-refresh-token',
      tokenType: 'Bearer',
      expiresInSeconds: 900,
      deviceId: IDS.deviceId,
      deviceSessionId: IDS.leaseId,
      integrityVerification: 'METADATA_ONLY',
    };
    expect(MobileLoginResponseSchema.safeParse(login).success).toBe(true);
    expect(MobileRefreshResponseSchema.safeParse({
      accessToken: login.accessToken,
      refreshToken: login.refreshToken,
      tokenType: login.tokenType,
      expiresInSeconds: login.expiresInSeconds,
    }).success).toBe(true);
    expect(MobileTokenResponseSchema.safeParse({
      accessToken: login.accessToken,
      refreshToken: login.refreshToken,
      tokenType: login.tokenType,
      expiresInSeconds: login.expiresInSeconds,
    }).success).toBe(true);
    expect(MobileLoginResponseSchema.safeParse({ ...login, role: 'ADMIN' }).success).toBe(false);
    expect(MobileDeviceRegistrationResponseSchema.safeParse({ deviceId: IDS.deviceId, status: 'ACTIVE' }).success).toBe(true);
    expect(MobileDeviceRevocationResponseSchema.safeParse({ revoked: true }).success).toBe(true);
    expect(MobileDeviceRevocationResponseSchema.safeParse({ revoked: false }).success).toBe(false);
    const deviceList = {
      devices: [{
        deviceId: IDS.deviceId,
        deviceName: 'Bridge iPad',
        platform: 'IOS',
        osVersion: '18.0',
        appVersion: null,
        registeredAt: TIMESTAMP,
        lastSeenAt: TIMESTAMP,
        isCurrent: true,
        status: 'ACTIVE',
      }],
    };
    expect(MobileDeviceListResponseSchema.safeParse(deviceList).success).toBe(true);
    expect(MobileDeviceListResponseSchema.safeParse({
      ...deviceList,
      devices: [{ ...deviceList.devices[0], installationId: IDS.deviceId2 }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      ...deviceList,
      devices: [{ ...deviceList.devices[0], publicKey: 'secret' }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      ...deviceList,
      devices: [{ ...deviceList.devices[0], refreshTokenHash: SHA256 }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      ...deviceList,
      devices: [{ ...deviceList.devices[0], riskLevel: 'TRUSTED' }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      ...deviceList,
      devices: [{ ...deviceList.devices[0], osVersion: 'x'.repeat(81) }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      ...deviceList,
      devices: [{ ...deviceList.devices[0], platform: 'WEB' }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({ ...deviceList, internalCursor: 'secret' }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({ devices: [] }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      devices: [deviceList.devices[0], { ...deviceList.devices[0], isCurrent: false }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      devices: [deviceList.devices[0], {
        ...deviceList.devices[0],
        deviceId: IDS.deviceId2,
        isCurrent: true,
      }],
    }).success).toBe(false);
    expect(MobileDeviceListResponseSchema.safeParse({
      devices: Array.from({ length: 51 }, (_, index) => ({
        ...deviceList.devices[0],
        deviceId: `55555555-5555-4555-8555-${String(index).padStart(12, '0')}`,
        isCurrent: index === 0,
      })),
    }).success).toBe(false);
  });

  it('exports a strict typed realtime revocation envelope without backend reason leakage', () => {
    for (const cause of [
      'DEVICE_REVOKED',
      'AUTHORIZATION_CHANGED',
      'TOKEN_EXPIRED',
      'SESSION_REVOKED',
    ] as const) {
      expect(MobileRealtimeRevocationCauseSchema.safeParse(cause).success).toBe(true);
      expect(MobileRealtimeRevocationEnvelopeSchema.safeParse({ cause }).success).toBe(true);
    }
    expect(MobileRealtimeRevocationCauseSchema.safeParse('authorization-changed').success).toBe(false);
    expect(MobileRealtimeRevocationEnvelopeSchema.safeParse({
      cause: 'DEVICE_REVOKED',
      reason: 'database-row-was-revoked-by-admin',
    }).success).toBe(false);
    expect(MobileRealtimeRevocationEnvelopeSchema.safeParse({
      cause: 'SESSION_REVOKED',
      refreshTokenHash: SHA256,
    }).success).toBe(false);
  });

  it('rejects top-level and nested PII keys from strict field response contracts', () => {
    const requestList = {
      requests: [{
        id: IDS.opId,
        title: 'Hydraulic leak',
        description: null,
        priority: 'HIGH',
        status: 'OPEN',
        assetId: null,
        assetName: null,
        version: 1,
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
      }],
    };
    const assetList = {
      assets: [{
        id: IDS.opId,
        name: 'Main engine',
        partNumber: null,
        criticality: 'HIGH',
        runningHoursEnabled: true,
        currentRunningHours: 1200,
        version: 1,
        updatedAt: TIMESTAMP,
        system: { id: IDS.facilityId, name: 'Propulsion' },
      }],
    };
    const inbox = {
      items: [{
        kind: 'WORK_ORDER',
        recordId: IDS.opId,
        title: 'Inspect pump',
        state: 'OPEN',
        priority: 'HIGH',
        updatedAt: TIMESTAMP,
        allowedActions: ['OPEN'],
      }],
    };
    for (const [schema, value, topLevel, nested] of [
      [MobileFieldRequestListResponseSchema, requestList, { email: 'crew@example.test' }, { reporterPhone: '+905551112233' }],
      [MobileAssetListResponseSchema, assetList, { phone: '+905551112233' }, { custodianEmail: 'crew@example.test' }],
      [MobileInboxResponseSchema, inbox, { principalEmail: 'crew@example.test' }, { assigneePhone: '+905551112233' }],
    ] as const) {
      expect(schema.safeParse(value).success).toBe(true);
      expect(schema.safeParse({ ...value, ...topLevel }).success).toBe(false);
      const collectionKey = Object.keys(value)[0] as keyof typeof value;
      const collection = value[collectionKey] as ReadonlyArray<Record<string, unknown>>;
      expect(schema.safeParse({
        ...value,
        [collectionKey]: [{ ...collection[0], ...nested }],
      }).success).toBe(false);
    }
    expect(MobileAssetListResponseSchema.safeParse({
      ...assetList,
      assets: [{
        ...assetList.assets[0],
        system: { ...assetList.assets[0].system, contactEmail: 'chief@example.test' },
      }],
    }).success).toBe(false);
  });

  it('exports strict me, bootstrap, lease, attachment and batch receipt responses', () => {
    const entityId = '88888888-8888-4888-8888-888888888888';
    const principal = {
      protocolVersion: 2, schemaVersion: 1, companyId: IDS.companyId, principalId: IDS.principalId,
      email: 'tech@neryth.example', displayName: 'Tech One', role: 'TECHNICIAN',
      assignedFacilityIds: [IDS.facilityId], authzVersion: 7, issuedAt: TIMESTAMP,
    };
    const manifest = {
      protocolVersion: 2, schemaVersion: 1, companyId: IDS.companyId, facilityId: IDS.facilityId,
      sector: 'MARITIME', capabilities: { WORK_ORDERS_READ: true }, terminology: { asset: 'Equipment' },
      authzVersion: 7, issuedAt: TIMESTAMP,
    };
    const me = {
      principal,
      facilities: [{ id: IDS.facilityId, name: 'Vessel A', manifest }],
      authorizationRevision: 'fingerprint',
      protocolSupport: { current: 2, minimum: 1, supported: [1, 2] },
      killSwitches: {
        mobileAccessDisabled: false, offlineWritesDisabled: false, pushRegistrationDisabled: false,
        pushDeliveryDisabled: false, fieldOperationsDisabled: false, realtimeDisabled: false,
      },
      deliveryReadiness: { pushProviderVerified: false, integrityProviderVerified: false },
      offlineLeasePolicy: { defaultDays: 7, maximumDays: 30, requiresCurrentAuthorization: true },
    };
    const lease = {
      protocolVersion: 2, schemaVersion: 1, leaseId: IDS.leaseId, companyId: IDS.companyId,
      principalId: IDS.principalId, facilityId: IDS.facilityId, deviceId: IDS.deviceId,
      authzVersion: 7, issuedAt: TIMESTAMP, expiresAt: '2026-08-06T12:30:45.123Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    };
    const leaseResponse = { lease, leaseToken: 'signed-lease', authorizationRevision: 'fingerprint' };
    const fullAccess = {
      state: 'ACTIVE' as const, mode: 'FULL' as const,
      dates: { trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null },
      support: { email: null, url: null }, checkoutEnabled: false as const,
    };
    const readOnlyAccess = {
      ...fullAccess,
      state: 'READ_ONLY_GRACE' as const,
      mode: 'READ_ONLY' as const,
      dates: { ...fullAccess.dates, readOnlyEndsAt: '2026-09-07T00:00:00.000Z' },
    };
    const trialAccess = {
      ...fullAccess,
      state: 'TRIAL' as const,
      dates: {
        trialStartedAt: '2026-08-01T00:00:00.000Z',
        trialEndsAt: '2026-08-31T00:00:00.000Z',
        readOnlyEndsAt: null,
      },
    };
    expect(MobileMeResponseSchema.safeParse(me).success).toBe(true);
    expect(MobileMeResponseSchema.parse({
      ...me,
      facilities: [{ ...me.facilities[0], name: ' Vessel A ' }],
    }).facilities[0]?.name).toBe(' Vessel A ');
    expect(MobileLeaseResponseSchema.safeParse(leaseResponse).success).toBe(true);
    expect(MobileBootstrapResponseSchema.safeParse({ ...me, leases: [leaseResponse] }).success).toBe(true);
    expect(MobileMeResponseSchema.safeParse({ ...me, leases: [] }).success).toBe(false);

    const refresh = {
      accessToken: 'access', refreshToken: 'refresh', tokenType: 'Bearer' as const, expiresInSeconds: 900,
    };
    const meV2 = { ...me, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION };
    const leaseV2 = { ...leaseResponse, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION };
    const facility2 = {
      id: IDS.facilityId2,
      name: 'Vessel B',
      manifest: { ...manifest, facilityId: IDS.facilityId2 },
    };
    const twoFacilityMeV2 = {
      ...meV2,
      principal: { ...principal, assignedFacilityIds: [IDS.facilityId2, IDS.facilityId] },
      facilities: [me.facilities[0], facility2],
    };
    const leaseV2ForFacility2 = {
      ...leaseV2,
      lease: { ...lease, leaseId: IDS.leaseId2, facilityId: IDS.facilityId2 },
    };
    expect(MobileRefreshV2ResponseSchema.safeParse({
      ...refresh, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(true);
    expect(MobileRefreshV2ResponseSchema.safeParse({
      ...refresh, accountAccess: readOnlyAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(true);
    expect(MobileRefreshV2ResponseSchema.safeParse({
      ...refresh, accountAccess: fullAccess,
    }).success).toBe(false);
    expect(MobileRefreshV2ResponseSchema.safeParse({
      ...refresh, accountAccess: { ...fullAccess, state: 'SUSPENDED', mode: 'BLOCKED' },
      accountAccessRevision: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(false);
    expect(MobileMeV2ResponseSchema.safeParse(meV2).success).toBe(true);
    expect(MobileMeV2ResponseSchema.safeParse(twoFacilityMeV2).success).toBe(true);
    expect(MobileMeV2ResponseSchema.safeParse({ ...me, accountAccess: fullAccess }).success).toBe(false);
    expect(MobileLeaseV2ResponseSchema.safeParse(leaseV2).success).toBe(true);
    expect(MobileLeaseV2ResponseSchema.safeParse({ ...leaseResponse, accountAccess: fullAccess }).success).toBe(false);
    expect(MobileBootstrapV2ResponseSchema.safeParse({ ...meV2, leases: [leaseV2] }).success).toBe(true);
    expect(MobileBootstrapV2ResponseSchema.safeParse({
      ...twoFacilityMeV2,
      leases: [leaseV2, leaseV2ForFacility2],
    }).success).toBe(true);
    expect(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      accountAccess: readOnlyAccess,
      leases: [],
    }).success).toBe(true);
    expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      accountAccess: readOnlyAccess,
      leases: [leaseV2],
    }));
    expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      leases: [{ ...leaseV2, accountAccessRevision: 'c'.repeat(64) }],
    }));
    expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      leases: [{ ...leaseV2, authorizationRevision: 'different-authz' }],
    }));
    expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      leases: [{ ...leaseV2, accountAccess: trialAccess }],
    }));
    expect(MobileMeV2ResponseSchema.safeParse({ ...meV2, accountAccessRevision: 'B'.repeat(64) }).success).toBe(false);
    expect(MobileMeV2ResponseSchema.safeParse({
      ...meV2,
      accountAccessRevisionCopy: ACCOUNT_ACCESS_REVISION,
    }).success).toBe(false);
    expect(MobileLeaseV2ResponseSchema.safeParse({
      ...leaseV2,
      accountAccess: readOnlyAccess,
    }).success).toBe(false);

    for (const incoherentMe of [
      {
        ...meV2,
        principal: { ...principal, assignedFacilityIds: [IDS.facilityId2] },
        facilities: [{ ...me.facilities[0], id: IDS.facilityId2 }],
      },
      {
        ...meV2,
        facilities: [{
          ...me.facilities[0],
          manifest: { ...manifest, companyId: '22222222-2222-4222-8222-222222222223' },
        }],
      },
      {
        ...meV2,
        facilities: [{ ...me.facilities[0], manifest: { ...manifest, authzVersion: 8 } }],
      },
      {
        ...meV2,
        facilities: [{ ...me.facilities[0], manifest: { ...manifest, protocolVersion: 1 } }],
      },
      {
        ...meV2,
        facilities: [{ ...me.facilities[0], manifest: { ...manifest, schemaVersion: 2 } }],
      },
      {
        ...meV2,
        principal: { ...principal, assignedFacilityIds: [IDS.facilityId, IDS.facilityId2] },
      },
      { ...meV2, facilities: [me.facilities[0], facility2] },
      { ...meV2, facilities: [me.facilities[0], me.facilities[0]] },
    ]) expectAuthorityGraphFailure(MobileMeV2ResponseSchema.safeParse(incoherentMe));

    for (const incoherentLease of [
      { ...leaseV2, lease: { ...lease, companyId: '22222222-2222-4222-8222-222222222223' } },
      { ...leaseV2, lease: { ...lease, principalId: '33333333-3333-4333-8333-333333333334' } },
      { ...leaseV2, lease: { ...lease, authzVersion: 8 } },
      { ...leaseV2, lease: { ...lease, facilityId: IDS.facilityId2 } },
      { ...leaseV2, lease: { ...lease, protocolVersion: 1 } },
      { ...leaseV2, lease: { ...lease, schemaVersion: 2 } },
    ]) expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      leases: [incoherentLease],
    }));

    expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...twoFacilityMeV2,
      leases: [
        leaseV2,
        { ...leaseV2ForFacility2, lease: { ...leaseV2ForFacility2.lease, deviceId: IDS.deviceId2 } },
      ],
    }));
    expectAuthorityGraphFailure(MobileBootstrapV2ResponseSchema.safeParse({
      ...meV2,
      facilities: [{ ...me.facilities[0], manifest: { ...manifest, authzVersion: 8 } }],
      leases: [{ ...leaseV2, lease: { ...lease, authzVersion: 8 } }],
    }));

    for (const legacyAdditive of [
      MobileRefreshResponseSchema.safeParse({ ...refresh, accountAccess: fullAccess, accountAccessRevision: ACCOUNT_ACCESS_REVISION }),
      MobileMeResponseSchema.safeParse(meV2),
      MobileLeaseResponseSchema.safeParse(leaseV2),
      MobileBootstrapResponseSchema.safeParse({ ...meV2, leases: [] }),
    ]) expect(legacyAdditive.success).toBe(false);

    const descriptor = {
      protocolVersion: 2, schemaVersion: 1, attachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      companyId: IDS.companyId, facilityId: IDS.facilityId, entityType: 'WorkOrder', entityId,
      fileName: 'evidence.jpg', evidenceKind: 'PHOTO', mimeType: 'image/jpeg', byteSize: 12, sha256: SHA256,
      state: MobileAttachmentState.STAGED, createdAt: TIMESTAMP,
    };
    expect(MobileAttachmentInitResponseSchema.safeParse({
      descriptor,
      multipartIntent: {
        uploadId: 'opaque-upload-id', expiresAt: '2026-08-05T10:30:00.000Z',
        parts: [{ partNumber: 1, byteStart: 0, byteEndExclusive: 12, byteLength: 12, url: 'https://storage.neryth.test/part', headers: { 'content-type': 'image/jpeg' } }],
      },
      initializationStatus: 'READY', retryable: false,
    }).success).toBe(true);
    expect(MobileAttachmentInitResponseSchema.safeParse({
      descriptor,
      multipartIntent: { uploadId: 'opaque', expiresAt: TIMESTAMP, parts: [{ partNumber: 1, url: 'http://storage.test/part' }] },
      initializationStatus: 'READY', retryable: false,
    }).success).toBe(false);
    // An empty v2 manifest must be a parse failure, never a thrown TypeError.
    const emptyManifest = MobileAttachmentInitResponseSchema.safeParse({
      descriptor,
      multipartIntent: { uploadId: 'opaque-upload-id', expiresAt: '2026-08-05T10:30:00.000Z', parts: [] },
      initializationStatus: 'READY', retryable: false,
    });
    expect(emptyManifest.success).toBe(false);
    expect(emptyManifest.error?.issues.some((issue) => issue.path.join('.') === 'multipartIntent.parts')).toBe(true);

    expect(MobileSyncBatchReceiptResponseSchema.safeParse({
      protocolVersion: 2, schemaVersion: 1, batchId: IDS.batchId, status: 'ACCEPTED', replayed: false,
      operations: [{
        protocolVersion: 2, schemaVersion: 1, opId: IDS.opId,
        state: MobileOperationState.ACCEPTED, processedAt: TIMESTAMP,
      }],
    }).success).toBe(true);
    expect(MobileSyncBatchReceiptResponseSchema.parse({
      protocolVersion: 2, schemaVersion: 1, batchId: IDS.batchId, status: ' ACCEPTED ', operations: [],
    }).status).toBe(' ACCEPTED ');
    expect(MobileSyncBatchReceiptResponseSchema.safeParse({
      protocolVersion: 2, schemaVersion: 1, batchId: IDS.batchId, status: 'ACCEPTED',
      operations: [{ hostile: true }],
    }).success).toBe(false);
  });

  it('exports the exact strict attachment completion response with coherent availability and scanner state', () => {
    const attachmentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect(MobileAttachmentResponseStateSchema.options).toStrictEqual(Object.values(MobileAttachmentState));
    expect(MobileAttachmentCompleteResponseSchema.safeParse({
      attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true,
    }).success).toBe(true);
    expect(MobileAttachmentCompleteResponseSchema.safeParse({
      attachmentId, state: 'PENDING_SCAN', scannerStatus: 'UNAVAILABLE', available: false,
    }).success).toBe(true);
    expect(MobileAttachmentCompleteResponseSchema.safeParse({
      attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: false,
    }).success).toBe(false);
    expect(MobileAttachmentCompleteResponseSchema.safeParse({
      attachmentId, state: 'AVAILABLE', scannerStatus: 'PENDING', available: true,
    }).success).toBe(false);
    expect(MobileAttachmentCompleteResponseSchema.safeParse({
      attachmentId, state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true, storageKey: 'server-secret',
    }).success).toBe(false);
  });

  it('round-trips all bootstrap, result, attachment, change, and push contracts', () => {
    expect(MobilePrincipalSnapshotSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      companyId: IDS.companyId,
      principalId: IDS.principalId,
      email: 'tech@neryth.example',
      displayName: 'Tech One',
      role: 'TECHNICIAN',
      assignedFacilityIds: [IDS.facilityId],
      authzVersion: 1,
      issuedAt: TIMESTAMP,
    }).success).toBe(true);
    expect(FacilityCapabilityManifestSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      companyId: IDS.companyId,
      facilityId: IDS.facilityId,
      sector: 'MARITIME',
      capabilities: { workOrders: true },
      terminology: { workOrder: 'Work order' },
      authzVersion: 1,
      issuedAt: TIMESTAMP,
    }).success).toBe(true);
    expect(OfflineAuthorizationLeaseSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      leaseId: IDS.leaseId,
      companyId: IDS.companyId,
      principalId: IDS.principalId,
      facilityId: IDS.facilityId,
      deviceId: IDS.deviceId,
      authzVersion: 1,
      issuedAt: TIMESTAMP,
      expiresAt: '2026-08-05T12:30:45.123Z',
      allowedOperationTypes: ['WORK_ORDER_START'],
    }).success).toBe(true);
    expect(MobileOperationResultSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      opId: IDS.opId,
      state: MobileOperationState.APPLIED,
      receiptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      serverVersion: '42',
      processedAt: TIMESTAMP,
    }).success).toBe(true);
    expect(MobileChangePageSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      cursor: null,
      nextCursor: 'opaque-next-cursor',
      changes: [{
        sequence: '1',
        changeId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        companyId: IDS.companyId,
        facilityId: IDS.facilityId,
        entityType: 'workOrder',
        entityId: '88888888-8888-4888-8888-888888888888',
        serverVersion: '42',
        tombstone: false,
        payload: { status: 'IN_PROGRESS' },
        changedAt: TIMESTAMP,
      }],
    }).success).toBe(true);
    expect(MobileAttachmentDescriptorSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      attachmentId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      companyId: IDS.companyId,
      facilityId: IDS.facilityId,
      entityType: 'workOrder',
      entityId: '88888888-8888-4888-8888-888888888888',
      fileName: 'evidence.jpg',
      mimeType: 'image/jpeg',
      byteSize: 1,
      sha256: SHA256,
      state: MobileAttachmentState.STAGED,
      createdAt: TIMESTAMP,
    }).success).toBe(true);
    expect(MobilePushRegistrationSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      deviceId: IDS.deviceId,
      platform: MobilePushPlatform.APNS,
      token: 'opaque-device-token',
      registeredAt: TIMESTAMP,
    }).success).toBe(true);
  });

  it('round-trips a valid operation and exact batch boundaries', () => {
    expect(MobileOperationEnvelopeSchema.parse(operation())).toMatchObject(operation());

    const fiftyOperations = Array.from({ length: 50 }, (_, index) => operation({
      opId: `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
      idempotencyKey: `mobile-op-${index}`,
    }));

    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: fiftyOperations })).success).toBe(true);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [...fiftyOperations, operation({
      opId: '99999999-9999-4999-8999-999999999999',
      idempotencyKey: 'mobile-op-50',
    })] })).success).toBe(false);

    const firstPayload = payloadWithExactUtf8ByteLength(Math.floor(MOBILE_MAX_PAYLOAD_BYTES / 2));
    const secondPayload = payloadWithExactUtf8ByteLength(MOBILE_MAX_PAYLOAD_BYTES - Math.floor(MOBILE_MAX_PAYLOAD_BYTES / 2));
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [
      operation({ payload: firstPayload }),
      operation({
        opId: '99999999-9999-4999-8999-999999999999',
        idempotencyKey: 'mobile-op-exact-batch-byte-limit',
        payload: secondPayload,
      }),
    ] })).success).toBe(true);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [
      operation({ payload: firstPayload }),
      operation({
        opId: '99999999-9999-4999-8999-999999999999',
        idempotencyKey: 'mobile-op-over-batch-byte-limit',
        payload: payloadWithExactUtf8ByteLength(MOBILE_MAX_PAYLOAD_BYTES - Math.floor(MOBILE_MAX_PAYLOAD_BYTES / 2) + 1),
      }),
    ] })).success).toBe(false);
  });

  it('rejects duplicate and cyclic dependencies', () => {
    const first = operation();
    const second = operation({
      opId: '88888888-8888-4888-8888-888888888888',
      idempotencyKey: 'mobile-op-88888888',
      dependencyIds: [IDS.opId],
    });

    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [first, first] })).success).toBe(false);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [
      { ...first, dependencyIds: [second.opId] },
      second,
    ] })).success).toBe(false);
  });

  it('enforces hashes, timestamps, strict envelopes, and UTF-8 payload bounds', () => {
    const exactPayloadText = payloadWithExactUtf8ByteLength(MOBILE_MAX_PAYLOAD_BYTES).text;

    expect(MobileOperationEnvelopeSchema.safeParse(operation({ payload: { text: exactPayloadText } })).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ payloadHash: 'not-a-sha' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ clientTimestamp: '08/04/2026' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ clientTimestamp: '2026-02-31T12:30:45Z' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ protocolVersion: 0 })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ idempotencyKey: '   ' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ dependencyIds: [''] })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ state: 'SENT' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ facilityId: 'not-a-uuid' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ unexpected: true })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ payload: { text: `${exactPayloadText}a` } })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ payload: { text: '€'.repeat(349_526) } })).success).toBe(false);
  });

  it('accepts only the canonical API error shape', () => {
    expect(CanonicalApiErrorSchema.safeParse({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input' },
    }).success).toBe(true);
    expect(CanonicalApiErrorSchema.safeParse({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid input', extra: true },
    }).success).toBe(false);
    expect(CanonicalApiErrorSchema.safeParse({
      error: { code: 'validation-error', message: 'Invalid input' },
    }).success).toBe(false);
  });

  it('enforces a positive, safe attachment byte size without imposing the sync payload limit on files', () => {
    const attachment = {
      protocolVersion: 1,
      schemaVersion: 1,
      attachmentId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      companyId: IDS.companyId,
      facilityId: IDS.facilityId,
      entityType: 'workOrder',
      entityId: '88888888-8888-4888-8888-888888888888',
      fileName: 'evidence.jpg',
      mimeType: 'image/jpeg',
      sha256: SHA256,
      state: MobileAttachmentState.STAGED,
      createdAt: TIMESTAMP,
    };

    expect(MobileAttachmentDescriptorSchema.safeParse({ ...attachment, byteSize: MOBILE_MAX_PAYLOAD_BYTES + 1 }).success).toBe(true);
    expect(MobileAttachmentDescriptorSchema.safeParse({ ...attachment, byteSize: 0 }).success).toBe(false);
  });

  it('requires immutable client evidence identity for protocol-v2 attachment initialization', () => {
    const baseRequest = {
      protocolVersion: 2,
      schemaVersion: 1,
      evidenceKind: 'PHOTO',
      facilityId: IDS.facilityId,
      entityType: 'WorkOrder',
      entityId: '88888888-8888-4888-8888-888888888888',
      fileName: 'evidence.jpg',
      mimeType: 'image/jpeg',
      byteSize: 1,
      sha256: SHA256,
    };

    expect(MobileAttachmentInitRequestSchema.safeParse(baseRequest).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({
      ...baseRequest,
      clientEvidenceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      idempotencyKey: 'evidence-upload-00000001',
    }).success).toBe(true);
    expect(MobileAttachmentInitRequestSchema.safeParse({
      ...baseRequest,
      clientEvidenceId: 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC',
      idempotencyKey: 'evidence-upload-00000001',
    }).success).toBe(false);

    for (const [evidenceKind, mimeType] of [
      ['PHOTO', 'image/jpeg'],
      ['SIGNATURE', 'image/png'],
      ['FILE', 'application/pdf'],
    ] as const) {
      expect(MobileAttachmentInitRequestSchema.safeParse({
        ...baseRequest, evidenceKind, mimeType,
        clientEvidenceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        idempotencyKey: 'evidence-upload-00000001',
      }).success).toBe(true);
    }
    expect(MobileAttachmentInitRequestSchema.safeParse({
      ...baseRequest, evidenceKind: 'SIGNATURE', mimeType: 'image/jpeg',
      clientEvidenceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      idempotencyKey: 'evidence-upload-00000001',
    }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({
      ...baseRequest, evidenceKind: 'FILE', mimeType: 'video/mp4',
      clientEvidenceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      idempotencyKey: 'evidence-upload-00000001',
    }).success).toBe(false);
  });

  it('keeps the v1 attachment shape exact and validates v2 multipart ranges end to end', () => {
    const legacyDescriptor = {
      protocolVersion: 1, schemaVersion: 1,
      attachmentId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      companyId: IDS.companyId, facilityId: IDS.facilityId,
      entityType: 'WorkOrder', entityId: '88888888-8888-4888-8888-888888888888',
      fileName: 'legacy.mp4', mimeType: 'video/mp4', byteSize: 10, sha256: SHA256,
      state: MobileAttachmentState.STAGED, createdAt: TIMESTAMP,
    };
    expect(MobileAttachmentDescriptorSchema.safeParse(legacyDescriptor).success).toBe(true);
    expect(MobileAttachmentDescriptorSchema.safeParse({ ...legacyDescriptor, evidenceKind: 'FILE' }).success).toBe(false);
    const legacyResponse = {
      descriptor: legacyDescriptor,
      multipartIntent: {
        uploadId: 'legacy-upload', expiresAt: '2026-08-05T10:30:00.000Z',
        parts: [{ partNumber: 1, url: 'https://storage.neryth.test/legacy' }],
      },
      initializationStatus: 'READY', retryable: false,
    };
    expect(MobileAttachmentInitResponseSchema.safeParse(legacyResponse).success).toBe(true);
    expect(MobileAttachmentInitResponseSchema.safeParse({
      ...legacyResponse,
      descriptor: { ...legacyDescriptor, evidenceKind: 'FILE' },
    }).success).toBe(false);
    expect(MobileAttachmentInitResponseSchema.safeParse({
      ...legacyResponse,
      multipartIntent: {
        ...legacyResponse.multipartIntent,
        parts: [{
          ...legacyResponse.multipartIntent.parts[0],
          byteStart: 0, byteEndExclusive: 10, byteLength: 10,
        }],
      },
    }).success).toBe(false);

    const response = {
      descriptor: { ...legacyDescriptor, protocolVersion: 2, fileName: 'proof.pdf', evidenceKind: 'FILE', mimeType: 'application/pdf', byteSize: 5_242_881 },
      multipartIntent: {
        uploadId: 'opaque-upload', expiresAt: '2026-08-05T10:30:00.000Z',
        parts: [
          { partNumber: 1, byteStart: 0, byteEndExclusive: 5_242_880, byteLength: 5_242_880, url: 'https://storage.neryth.test/one' },
          { partNumber: 2, byteStart: 5_242_880, byteEndExclusive: 5_242_881, byteLength: 1, url: 'https://storage.neryth.test/two' },
        ],
      },
      initializationStatus: 'READY', retryable: false,
    };
    expect(MobileAttachmentInitResponseSchema.safeParse(response).success).toBe(true);
    for (const parts of [
      [response.multipartIntent.parts[1], response.multipartIntent.parts[0]],
      [response.multipartIntent.parts[0], { ...response.multipartIntent.parts[1], byteStart: 5_242_879 }],
      [response.multipartIntent.parts[0], { ...response.multipartIntent.parts[1], byteEndExclusive: 5_242_882, byteLength: 2 }],
      [response.multipartIntent.parts[0], response.multipartIntent.parts[0]],
    ]) {
      expect(MobileAttachmentInitResponseSchema.safeParse({
        ...response, multipartIntent: { ...response.multipartIntent, parts },
      }).success).toBe(false);
    }
  });

  it('allows more than 50 entries for non-batch collections', () => {
    const facilityIds = Array.from({ length: 51 }, (_, index) => `44444444-4444-4444-8444-${String(index).padStart(12, '0')}`);
    const operationTypes = Array.from({ length: 51 }, (_, index) => `OPERATION_${index}`);
    const changes = Array.from({ length: 51 }, (_, index) => ({
      sequence: String(index + 1),
      changeId: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, '0')}`,
      companyId: IDS.companyId,
      facilityId: IDS.facilityId,
      entityType: 'workOrder',
      entityId: '88888888-8888-4888-8888-888888888888',
      serverVersion: String(index + 1),
      tombstone: false,
      payload: { status: 'IN_PROGRESS' },
      changedAt: TIMESTAMP,
    }));

    expect(MobilePrincipalSnapshotSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      companyId: IDS.companyId,
      principalId: IDS.principalId,
      email: 'tech@neryth.example',
      displayName: 'Tech One',
      role: 'TECHNICIAN',
      assignedFacilityIds: facilityIds,
      authzVersion: 1,
      issuedAt: TIMESTAMP,
    }).success).toBe(true);
    expect(OfflineAuthorizationLeaseSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      leaseId: IDS.leaseId,
      companyId: IDS.companyId,
      principalId: IDS.principalId,
      facilityId: IDS.facilityId,
      deviceId: IDS.deviceId,
      authzVersion: 1,
      issuedAt: TIMESTAMP,
      expiresAt: '2026-08-05T12:30:45.123Z',
      allowedOperationTypes: operationTypes,
    }).success).toBe(true);
    expect(MobileChangePageSchema.safeParse({
      protocolVersion: 1,
      schemaVersion: 1,
      cursor: null,
      nextCursor: 'opaque-next-cursor',
      changes,
    }).success).toBe(true);
  });

  it('keeps the N-1 strict change-page wire free of newly invented fields', () => {
    const nMinusOne = {
      protocolVersion: 1,
      schemaVersion: 1,
      cursor: null,
      nextCursor: 'opaque-next-cursor',
      changes: [],
    };
    expect(MobileChangePageSchema.safeParse(nMinusOne).success).toBe(true);
    expect(MobileChangePageSchema.safeParse({ ...nMinusOne, hasMore: false }).success).toBe(false);
  });
});
