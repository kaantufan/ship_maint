import type { SqlDatabase } from '@/db/types';
import { sealQueuedWorkForSync, type WorkSubmissionContext } from '@/features/work-execution/coordinator';
import { startDraft, type WorkExecutionDraft } from '@/features/work-execution/types';
import { parseAttachmentCompletionReceipt } from '@/evidence/upload';
import { sealQueuedBatch } from '@/sync/journal';

// Observe the coordinator's immutable signing input; persistence/signing have their own integration tests.
jest.mock('@/sync/journal', () => ({ sealQueuedBatch: jest.fn() }));
jest.mock('@/features/work-execution/repository', () => ({ persistWorkDraft: jest.fn() }));
const seal = jest.mocked(sealQueuedBatch);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { companyId: id(1), principalId: id(2), authzVersion: 3, facilityId: id(4), localId: id(5), workOrderId: id(6) };
const receipt = parseAttachmentCompletionReceipt({ attachmentId: id(9), state: 'AVAILABLE', scannerStatus: 'CLEAN', available: true });
function fixture(workVersion = 7, meterVersion = 4) {
  const started = startDraft({ ...scope, baseVersion: String(workVersion), meteredPartId: id(7), meterExpectedVersion: meterVersion,
    checklistItems: [], title: 'Work', assetName: 'Meter', updatedAt: '2026-09-08T00:00:00.000Z' }, '2026-09-08T00:00:00.000Z');
  const evidence = { ...scope, localId: id(8), clientEvidenceId: id(8), idempotencyKey: id(8), opaqueFileName: `${id(8)}.bin`,
    mimeType: 'image/jpeg' as const, plaintextSha256: 'a'.repeat(64), plaintextByteSize: 100, ciphertextByteSize: 128,
    state: 'READY' as const, createdAt: '2026-09-08T00:00:00.000Z' };
  const draft: WorkExecutionDraft = { ...started, meter: { ...started.meter!, value: '101' }, evidenceItems: [evidence],
    status: 'PENDING_EVIDENCE', activeSegmentStartedAt: null, submissionStage: 1,
    submissionOperationIds: [id(10), id(11), id(12), id(13)], submissionBatchIds: [],
    remoteAttachmentId: id(9), remoteAttachmentIds: [{ evidenceLocalId: id(8), attachmentId: id(9) }] };
  const database: SqlDatabase = {
    closeAsync: jest.fn(), execAsync: jest.fn(), runAsync: jest.fn().mockResolvedValue({ changes: 1, lastInsertRowId: 0 }),
    getAllAsync: jest.fn().mockResolvedValue([]),
    getFirstAsync: jest.fn().mockImplementation(async (sql: string) => sql.includes('FROM evidence_metadata')
      ? { server_id: id(9), sync_state: 'REMOTE_AVAILABLE', payload_json: JSON.stringify({ ...evidence, attachmentReceipt: receipt }) }
      : { state: 'QUEUED', operation_ids_json: JSON.stringify([id(11), id(12), id(13)]), batch_id: null }),
    withExclusiveTransactionAsync: async (task) => { await task(database); },
  };
  const context = { database, role: 'TECHNICIAN', authzVersion: scope.authzVersion, authorizationRevision: 'current',
    authorization: { principal: { companyId: scope.companyId, principalId: scope.principalId, authzVersion: scope.authzVersion }, lease: { facilityId: scope.facilityId } },
    protocolVersion: 2, schemaVersion: 1, deviceId: id(20), offlineLeaseToken: 'test-only', signer: {},
    now: () => new Date('2026-09-08T00:00:01.000Z'), isRuntimeCurrent: () => true } as WorkSubmissionContext;
  return { draft, context };
}
beforeEach(() => { seal.mockReset(); seal.mockResolvedValue({ batchId: id(30) } as Awaited<ReturnType<typeof sealQueuedBatch>>); });

test.each([[7, 4], [1, 9], [1, 1]])('seals work version %i and independent meter version %i without rewriting either authority', async (workVersion, meterVersion) => {
  const { context, draft } = fixture(workVersion, meterVersion);
  await sealQueuedWorkForSync(context, draft, receipt);
  const input = seal.mock.calls[0]![0];
  expect(input.operations).toEqual([
    expect.objectContaining({ operationType: 'MEASUREMENT_APPEND', entityType: 'Part', entityId: id(7), baseVersion: String(meterVersion), payload: { expectedVersion: meterVersion, reading: 101 }, dependencyIds: [] }),
    expect.objectContaining({ operationType: 'EVIDENCE_DESCRIPTOR_APPEND', dependencyIds: [id(11)] }),
    expect.objectContaining({ operationType: 'WORK_ORDER_COMPLETION_SUBMIT', entityId: scope.workOrderId, baseVersion: String(workVersion + 1), payload: { expectedVersion: workVersion + 1, actualHours: 0 }, dependencyIds: [id(12)] }),
  ]);
  expect(input).toMatchObject({ companyId: scope.companyId, principalId: scope.principalId, facilityId: scope.facilityId, authzVersion: scope.authzVersion });
  expect(draft.meter?.expectedVersion).toBe(meterVersion);
});

test.each(['facility', 'generation'] as const)('rejects stale %s authority before sealing meter operations', async (boundary) => {
  const { context, draft } = fixture();
  if (boundary === 'facility') draft.facilityId = id(99);
  else context.isRuntimeCurrent = () => false;
  await expect(sealQueuedWorkForSync(context, draft, receipt)).rejects.toThrow(boundary === 'facility' ? 'WORK_EXECUTION_SCOPE_MISMATCH' : 'MOBILE_RUNTIME_GENERATION_STALE');
  expect(seal).not.toHaveBeenCalled();
});
