import { describe, expect, it } from 'vitest';

import {
  CanonicalApiErrorSchema,
  FacilityCapabilityManifestSchema,
  MOBILE_MAX_PAYLOAD_BYTES,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentInitRequestSchema,
  MobileAttachmentState,
  MobileChangePageSchema,
  MobileOperationEnvelopeSchema,
  MobileOperationState,
  MobileOperationResultSchema,
  MobilePrincipalSnapshotSchema,
  MobilePushPlatform,
  MobilePushRegistrationSchema,
  MobileSyncBatchRequestSchema,
  OfflineAuthorizationLeaseSchema,
} from './index.js';

const IDS = {
  batchId: '11111111-1111-4111-8111-111111111111',
  companyId: '22222222-2222-4222-8222-222222222222',
  principalId: '33333333-3333-4333-8333-333333333333',
  facilityId: '44444444-4444-4444-8444-444444444444',
  deviceId: '55555555-5555-4555-8555-555555555555',
  leaseId: '66666666-6666-4666-8666-666666666666',
  opId: '77777777-7777-4777-8777-777777777777',
};

const SHA256 = 'a'.repeat(64);
const TIMESTAMP = '2026-08-04T12:30:45.123Z';
const CANONICAL_ED25519_SIGNATURE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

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
