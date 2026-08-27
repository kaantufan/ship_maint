import { describe, expect, it } from 'vitest';

import {
  MOBILE_MAX_BATCH_OPERATIONS,
  MOBILE_MAX_OFFLINE_LEASE_TOKEN_LENGTH,
  MOBILE_MAX_SIGNATURE_LENGTH,
  MobileAttachmentCompleteRequestSchema,
  MobileAttachmentInitRequestSchema,
  MobileAttachmentState,
  MobileChangeEventSchema,
  MobileDeletionRequestCreateSchema,
  MobileDeletionRequestCreateResponseSchema,
  MobileDeletionRequestCurrentResponseSchema,
  MobileDeletionRequestQuerySchema,
  MobileOperationEnvelopeSchema,
  MobileOperationState,
  MobileSyncBatchRequestSchema,
  MobileSyncBatchStatusRequestSchema,
  MobileSyncChangesRequestSchema,
  mobileExpectedEntityType,
} from './index.js';

const IDS = {
  attachmentId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  batchId: '11111111-1111-4111-8111-111111111111',
  companyId: '22222222-2222-4222-8222-222222222222',
  principalId: '33333333-3333-4333-8333-333333333333',
  facilityId: '44444444-4444-4444-8444-444444444444',
  deviceId: '55555555-5555-4555-8555-555555555555',
  opId: '77777777-7777-4777-8777-777777777777',
  entityId: '88888888-8888-4888-8888-888888888888',
};

const TIMESTAMP = '2026-08-05T09:30:00.000Z';
const SHA256 = 'a'.repeat(64);
// Canonical unpadded base64url encoding of a deterministic 64-byte Ed25519 fixture.
const SIGNATURE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function operation(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    opId: IDS.opId,
    batchId: IDS.batchId,
    deviceId: IDS.deviceId,
    principalId: IDS.principalId,
    companyId: IDS.companyId,
    facilityId: IDS.facilityId,
    authzVersion: 7,
    operationType: 'WORK_ORDER_START',
    entityType: 'workOrder',
    entityId: IDS.entityId,
    baseVersion: null,
    clientTimestamp: TIMESTAMP,
    payloadHash: SHA256,
    dependencyIds: [],
    idempotencyKey: 'mobile-op-77777777',
    deviceSignature: SIGNATURE,
    payload: { workOrderId: IDS.entityId },
    state: MobileOperationState.QUEUED,
    ...overrides,
  };
}

function batch(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 2,
    schemaVersion: 1,
    batchId: IDS.batchId,
    deviceId: IDS.deviceId,
    principalId: IDS.principalId,
    companyId: IDS.companyId,
    facilityId: IDS.facilityId,
    authzVersion: 7,
    offlineLeaseToken: 'lease.v1.opaque-signed-token',
    clientTimestamp: TIMESTAMP,
    operations: [operation()],
    ...overrides,
  };
}

