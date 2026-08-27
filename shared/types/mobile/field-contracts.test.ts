import { describe, expect, it } from 'vitest';

import {
  MobileAssetSearchQuerySchema,
  MobileContextualQrRequestSchema,
  MobileDeepLinkAuthorizationRequestSchema,
  MobileDeepLinkAuthorizationResponseSchema,
  MobileFieldRequestListResponseSchema,
  MobileFieldRequestCreateSchema,
  MobileInboxQuerySchema,
  MobileInboxResponseSchema,
  MobileMyWorkQuerySchema,
  MobileMyWorkSnapshotPayloadSchema,
  MobilePushPayloadSchema,
  MobileQrAuthorizationResponseSchema,
  MobileRealtimeAuthRefreshSchema,
  MobileRealtimeSubscriptionSchema,
  MobileSyncRecoveryCommandResponseSchema,
  MobileSyncRecoveryCommandSchema,
  MobileWorkOrderCommandSchema,
  MobileWorkOrderCommandResponseSchema,
  MobileWorkOrderDetailResponseSchema,
} from './index.js';

const FACILITY_ID = '44444444-4444-4444-8444-444444444444';
const RECORD_ID = '88888888-8888-4888-8888-888888888888';

describe('mobile field workflow contracts', () => {
  it('accepts bounded request, asset, QR, inbox, command and deep-link inputs', () => {
    expect(MobileFieldRequestCreateSchema.parse({
      protocolVersion: 2,
      schemaVersion: 1,
      requestId: RECORD_ID,
      facilityId: FACILITY_ID,
      title: 'Hydraulic leak',
      description: 'Leak observed below pump housing.',
      priority: 'HIGH',
      assetId: null,
    })).toMatchObject({ requestId: RECORD_ID, facilityId: FACILITY_ID });

    expect(MobileAssetSearchQuerySchema.parse({ facilityId: FACILITY_ID, query: 'pump', limit: '50' }))
      .toEqual({ facilityId: FACILITY_ID, query: 'pump', limit: 50 });
    expect(MobileContextualQrRequestSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      qrValue: `https://tenant.example/scan/part/${RECORD_ID}`,
    }).success).toBe(true);
    expect(MobileInboxQuerySchema.parse({ facilityId: FACILITY_ID, limit: '1' }).limit).toBe(1);
    expect(MobileSyncRecoveryCommandSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      operationId: RECORD_ID,
      action: 'CORRECT',
      expectedState: 'CONFLICT',
      expectedBaseVersion: '7',
      idempotencyKey: 'recovery-command-0001',
    }).success).toBe(true);
    expect(MobileMyWorkQuerySchema.parse({ facilityId: FACILITY_ID, limit: '50' }).limit).toBe(50);
    expect(MobileMyWorkSnapshotPayloadSchema.safeParse({
      snapshot: true,
      projection: 'ASSIGNED_WORK',
      companyId: '22222222-2222-4222-8222-222222222222',
      principalId: '33333333-3333-4333-8333-333333333333',
      facilityId: FACILITY_ID,
      workOrderId: RECORD_ID,
      baseVersion: '3',
      title: 'Inspect pump',
      assetName: 'Pump P-01',
      checklistItems: [],
      meteredPartId: RECORD_ID,
      expectedVersion: 4,
      updatedAt: '2026-08-05T09:00:00.000Z',
      authzVersion: 7,
    }).success).toBe(true);
    expect(MobileWorkOrderCommandSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      command: 'DEFER',
      expectedVersion: 3,
      reasonCode: 'WAITING_PART',
      note: 'Awaiting seal kit',
    }).success).toBe(true);
    expect(MobileDeepLinkAuthorizationRequestSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      target: 'WORK_ORDER',
      recordId: RECORD_ID,
    }).success).toBe(true);
  });

  it('rejects unknown authority assertions and invalid command shapes', () => {
    const request = {
      protocolVersion: 2,
      schemaVersion: 1,
      requestId: RECORD_ID,
      facilityId: FACILITY_ID,
      title: 'Hydraulic leak',
      description: 'Leak observed below pump housing.',
      priority: 'HIGH',
      assetId: null,
    };
    expect(MobileFieldRequestCreateSchema.safeParse({ ...request, companyId: 'client-authority' }).success).toBe(false);
    expect(MobileWorkOrderCommandSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      command: 'APPROVE',
      expectedVersion: 3,
      reasonCode: 'WAITING_PART',
    }).success).toBe(false);
    expect(MobileSyncRecoveryCommandSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      operationId: RECORD_ID,
      action: 'CORRECT',
      expectedState: 'CONFLICT',
      expectedBaseVersion: '7',
      idempotencyKey: 'recovery-command-0001',
      correctedPayload: { role: 'ADMIN' },
    }).success).toBe(false);
    expect(MobileDeepLinkAuthorizationRequestSchema.safeParse({
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      target: 'WORK_ORDER',
    }).success).toBe(false);
  });

  it('requires canonical idempotency and command-specific supervisor review payloads', () => {
    const review = {
      protocolVersion: 2,
      schemaVersion: 1,
      facilityId: FACILITY_ID,
      expectedVersion: 3,
      idempotencyKey: 'review-command-0001',
    };
    expect(MobileWorkOrderCommandSchema.safeParse({ ...review, command: 'APPROVE' }).success).toBe(true);
    expect(MobileWorkOrderCommandSchema.safeParse({
      ...review,
      command: 'REQUEST_CORRECTION',
      reviewComment: '  Evidence is incomplete.  ',
    })).toMatchObject({ success: true, data: { reviewComment: 'Evidence is incomplete.' } });

    for (const invalid of [
      { ...review, command: 'APPROVE', idempotencyKey: undefined },
      { ...review, command: 'APPROVE', idempotencyKey: 'short' },
      { ...review, command: 'APPROVE', idempotencyKey: 'review command unsafe' },
      { ...review, command: 'APPROVE', reviewComment: 'Not accepted for approval' },
      { ...review, command: 'REQUEST_CORRECTION' },
      { ...review, command: 'REQUEST_CORRECTION', reviewComment: '   ' },
    ]) {
      expect(MobileWorkOrderCommandSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('strictly binds review receipts to the request and command outcome', () => {
    const response = {
      review: {
        workOrderId: RECORD_ID,
        recordId: '99999999-9999-4999-8999-999999999999',
        command: 'APPROVE',
        status: 'APPROVED',
        expectedVersion: 3,
        reviewedAt: '2026-08-05T09:00:00.000Z',
      },
      replayed: false,
    };
    expect(MobileWorkOrderCommandResponseSchema.safeParse(response).success).toBe(true);
    expect(MobileWorkOrderCommandResponseSchema.safeParse({
      ...response,
      review: { ...response.review, command: 'APPROVE', status: 'REJECTED' },
    }).success).toBe(false);
    expect(MobileWorkOrderCommandResponseSchema.safeParse({
      ...response,
      review: { ...response.review, command: 'REQUEST_CORRECTION', status: 'APPROVED' },
    }).success).toBe(false);
    expect(MobileWorkOrderCommandResponseSchema.safeParse({ ...response, companyId: 'client-authority' }).success).toBe(false);
  });

  it('permits only opaque PII-free push payloads and strict realtime envelopes', () => {
    const payload = {
      protocolVersion: 2,
      eventId: '77777777-7777-4777-8777-777777777777',
      eventType: 'RECORD_CHANGED',
      deepLinkHint: { target: 'WORK_ORDER', recordId: RECORD_ID },
    };
    expect(MobilePushPayloadSchema.parse(payload)).toEqual(payload);

    for (const poison of [
      { personName: 'Crew Member' },
      { facilityName: 'Engine Room' },
      { defect: 'Hydraulic leak' },
      { cost: 12.5 },
      { message: 'Pump maintenance is overdue' },
    ]) {
      expect(MobilePushPayloadSchema.safeParse({ ...payload, ...poison }).success).toBe(false);
    }

    expect(MobileRealtimeAuthRefreshSchema.safeParse({ accessToken: 'x'.repeat(32) }).success).toBe(true);
    expect(MobileRealtimeSubscriptionSchema.safeParse({
      facilityId: FACILITY_ID,
      topic: 'WORK_ORDER',
      recordId: RECORD_ID,
    }).success).toBe(true);
    expect(MobileRealtimeSubscriptionSchema.safeParse({
      facilityId: FACILITY_ID,
      topic: 'WORK_ORDER',
      recordId: RECORD_ID,
      role: 'ADMIN',
    }).success).toBe(false);
  });

  it('strictly validates field response envelopes and rejects authority-shaped extras', () => {
    expect(MobileFieldRequestListResponseSchema.safeParse({ requests: [{
      id: RECORD_ID,
      title: 'Hydraulic leak',
      description: null,
      priority: 'HIGH',
      status: 'OPEN',
      assetId: null,
      assetName: null,
      version: 1,
      createdAt: '2026-08-05T09:00:00.000Z',
      updatedAt: '2026-08-05T09:00:00.000Z',
    }] }).success).toBe(true);
    expect(MobileFieldRequestListResponseSchema.safeParse({ requests: [], companyId: 'client-authority' }).success).toBe(false);
    expect(MobileInboxResponseSchema.safeParse({ items: [{
      kind: 'SYNC_ATTENTION',
      recordId: RECORD_ID,
      entityType: 'WorkOrder',
      entityId: RECORD_ID,
      state: 'CONFLICT',
      baseVersion: '7',
      errorCode: 'WORK_ORDER_STATE_CONFLICT',
      retryAt: null,
      updatedAt: '2026-08-05T09:00:00.000Z',
      allowedActions: ['CORRECT', 'OMIT'],
    }] }).success).toBe(true);
    expect(MobileInboxResponseSchema.safeParse({ items: [{
      kind: 'SYNC_ATTENTION',
      recordId: RECORD_ID,
      entityType: 'WorkOrder',
      entityId: RECORD_ID,
      state: 'RETRYABLE',
      baseVersion: '7',
      errorCode: null,
      retryAt: '2026-08-05T09:05:00.000Z',
      updatedAt: '2026-08-05T09:00:00.000Z',
      allowedActions: ['RETRY', 'DEFER'],
    }] }).success).toBe(true);
    expect(MobileInboxResponseSchema.safeParse({ items: [{
      kind: 'SYNC_ATTENTION',
      recordId: RECORD_ID,
      entityType: 'WorkOrder',
      entityId: RECORD_ID,
      state: 'RETRYABLE',
      baseVersion: '7',
      errorCode: null,
      updatedAt: '2026-08-05T09:00:00.000Z',
      allowedActions: ['RETRY', 'DEFER'],
    }] }).success).toBe(false);
    expect(MobileSyncRecoveryCommandResponseSchema.safeParse({
      operationId: RECORD_ID,
      action: 'CORRECT',
      outcome: 'CORRECTION_REQUIRED',
      state: 'CONFLICT',
      baseVersion: '7',
      availableAt: '2026-08-05T09:00:00.000Z',
      processedAt: '2026-08-05T09:00:00.000Z',
      terminal: false,
      replayed: false,
    }).success).toBe(true);
    expect(MobileQrAuthorizationResponseSchema.safeParse({
      target: 'ASSET', recordId: RECORD_ID, displayName: 'Pump P-01', authorized: true,
    }).success).toBe(true);
    expect(MobileDeepLinkAuthorizationResponseSchema.safeParse({ authorized: true, path: 'https://evil.example' }).success).toBe(false);
    expect(MobileWorkOrderDetailResponseSchema.safeParse({ workOrder: {}, timer: null, inventoryItems: [] }).success).toBe(false);
  });
});
