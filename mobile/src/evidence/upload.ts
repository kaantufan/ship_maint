import {
  MobileAttachmentCompleteRequestSchema,
  MobileAttachmentCompleteResponseSchema,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentInitResponseSchema,
  MobileAttachmentInitRequestSchema,
  type MobileAttachmentCompleteRequest,
  type MobileAttachmentCompleteResponse,
  type MobileAttachmentInitResponse,
  type MobileAttachmentInitRequest,
  type MobileMultipartIntent,
} from '@neryth/shared/mobile';
import type { SqlDatabase } from '@/db/types';
import { canonicalEvidenceDisplayName } from './document';
import type { EvidenceRecord } from './types';

export type AttachmentTransport = {
  init(request: MobileAttachmentInitRequest, signal?: AbortSignal): Promise<MobileAttachmentInitResponse>;
  uploadPart(intent: MobileMultipartIntent['parts'][number], ciphertext: Uint8Array, signal?: AbortSignal): Promise<string>;
  complete(request: MobileAttachmentCompleteRequest, signal?: AbortSignal): Promise<MobileAttachmentCompleteResponse>;
};

const availableReceiptBrand: unique symbol = Symbol('AvailableAttachmentReceipt');
export type AvailableAttachmentReceipt = MobileAttachmentCompleteResponse & {
  state: 'AVAILABLE';
  available: true;
  readonly [availableReceiptBrand]: true;
};

export function parseAttachmentCompletionReceipt(input: {
  attachmentId: string;
  state: 'AVAILABLE';
  scannerStatus: 'CLEAN';
  available: true;
}): AvailableAttachmentReceipt;
export function parseAttachmentCompletionReceipt(input: unknown): MobileAttachmentCompleteResponse | AvailableAttachmentReceipt;
export function parseAttachmentCompletionReceipt(input: unknown): MobileAttachmentCompleteResponse | AvailableAttachmentReceipt {
  const receipt = MobileAttachmentCompleteResponseSchema.parse(input);
  if (receipt.state !== 'AVAILABLE' || receipt.available !== true) return receipt;
  return Object.defineProperty(receipt, availableReceiptBrand, { value: true }) as AvailableAttachmentReceipt;
}

export function isAvailableAttachmentReceipt(
  receipt: MobileAttachmentCompleteResponse | AvailableAttachmentReceipt,
): receipt is AvailableAttachmentReceipt {
  return receipt.state === 'AVAILABLE' && receipt.available === true
    && (receipt as AvailableAttachmentReceipt)[availableReceiptBrand] === true;
}

export async function persistAttachmentCompletionReceipt(input: {
  database: SqlDatabase;
  evidence: EvidenceRecord;
  receipt: MobileAttachmentCompleteResponse | AvailableAttachmentReceipt;
  now?: () => Date;
}): Promise<void> {
  const receipt = parseAttachmentCompletionReceipt(input.receipt);
  const syncState = receipt.state === 'AVAILABLE' ? 'REMOTE_AVAILABLE' : receipt.state;
  const persisted = await input.database.runAsync(
    `UPDATE evidence_metadata SET server_id=?,sync_state=?,
       payload_json=json_set(payload_json,'$.attachmentReceipt',json(?)),updated_at=?
     WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND tombstone=0`,
    receipt.attachmentId, syncState, JSON.stringify(receipt), (input.now?.() ?? new Date()).toISOString(),
    input.evidence.companyId, input.evidence.principalId, input.evidence.facilityId, input.evidence.localId,
  );
  if (persisted.changes !== 1) throw new Error('ATTACHMENT_RECEIPT_PERSISTENCE_FAILED');
}

const EVIDENCE_UPLOAD_RETRY_DELAY_MS = 30_000;

export async function readEvidenceUploadRetryAt(
  database: SqlDatabase,
  evidence: EvidenceRecord,
): Promise<number | null> {
  const row = await database.getFirstAsync<{ state: string; retry_at: string | null }>(
    `SELECT state,retry_at FROM evidence_upload_attempt
     WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=?`,
    evidence.companyId, evidence.principalId, evidence.facilityId, evidence.localId,
  );
  if (!row || row.state !== 'RETRYABLE' || row.retry_at === null) return null;
  const retryAt = Date.parse(row.retry_at);
  if (!Number.isFinite(retryAt)) throw new Error('ATTACHMENT_UPLOAD_RETRY_INVALID');
  return retryAt;
}