describe('mobile Task 4 request contracts', () => {
  it('exports the authoritative operation entity mapping and fails closed for unknown operations', () => {
    expect([
      'WORK_ORDER_START',
      'WORK_ORDER_PAUSE',
      'WORK_ORDER_COMPLETION_SUBMIT',
      'CHECKLIST_ITEM_CAS',
      'MEASUREMENT_APPEND',
      'COMMENT_APPEND',
      'TIME_ENTRY_APPEND',
      'EVIDENCE_DESCRIPTOR_APPEND',
      'INVENTORY_CONSUMPTION_APPEND',
    ].map((operationType) => [operationType, mobileExpectedEntityType(operationType)])).toStrictEqual([
      ['WORK_ORDER_START', 'WorkOrder'],
      ['WORK_ORDER_PAUSE', 'WorkOrder'],
      ['WORK_ORDER_COMPLETION_SUBMIT', 'WorkOrder'],
      ['CHECKLIST_ITEM_CAS', 'WorkOrderChecklist'],
      ['MEASUREMENT_APPEND', 'Part'],
      ['COMMENT_APPEND', 'WorkOrder'],
      ['TIME_ENTRY_APPEND', 'WorkOrder'],
      ['EVIDENCE_DESCRIPTOR_APPEND', 'WorkOrder'],
      ['INVENTORY_CONSUMPTION_APPEND', 'WorkOrder'],
    ]);
    expect(mobileExpectedEntityType('WORK_ORDER_APPROVE')).toBeNull();
    expect(mobileExpectedEntityType('__proto__')).toBeNull();
  });

  it('accepts only the exact queued operation ingress envelope', () => {
    expect(MobileOperationEnvelopeSchema.safeParse(operation()).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({
      baseVersion: 'v'.repeat(256),
      deviceSignature: 'a'.repeat(MOBILE_MAX_SIGNATURE_LENGTH),
    })).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({
      deviceSignature: 'YWJjZGVmZ2hpamtsbW5vcA==',
    })).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({
      deviceSignature: 'YWJjZGVmZ2hpamtsbW5vcHE=',
    })).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({
      deviceSignature: '////////////////',
    })).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ state: MobileOperationState.ACCEPTED })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse({ ...operation(), dependsOn: [] }).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: '' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: 'not a base64 signature' })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: 'a'.repeat(17) })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: `${'a'.repeat(16)}===` })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: `${'a'.repeat(16)}=` })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: `${'a'.repeat(16)}+_` })).success).toBe(false);
    for (const nonCanonicalSignature of [
      'AAAAAAAAAAAAAB==',
      `${'A'.repeat(85)}B`,
      'b'.repeat(86),
    ]) {
      expect(() => MobileOperationEnvelopeSchema.safeParse(operation({
        deviceSignature: nonCanonicalSignature,
      }))).not.toThrow();
      expect(MobileOperationEnvelopeSchema.safeParse(operation({
        deviceSignature: nonCanonicalSignature,
      })).success).toBe(false);
    }
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ deviceSignature: 'a'.repeat(MOBILE_MAX_SIGNATURE_LENGTH + 1) })).success).toBe(false);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({ baseVersion: 'v'.repeat(257) })).success).toBe(false);
  });

  it('binds a correction successor to the original operation inside the signed strict envelope', () => {
    const originalOperationId = '99999999-9999-4999-8999-999999999999';
    expect(MobileOperationEnvelopeSchema.safeParse(operation({
      correctionForOperationId: originalOperationId,
    })).success).toBe(true);
    expect(MobileOperationEnvelopeSchema.safeParse(operation({
      correctionForOperationId: 'not-a-uuid',
    })).success).toBe(false);
  });

  it('requires exact outer/operation scope and batch consistency', () => {
    expect(MobileSyncBatchRequestSchema.safeParse(batch()).success).toBe(true);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({
      offlineLeaseToken: 'x'.repeat(MOBILE_MAX_OFFLINE_LEASE_TOKEN_LENGTH),
    })).success).toBe(true);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ unexpected: true })).success).toBe(false);

    for (const field of ['batchId', 'deviceId', 'principalId', 'companyId', 'facilityId'] as const) {
      expect(MobileSyncBatchRequestSchema.safeParse(batch({
        operations: [operation({ [field]: '99999999-9999-4999-8999-999999999999' })],
      })).success).toBe(false);
    }
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [operation({ authzVersion: 8 })] })).success).toBe(false);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [operation({ protocolVersion: 1 })] })).success).toBe(false);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [operation({ schemaVersion: 2 })] })).success).toBe(false);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ offlineLeaseToken: '' })).success).toBe(false);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ offlineLeaseToken: 'x'.repeat(MOBILE_MAX_OFFLINE_LEASE_TOKEN_LENGTH + 1) })).success).toBe(false);
  });

  it('retains exact batch count, dependency, and payload limits with dependencyIds', () => {
    const fifty = Array.from({ length: MOBILE_MAX_BATCH_OPERATIONS }, (_, index) => operation({
      opId: `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
      idempotencyKey: `mobile-operation-${index}`,
    }));
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: fifty })).success).toBe(true);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [...fifty, operation({
      opId: '99999999-9999-4999-8999-999999999999',
      idempotencyKey: 'mobile-operation-51',
    })] })).success).toBe(false);

    const secondId = '99999999-9999-4999-8999-999999999999';
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [
      operation({ dependencyIds: [secondId] }),
      operation({ opId: secondId, idempotencyKey: 'second', dependencyIds: [IDS.opId] }),
    ] })).success).toBe(false);
    expect(MobileSyncBatchRequestSchema.safeParse(batch({ operations: [
      operation({ dependencyIds: ['99999999-9999-4999-8999-999999999998'] }),
    ] })).success).toBe(false);
  });

  it('keeps change sequence as a positive PostgreSQL BIGINT decimal string', () => {
    const change = {
      sequence: '9007199254740993',
      changeId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      companyId: IDS.companyId,
      facilityId: IDS.facilityId,
      entityType: 'workOrder',
      entityId: IDS.entityId,
      serverVersion: '42',
      tombstone: false,
      payload: { status: 'IN_PROGRESS' },
      changedAt: TIMESTAMP,
    };

    expect(MobileChangeEventSchema.safeParse(change).success).toBe(true);
    expect(MobileChangeEventSchema.safeParse({ ...change, sequence: 9_007_199_254_740_993 }).success).toBe(false);
    expect(MobileChangeEventSchema.safeParse({ ...change, sequence: '0' }).success).toBe(false);
    expect(MobileChangeEventSchema.safeParse({ ...change, sequence: '9223372036854775808' }).success).toBe(false);
    for (const malformedSequence of ['abc', '1x']) {
      expect(() => MobileChangeEventSchema.safeParse({ ...change, sequence: malformedSequence })).not.toThrow();
      expect(MobileChangeEventSchema.safeParse({ ...change, sequence: malformedSequence }).success).toBe(false);
    }
  });

  it('validates strict sync status and changes request inputs', () => {
    expect(MobileSyncBatchStatusRequestSchema.safeParse({ batchId: IDS.batchId }).success).toBe(true);
    expect(MobileSyncBatchStatusRequestSchema.safeParse({ batchId: IDS.batchId, companyId: IDS.companyId }).success).toBe(false);
    expect(MobileSyncChangesRequestSchema.safeParse({ cursor: 'v1.opaque.signed', limit: '100' }).success).toBe(true);
    expect(MobileSyncChangesRequestSchema.safeParse({ cursor: '', limit: 0 }).success).toBe(false);
    expect(MobileSyncChangesRequestSchema.safeParse({ cursor: 'invalid cursor' }).success).toBe(false);
    expect(MobileSyncChangesRequestSchema.safeParse({ cursor: 'x'.repeat(4_097) }).success).toBe(false);
    expect(MobileSyncChangesRequestSchema.safeParse({ facilityId: IDS.facilityId }).success).toBe(false);
  });

  it('validates attachment init and ordered multipart completion without client trust fields', () => {
    const initRequest = {
      protocolVersion: 2,
      schemaVersion: 1,
      clientEvidenceId: IDS.attachmentId,
      idempotencyKey: 'evidence-upload-77777777',
      facilityId: IDS.facilityId,
      entityType: 'workOrder',
      entityId: IDS.entityId,
      fileName: 'evidence.jpg',
      evidenceKind: 'PHOTO',
      mimeType: 'image/jpeg',
      byteSize: 4_194_304,
      sha256: SHA256,
    };
    expect(MobileAttachmentInitRequestSchema.safeParse(initRequest).success).toBe(true);
    expect(MobileAttachmentInitRequestSchema.safeParse({ ...initRequest, url: 'https://attacker.example/file' }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({ ...initRequest, scannerStatus: 'CLEAN' }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({ ...initRequest, clientEvidenceId: undefined }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({ ...initRequest, clientEvidenceId: IDS.attachmentId.toUpperCase() }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({ ...initRequest, idempotencyKey: undefined }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({ ...initRequest, idempotencyKey: 'not canonical' }).success).toBe(false);
    expect(MobileAttachmentInitRequestSchema.safeParse({
      ...initRequest,
      protocolVersion: 1,
      clientEvidenceId: undefined,
      idempotencyKey: undefined,
      evidenceKind: undefined,
    }).success).toBe(true);

    const completeRequest = {
      attachmentId: IDS.attachmentId,
      uploadId: 'opaque-multipart-upload-id',
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
      ],
    };
    expect(MobileAttachmentCompleteRequestSchema.safeParse(completeRequest).success).toBe(true);
    expect(MobileAttachmentCompleteRequestSchema.safeParse({ ...completeRequest, parts: [completeRequest.parts[1], completeRequest.parts[0]] }).success).toBe(false);
    expect(MobileAttachmentCompleteRequestSchema.safeParse({ ...completeRequest, parts: [completeRequest.parts[0], completeRequest.parts[0]] }).success).toBe(false);
    expect(MobileAttachmentCompleteRequestSchema.safeParse({ ...completeRequest, scannerStatus: 'CLEAN' }).success).toBe(false);
    expect(MobileAttachmentCompleteRequestSchema.safeParse({ ...completeRequest, url: 'https://attacker.example/file' }).success).toBe(false);
  });

  it('requires explicit deletion confirmation and a scope-free current query', () => {
    expect(MobileDeletionRequestCreateSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      confirmation: 'DELETE_MY_ACCOUNT',
      currentPassword: 'current-password',
      reason: 'No longer needed',
    }).success).toBe(true);
    expect(MobileDeletionRequestCreateSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      confirmation: 'DELETE',
      currentPassword: 'current-password',
    }).success).toBe(false);
    expect(MobileDeletionRequestCreateSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      confirmation: 'DELETE_MY_ACCOUNT',
    }).success).toBe(false);
    expect(MobileDeletionRequestCreateSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      confirmation: 'DELETE_MY_ACCOUNT',
      currentPassword: 'x'.repeat(1_025),
    }).success).toBe(false);
    expect(MobileDeletionRequestQuerySchema.safeParse({}).success).toBe(true);
    expect(MobileDeletionRequestQuerySchema.safeParse({ principalId: IDS.principalId }).success).toBe(false);
  });

  it('requires the privacy status credential response bundle to be all-or-none', () => {
    const base = {
      deletionRequestId: IDS.opId,
      status: 'PSEUDONYMIZATION_PENDING' as const,
      requestedAt: TIMESTAMP,
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true as const,
      replayed: false,
    };
    const credentials = {
      privacyStatusToken: 'opaque-privacy-status-token',
      tokenType: 'Bearer' as const,
      expiresInSeconds: 900,
      access: 'PRIVACY_STATUS_ONLY' as const,
    };
    expect(MobileDeletionRequestCreateResponseSchema.safeParse(base).success).toBe(false);
    expect(MobileDeletionRequestCreateResponseSchema.safeParse({ ...base, ...credentials }).success).toBe(true);
    for (const key of Object.keys(credentials) as Array<keyof typeof credentials>) {
      const partial: Partial<typeof credentials> = { ...credentials };
      delete partial[key];
      expect(MobileDeletionRequestCreateResponseSchema.safeParse({ ...base, ...partial }).success).toBe(false);
    }
  });

  it('accepts only authoritative deletion lifecycle states on the current-status boundary', () => {
    const base = {
      deletionRequestId: IDS.opId,
      requestedAt: TIMESTAMP,
      pseudonymizationComplete: false,
      legalAuditReferencesPreserved: true as const,
    };
    for (const status of ['PSEUDONYMIZATION_PENDING', 'PROCESSING', 'COMPLETED', 'REJECTED']) {
      expect(MobileDeletionRequestCurrentResponseSchema.safeParse({
        deletionRequest: {
          ...base,
          status,
          pseudonymizationComplete: status === 'COMPLETED',
        },
      }).success).toBe(true);
    }
    expect(MobileDeletionRequestCurrentResponseSchema.safeParse({
      deletionRequest: { ...base, status: 'ADMIN_OVERRIDE_COMPLETE' },
    }).success).toBe(false);
    expect(MobileDeletionRequestCurrentResponseSchema.safeParse({
      deletionRequest: { ...base, status: 'PROCESSING', rawProviderReceipt: 'secret' },
    }).success).toBe(false);
  });

  it('exposes honest attachment states', () => {
    expect(MobileAttachmentState.PENDING_SCAN).toBe('PENDING_SCAN');
    expect(MobileAttachmentState.QUARANTINED).toBe('QUARANTINED');
  });
});