export async function scheduleEvidenceUploadRetry(input: {
  database: SqlDatabase;
  evidence: EvidenceRecord;
  errorCode: string;
  now?: () => Date;
  isRuntimeCurrent?: () => boolean;
}): Promise<number> {
  const assertRuntimeCurrent = () => {
    if (input.isRuntimeCurrent && !input.isRuntimeCurrent()) {
      throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
    }
  };
  assertRuntimeCurrent();
  const now = input.now?.() ?? new Date();
  const retryAt = new Date(now.getTime() + EVIDENCE_UPLOAD_RETRY_DELAY_MS);
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    assertRuntimeCurrent();
    const updated = await transaction.runAsync(
      `UPDATE evidence_upload_attempt SET state='RETRYABLE',retry_at=?,last_error_code=?,updated_at=?
       WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND state<>'COMPLETE'`,
      retryAt.toISOString(), input.errorCode, now.toISOString(), input.evidence.companyId,
      input.evidence.principalId, input.evidence.facilityId, input.evidence.localId,
    );
    assertRuntimeCurrent();
    if (updated.changes !== 1) throw new Error('ATTACHMENT_UPLOAD_RETRY_PERSISTENCE_FAILED');
    assertRuntimeCurrent();
  });
  assertRuntimeCurrent();
  return retryAt.getTime();
}

export function buildEvidenceInitRequest(input: {
  protocolVersion: number;
  schemaVersion: number;
  evidence: EvidenceRecord;
}): MobileAttachmentInitRequest {
  const evidenceKind = input.evidence.kind ?? 'PHOTO';
  const fileName = canonicalEvidenceDisplayName(evidenceKind, input.evidence.displayName);
  return MobileAttachmentInitRequestSchema.parse({
    protocolVersion: input.protocolVersion,
    schemaVersion: input.schemaVersion,
    clientEvidenceId: input.evidence.clientEvidenceId,
    idempotencyKey: input.evidence.idempotencyKey,
    facilityId: input.evidence.facilityId,
    entityType: 'WorkOrder',
    entityId: input.evidence.workOrderId,
    fileName,
    ...(input.protocolVersion >= 2 ? { evidenceKind } : {}),
    mimeType: input.evidence.mimeType,
    byteSize: input.evidence.plaintextByteSize,
    sha256: input.evidence.plaintextSha256,
  });
}

type UploadSanitizedEvidenceInput = {
  transport: AttachmentTransport;
  request: MobileAttachmentInitRequest;
  plaintext: Uint8Array;
  database: SqlDatabase;
  evidence: EvidenceRecord;
  maxStatusPolls?: number;
  waitForPoll?: (attempt: number) => Promise<void>;
  checkpoint?: (name: string) => Promise<void>;
  isRuntimeCurrent: () => boolean;
  signal?: AbortSignal;
  totalTimeoutMs?: number;
};

const DEFAULT_EVIDENCE_UPLOAD_TIMEOUT_MS = 120_000;

export async function uploadSanitizedEvidence(
  input: UploadSanitizedEvidenceInput,
): Promise<MobileAttachmentCompleteResponse | AvailableAttachmentReceipt> {
  const timeoutMs = input.totalTimeoutMs ?? DEFAULT_EVIDENCE_UPLOAD_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new Error('ATTACHMENT_UPLOAD_TIMEOUT_INVALID');
  }
  const deadline = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => deadline.abort();
  if (input.signal?.aborted) onCallerAbort();
  else input.signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    deadline.abort();
  }, timeoutMs);
  let onDeadlineAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onDeadlineAbort = () => reject(new Error(timedOut ? 'ATTACHMENT_UPLOAD_TIMEOUT' : 'ATTACHMENT_UPLOAD_ABORTED'));
    if (deadline.signal.aborted) onDeadlineAbort();
    else deadline.signal.addEventListener('abort', onDeadlineAbort, { once: true });
  });
  try {
    if (deadline.signal.aborted) return await aborted;
    return await Promise.race([
      uploadSanitizedEvidenceWithinDeadline(input, deadline.signal),
      aborted,
    ]);
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onCallerAbort);
    if (onDeadlineAbort) deadline.signal.removeEventListener('abort', onDeadlineAbort);
  }
}

async function uploadSanitizedEvidenceWithinDeadline(
  input: UploadSanitizedEvidenceInput,
  deadlineSignal: AbortSignal,
): Promise<MobileAttachmentCompleteResponse | AvailableAttachmentReceipt> {
  const assertRuntimeCurrent = () => {
    if (deadlineSignal.aborted) throw new Error('ATTACHMENT_UPLOAD_ABORTED');
    if (!input.isRuntimeCurrent()) throw new Error('MOBILE_RUNTIME_GENERATION_STALE');
  };

  assertRuntimeCurrent();
  const expectedEvidenceKind = input.evidence.kind ?? 'PHOTO';
  const request = MobileAttachmentInitRequestSchema.parse({
    ...input.request,
    ...(input.request.protocolVersion >= 2 && input.request.evidenceKind === undefined
      ? { evidenceKind: expectedEvidenceKind }
      : {}),
  });
  if (request.clientEvidenceId !== input.evidence.clientEvidenceId
    || request.idempotencyKey !== input.evidence.idempotencyKey
    || request.facilityId !== input.evidence.facilityId
    || request.entityId !== input.evidence.workOrderId
    || request.evidenceKind !== (request.protocolVersion >= 2 ? expectedEvidenceKind : undefined)
    || request.mimeType !== input.evidence.mimeType
    || request.sha256 !== input.evidence.plaintextSha256
    || request.byteSize !== input.evidence.plaintextByteSize) {
    throw new Error('ATTACHMENT_REQUEST_EVIDENCE_MISMATCH');
  }
  assertRuntimeCurrent();
  const existingAttempt = await input.database.getFirstAsync<{
    attachment_id: string;
    upload_id: string;
    completion_json: string;
  }>(
    `SELECT attachment_id,upload_id,completion_json FROM evidence_upload_attempt
     WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=?`,
    input.evidence.companyId, input.evidence.principalId, input.evidence.facilityId, input.evidence.localId,
  );
  assertRuntimeCurrent();
  let completion: MobileAttachmentCompleteRequest;
  if (existingAttempt) {
    try { completion = MobileAttachmentCompleteRequestSchema.parse(JSON.parse(existingAttempt.completion_json)); } catch {
      throw new Error('ATTACHMENT_UPLOAD_ATTEMPT_INVALID');
    }
    if (completion.attachmentId !== existingAttempt.attachment_id
      || completion.uploadId !== existingAttempt.upload_id) {
      throw new Error('ATTACHMENT_UPLOAD_ATTEMPT_SCOPE_MISMATCH');
    }
  } else {
    assertRuntimeCurrent();
    const initializationResponse = await input.transport.init(request, deadlineSignal);
    const initialized = MobileAttachmentInitResponseSchema.parse({
      ...initializationResponse,
      descriptor: {
        ...initializationResponse.descriptor,
        ...(initializationResponse.descriptor.protocolVersion >= 2
          && initializationResponse.descriptor.evidenceKind === undefined
          && input.evidence.kind === undefined
          ? { evidenceKind: 'PHOTO' }
          : {}),
      },
    });
    assertRuntimeCurrent();
    const descriptor = MobileAttachmentDescriptorSchema.parse(initialized.descriptor);
    if (descriptor.companyId !== input.evidence.companyId
      || descriptor.facilityId !== request.facilityId
      || descriptor.entityType !== request.entityType
      || descriptor.entityId !== request.entityId
      || descriptor.evidenceKind !== request.evidenceKind
      || descriptor.mimeType !== request.mimeType
      || descriptor.sha256 !== request.sha256
      || descriptor.byteSize !== request.byteSize) {
      throw new Error('ATTACHMENT_DESCRIPTOR_SCOPE_MISMATCH');
    }
    if (!initialized.multipartIntent || initialized.initializationStatus !== 'READY') {
      throw new Error(initialized.retryable ? 'ATTACHMENT_INITIALIZATION_PENDING' : 'ATTACHMENT_INITIALIZATION_UNAVAILABLE');
    }
    const orderedParts = [...initialized.multipartIntent.parts].sort((left, right) => left.partNumber - right.partNumber);
    if (orderedParts.length !== initialized.multipartIntent.parts.length
      || orderedParts.some((part, index) => index > 0 && part.partNumber <= orderedParts[index - 1]!.partNumber)) {
      throw new Error('ATTACHMENT_INTENT_INVALID');
    }
    if (orderedParts.length !== 1) throw new Error('ATTACHMENT_MULTIPART_LAYOUT_UNSUPPORTED');
    // Provider URLs remain stack-local. Only the opaque upload token and ETags
    // needed to resume the idempotent complete/poll call are durable.
    const completedParts: { partNumber: number; etag: string }[] = [];
    for (const part of orderedParts) {
      assertRuntimeCurrent();
      const etag = await input.transport.uploadPart(part, input.plaintext, deadlineSignal);
      assertRuntimeCurrent();
      completedParts.push({ partNumber: part.partNumber, etag });
    }
    completion = MobileAttachmentCompleteRequestSchema.parse({
      attachmentId: descriptor.attachmentId,
      uploadId: initialized.multipartIntent.uploadId,
      parts: completedParts,
    });
    assertRuntimeCurrent();
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent();
      const inserted = await transaction.runAsync(
        `INSERT INTO evidence_upload_attempt(company_id,principal_id,facility_id,local_id,attachment_id,upload_id,
          completion_json,state,retry_at,last_error_code,updated_at)
         VALUES (?,?,?,?,?,?,?,'PARTS_UPLOADED',NULL,NULL,?)`,
        input.evidence.companyId, input.evidence.principalId, input.evidence.facilityId, input.evidence.localId,
        completion.attachmentId, completion.uploadId, JSON.stringify(completion), new Date().toISOString(),
      );
      assertRuntimeCurrent();
      if (inserted.changes !== 1) throw new Error('ATTACHMENT_UPLOAD_ATTEMPT_PERSISTENCE_FAILED');
      assertRuntimeCurrent();
    });
    assertRuntimeCurrent();
    await input.checkpoint?.('attachment-parts-durable');
    assertRuntimeCurrent();
  }
  const maxStatusPolls = input.maxStatusPolls ?? 1;
  if (!Number.isInteger(maxStatusPolls) || maxStatusPolls < 1 || maxStatusPolls > 100) {
    throw new Error('ATTACHMENT_POLL_LIMIT_INVALID');
  }
  let receipt: MobileAttachmentCompleteResponse | AvailableAttachmentReceipt | null = null;
  for (let attempt = 0; attempt < maxStatusPolls; attempt += 1) {
    if (attempt > 0) {
      assertRuntimeCurrent();
      await input.waitForPoll?.(attempt);
      assertRuntimeCurrent();
    }
    assertRuntimeCurrent();
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent();
      const updated = await transaction.runAsync(
        `UPDATE evidence_upload_attempt SET state='COMPLETING',updated_at=?
         WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=?`,
        new Date().toISOString(), input.evidence.companyId, input.evidence.principalId,
        input.evidence.facilityId, input.evidence.localId,
      );
      assertRuntimeCurrent();
      if (updated.changes !== 1) throw new Error('ATTACHMENT_UPLOAD_STATE_PERSISTENCE_FAILED');
      assertRuntimeCurrent();
    });
    assertRuntimeCurrent();
    const completionResponse = await input.transport.complete(completion, deadlineSignal);
    assertRuntimeCurrent();
    receipt = parseAttachmentCompletionReceipt(completionResponse);
    if (receipt.attachmentId !== completion.attachmentId) throw new Error('ATTACHMENT_RECEIPT_SCOPE_MISMATCH');
    if (isAvailableAttachmentReceipt(receipt) || receipt.state === 'REJECTED' || receipt.state === 'QUARANTINED') {
      assertRuntimeCurrent();
      await input.database.withExclusiveTransactionAsync(async (transaction) => {
        assertRuntimeCurrent();
        await persistAttachmentCompletionReceipt({ database: transaction, evidence: input.evidence, receipt: receipt! });
        assertRuntimeCurrent();
        const updated = await transaction.runAsync(
          `UPDATE evidence_upload_attempt SET state='COMPLETE',retry_at=NULL,last_error_code=NULL,updated_at=?
           WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=?`,
          new Date().toISOString(), input.evidence.companyId, input.evidence.principalId,
          input.evidence.facilityId, input.evidence.localId,
        );
        assertRuntimeCurrent();
        if (updated.changes !== 1) throw new Error('ATTACHMENT_UPLOAD_STATE_PERSISTENCE_FAILED');
        assertRuntimeCurrent();
      });
      assertRuntimeCurrent();
      return receipt;
    }
    assertRuntimeCurrent();
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent();
      await persistAttachmentCompletionReceipt({ database: transaction, evidence: input.evidence, receipt: receipt! });
      assertRuntimeCurrent();
    });
    assertRuntimeCurrent();
  }
  if (!receipt) throw new Error('ATTACHMENT_RECEIPT_MISSING');
  assertRuntimeCurrent();
  await scheduleEvidenceUploadRetry({
    database: input.database,
    evidence: input.evidence,
    errorCode: 'ATTACHMENT_SCAN_PENDING',
    isRuntimeCurrent: input.isRuntimeCurrent,
  });
  assertRuntimeCurrent();
  return receipt;
}
