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
     WHERE company_id=? AND principal_id=? AND facility_id=? AND local_id=? AND tombstone=0
       AND json_valid(payload_json)=1
       AND CAST(json_extract(payload_json,'$.authzVersion') AS INTEGER)=?`,
    receipt.attachmentId, syncState, JSON.stringify(receipt), (input.now?.() ?? new Date()).toISOString(),
    input.evidence.companyId, input.evidence.principalId, input.evidence.facilityId, input.evidence.localId,
    input.evidence.authzVersion,
  );
  if (persisted.changes !== 1) throw new Error('ATTACHMENT_RECEIPT_PERSISTENCE_FAILED');
}

const EVIDENCE_UPLOAD_RETRY_DELAY_MS = 30_000;

export async function readEvidenceUploadRetryAt(
  database: SqlDatabase,
  evidence: EvidenceRecord,
): Promise<number | null> {
  const row = await database.getFirstAsync<{ state: string; retry_at: string | null }>(
    `SELECT state,retry_at FROM evidence_upload_attempt_v12
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
    evidence.companyId, evidence.principalId, evidence.authzVersion, evidence.facilityId, evidence.localId,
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
      `UPDATE evidence_upload_attempt_v12 SET state='RETRYABLE',retry_at=?,last_error_code=?,updated_at=?
       WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
         AND state<>'COMPLETE' AND quarantined_at IS NULL`,
      retryAt.toISOString(), input.errorCode, now.toISOString(), input.evidence.companyId,
      input.evidence.principalId, input.evidence.authzVersion, input.evidence.facilityId, input.evidence.localId,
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
  now?: () => Date;
};

type DurableMultipartPart = {
  partNumber: number;
  byteStart: number;
  byteEndExclusive: number;
  byteLength: number;
};

type DurableMultipartManifest = {
  protocolVersion: number;
  attachmentId: string;
  uploadId: string;
  expiresAt: string;
  byteSize: number;
  parts: DurableMultipartPart[];
};

type DurableMultipartManifestRow = {
  generation: number;
  attachment_id: string;
  upload_id: string;
  protocol_version: number;
  expires_at: string;
  byte_size: number;
  part_count: number;
  manifest_json: string;
};

type DurableMultipartPartRow = {
  part_number: number;
  byte_start: number;
  byte_end_exclusive: number;
  byte_length: number;
  etag: string;
};

const manifestKeys = ['attachmentId', 'byteSize', 'expiresAt', 'parts', 'protocolVersion', 'uploadId'];
const manifestPartKeys = ['byteEndExclusive', 'byteLength', 'byteStart', 'partNumber'];

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDurableMultipartManifest(serialized: string): DurableMultipartManifest {
  let value: unknown;
  try { value = JSON.parse(serialized); } catch { throw new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID'); }
  if (!isRecord(value) || !hasExactKeys(value, manifestKeys)
    || !Number.isInteger(value.protocolVersion) || (value.protocolVersion as number) < 2
    || typeof value.attachmentId !== 'string' || value.attachmentId.length < 1
    || typeof value.uploadId !== 'string' || value.uploadId.length < 1
    || typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))
    || !Number.isInteger(value.byteSize) || (value.byteSize as number) < 1
    || !Array.isArray(value.parts) || value.parts.length < 1 || value.parts.length > 10_000) {
    throw new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID');
  }
  let expectedStart = 0;
  const parts = value.parts.map((part, index): DurableMultipartPart => {
    if (!isRecord(part) || !hasExactKeys(part, manifestPartKeys)
      || !Number.isInteger(part.partNumber) || part.partNumber !== index + 1
      || !Number.isInteger(part.byteStart) || part.byteStart !== expectedStart
      || !Number.isInteger(part.byteEndExclusive) || (part.byteEndExclusive as number) <= expectedStart
      || !Number.isInteger(part.byteLength)
      || (part.byteEndExclusive as number) - expectedStart !== part.byteLength) {
      throw new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID');
    }
    const parsed = {
      partNumber: part.partNumber as number,
      byteStart: part.byteStart as number,
      byteEndExclusive: part.byteEndExclusive as number,
      byteLength: part.byteLength as number,
    };
    expectedStart = parsed.byteEndExclusive;
    return parsed;
  });
  if (expectedStart !== value.byteSize) throw new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID');
  return {
    protocolVersion: value.protocolVersion as number,
    attachmentId: value.attachmentId,
    uploadId: value.uploadId,
    expiresAt: value.expiresAt,
    byteSize: value.byteSize as number,
    parts,
  };
}

function buildDurableMultipartManifest(
  initialized: MobileAttachmentInitResponse & { multipartIntent: MobileMultipartIntent },
): DurableMultipartManifest {
  const parts = initialized.multipartIntent.parts.map((part) => {
    if (part.byteStart === undefined || part.byteEndExclusive === undefined || part.byteLength === undefined) {
      throw new Error('ATTACHMENT_MULTIPART_RANGE_REQUIRED');
    }
    return {
      partNumber: part.partNumber,
      byteStart: part.byteStart,
      byteEndExclusive: part.byteEndExclusive,
      byteLength: part.byteLength,
    };
  });
  return parseDurableMultipartManifest(JSON.stringify({
    protocolVersion: initialized.descriptor.protocolVersion,
    attachmentId: initialized.descriptor.attachmentId,
    uploadId: initialized.multipartIntent.uploadId,
    expiresAt: initialized.multipartIntent.expiresAt,
    byteSize: initialized.descriptor.byteSize,
    parts,
  }));
}

function serializeDurableMultipartManifest(manifest: DurableMultipartManifest): string {
  return JSON.stringify(manifest);
}

function assertDurableManifestRow(row: DurableMultipartManifestRow): DurableMultipartManifest {
  const manifest = parseDurableMultipartManifest(row.manifest_json);
  if (!Number.isInteger(row.generation) || row.generation < 1
    || row.attachment_id !== manifest.attachmentId
    || row.upload_id !== manifest.uploadId
    || row.protocol_version !== manifest.protocolVersion
    || row.expires_at !== manifest.expiresAt
    || row.byte_size !== manifest.byteSize
    || row.part_count !== manifest.parts.length) {
    throw new Error('ATTACHMENT_MULTIPART_MANIFEST_INVALID');
  }
  return manifest;
}

async function readLatestMultipartManifest(
  database: SqlDatabase,
  evidence: EvidenceRecord,
): Promise<DurableMultipartManifestRow | null> {
  return database.getFirstAsync<DurableMultipartManifestRow>(
    `SELECT generation,attachment_id,upload_id,protocol_version,expires_at,byte_size,part_count,manifest_json
     FROM evidence_multipart_manifest_v12
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
     ORDER BY generation DESC LIMIT 1`,
    evidence.companyId, evidence.principalId, evidence.authzVersion, evidence.facilityId, evidence.localId,
  );
}

function isManifestExpired(manifest: DurableMultipartManifest, now: Date): boolean {
  return Date.parse(manifest.expiresAt) <= now.getTime();
}

async function resolveDurableMultipartGeneration(input: {
  database: SqlDatabase;
  evidence: EvidenceRecord;
  manifest: DurableMultipartManifest;
  now: Date;
  assertRuntimeCurrent: () => void;
}): Promise<number> {
  const serialized = serializeDurableMultipartManifest(input.manifest);
  let resolvedGeneration: number | null = null;
  input.assertRuntimeCurrent();
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    input.assertRuntimeCurrent();
    const current = await readLatestMultipartManifest(transaction, input.evidence);
    input.assertRuntimeCurrent();
    if (current) {
      const currentManifest = assertDurableManifestRow(current);
      if (!isManifestExpired(currentManifest, input.now)) {
        if (current.manifest_json !== serialized) {
          throw new Error('ATTACHMENT_MULTIPART_ALLOCATION_CHANGED');
        }
        resolvedGeneration = current.generation;
        return;
      }
    }
    const generation = (current?.generation ?? 0) + 1;
    const inserted = await transaction.runAsync(
      `INSERT INTO evidence_multipart_manifest_v12(
        company_id,principal_id,authz_version,facility_id,local_id,generation,attachment_id,upload_id,protocol_version,
        expires_at,byte_size,part_count,manifest_json,created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion,
      input.evidence.facilityId, input.evidence.localId,
      generation, input.manifest.attachmentId, input.manifest.uploadId, input.manifest.protocolVersion,
      input.manifest.expiresAt, input.manifest.byteSize, input.manifest.parts.length, serialized, input.now.toISOString(),
    );
    input.assertRuntimeCurrent();
    if (inserted.changes !== 1) throw new Error('ATTACHMENT_MULTIPART_MANIFEST_PERSISTENCE_FAILED');
    resolvedGeneration = generation;
    input.assertRuntimeCurrent();
  });
  input.assertRuntimeCurrent();
  if (resolvedGeneration === null) throw new Error('ATTACHMENT_MULTIPART_MANIFEST_PERSISTENCE_FAILED');
  return resolvedGeneration;
}

function validateDurablePartRows(
  manifest: DurableMultipartManifest,
  rows: readonly DurableMultipartPartRow[],
): Map<number, string> {
  const completed = new Map<number, string>();
  for (const row of rows) {
    const expected = manifest.parts[row.part_number - 1];
    if (!expected || expected.partNumber !== row.part_number
      || expected.byteStart !== row.byte_start
      || expected.byteEndExclusive !== row.byte_end_exclusive
      || expected.byteLength !== row.byte_length
      || typeof row.etag !== 'string' || row.etag.length < 1 || row.etag.length > 1_024 || /[\r\n]/.test(row.etag)
      || completed.has(row.part_number)) {
      throw new Error('ATTACHMENT_MULTIPART_CHECKPOINT_INVALID');
    }
    completed.set(row.part_number, row.etag);
  }
  return completed;
}

async function persistMultipartPartCheckpoint(input: {
  database: SqlDatabase;
  evidence: EvidenceRecord;
  generation: number;
  part: DurableMultipartPart;
  etag: string;
  now: Date;
  assertRuntimeCurrent: () => void;
}): Promise<void> {
  if (input.etag.length < 1 || input.etag.length > 1_024 || /[\r\n]/.test(input.etag)) {
    throw new Error('ATTACHMENT_MULTIPART_ETAG_INVALID');
  }
  input.assertRuntimeCurrent();
  await input.database.withExclusiveTransactionAsync(async (transaction) => {
    input.assertRuntimeCurrent();
    const latest = await readLatestMultipartManifest(transaction, input.evidence);
    input.assertRuntimeCurrent();
    if (!latest || latest.generation !== input.generation) {
      throw new Error('ATTACHMENT_MULTIPART_GENERATION_STALE');
    }
    const inserted = await transaction.runAsync(
      `INSERT INTO evidence_multipart_part_v12(
        company_id,principal_id,authz_version,facility_id,local_id,generation,part_number,
        byte_start,byte_end_exclusive,byte_length,etag,updated_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion,
      input.evidence.facilityId, input.evidence.localId,
      input.generation, input.part.partNumber, input.part.byteStart, input.part.byteEndExclusive,
      input.part.byteLength, input.etag, input.now.toISOString(),
    );
    input.assertRuntimeCurrent();
    if (inserted.changes === 0) {
      const current = await transaction.getFirstAsync<DurableMultipartPartRow>(
        `SELECT part_number,byte_start,byte_end_exclusive,byte_length,etag
         FROM evidence_multipart_part_v12
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
           AND generation=? AND part_number=?`,
        input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion,
        input.evidence.facilityId, input.evidence.localId,
        input.generation, input.part.partNumber,
      );
      input.assertRuntimeCurrent();
      if (!current || current.part_number !== input.part.partNumber
        || current.byte_start !== input.part.byteStart
        || current.byte_end_exclusive !== input.part.byteEndExclusive
        || current.byte_length !== input.part.byteLength
        || current.etag !== input.etag) {
        throw new Error('ATTACHMENT_MULTIPART_CHECKPOINT_CAS_CONFLICT');
      }
    } else if (inserted.changes !== 1) {
      throw new Error('ATTACHMENT_MULTIPART_CHECKPOINT_PERSISTENCE_FAILED');
    }
    input.assertRuntimeCurrent();
  });
  input.assertRuntimeCurrent();
}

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
  if (!Number.isInteger(input.evidence.authzVersion) || input.evidence.authzVersion < 1
    || request.clientEvidenceId !== input.evidence.clientEvidenceId
    || request.idempotencyKey !== input.evidence.idempotencyKey
    || request.facilityId !== input.evidence.facilityId
    || request.entityId !== input.evidence.workOrderId
    || request.evidenceKind !== (request.protocolVersion >= 2 ? expectedEvidenceKind : undefined)
    || request.mimeType !== input.evidence.mimeType
    || request.sha256 !== input.evidence.plaintextSha256
    || request.byteSize !== input.evidence.plaintextByteSize
    || input.plaintext.byteLength !== request.byteSize) {
    throw new Error('ATTACHMENT_REQUEST_EVIDENCE_MISMATCH');
  }
  assertRuntimeCurrent();
  const existingAttempt = await input.database.getFirstAsync<{
    attachment_id: string;
    upload_id: string;
    completion_json: string;
    quarantined_at: string | null;
  }>(
    `SELECT attachment_id,upload_id,completion_json,quarantined_at FROM evidence_upload_attempt_v12
     WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
    input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion,
    input.evidence.facilityId, input.evidence.localId,
  );
  assertRuntimeCurrent();
  let completion: MobileAttachmentCompleteRequest;
  if (existingAttempt) {
    if (existingAttempt.quarantined_at !== null) throw new Error('ATTACHMENT_UPLOAD_AUTHORITY_QUARANTINED');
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
    const intent = initialized.multipartIntent;
    const orderedParts = [...intent.parts].sort((left, right) => left.partNumber - right.partNumber);
    if (orderedParts.length !== initialized.multipartIntent.parts.length
      || orderedParts.some((part, index) => index > 0 && part.partNumber <= orderedParts[index - 1]!.partNumber)) {
      throw new Error('ATTACHMENT_INTENT_INVALID');
    }
    if (Date.parse(intent.expiresAt) <= (input.now?.() ?? new Date()).getTime()) {
      throw new Error('ATTACHMENT_MULTIPART_INTENT_EXPIRED');
    }
    // Provider locations and request headers remain stack-local. The durable
    // manifest contains only the immutable allocation/ranges and opaque ETags.
    const completedParts: { partNumber: number; etag: string }[] = [];
    if (descriptor.protocolVersion >= 2) {
      const manifest = buildDurableMultipartManifest({ ...initialized, multipartIntent: intent });
      const generation = await resolveDurableMultipartGeneration({
        database: input.database,
        evidence: input.evidence,
        manifest,
        now: input.now?.() ?? new Date(),
        assertRuntimeCurrent,
      });
      assertRuntimeCurrent();
      const durableRows = await input.database.getAllAsync<DurableMultipartPartRow>(
        `SELECT part_number,byte_start,byte_end_exclusive,byte_length,etag
         FROM evidence_multipart_part_v12
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=? AND generation=?
         ORDER BY part_number`,
        input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion, input.evidence.facilityId,
        input.evidence.localId, generation,
      );
      assertRuntimeCurrent();
      const durableEtags = validateDurablePartRows(manifest, durableRows);
      for (let index = 0; index < orderedParts.length; index += 1) {
        const part = orderedParts[index]!;
        const range = manifest.parts[index]!;
        const durableEtag = durableEtags.get(part.partNumber);
        if (durableEtag !== undefined) {
          completedParts.push({ partNumber: part.partNumber, etag: durableEtag });
          continue;
        }
        assertRuntimeCurrent();
        if (isManifestExpired(manifest, input.now?.() ?? new Date())) {
          throw new Error('ATTACHMENT_MULTIPART_INTENT_EXPIRED');
        }
        const plaintextPart = input.plaintext.slice(range.byteStart, range.byteEndExclusive);
        if (plaintextPart.byteLength !== range.byteLength) throw new Error('ATTACHMENT_MULTIPART_RANGE_INVALID');
        const etag = await input.transport.uploadPart(part, plaintextPart, deadlineSignal);
        assertRuntimeCurrent();
        await persistMultipartPartCheckpoint({
          database: input.database,
          evidence: input.evidence,
          generation,
          part: range,
          etag,
          now: input.now?.() ?? new Date(),
          assertRuntimeCurrent,
        });
        assertRuntimeCurrent();
        completedParts.push({ partNumber: part.partNumber, etag });
        await input.checkpoint?.(`attachment-part-${part.partNumber}-durable`);
        assertRuntimeCurrent();
      }
    } else {
      if (orderedParts.length !== 1) throw new Error('ATTACHMENT_MULTIPART_LAYOUT_UNSUPPORTED');
      assertRuntimeCurrent();
      const etag = await input.transport.uploadPart(orderedParts[0]!, input.plaintext, deadlineSignal);
      assertRuntimeCurrent();
      completedParts.push({ partNumber: orderedParts[0]!.partNumber, etag });
    }
    completion = MobileAttachmentCompleteRequestSchema.parse({
      attachmentId: descriptor.attachmentId,
      uploadId: intent.uploadId,
      parts: completedParts,
    });
    assertRuntimeCurrent();
    await input.database.withExclusiveTransactionAsync(async (transaction) => {
      assertRuntimeCurrent();
      const current = await transaction.getFirstAsync<{
        attachment_id: string;
        upload_id: string;
        completion_json: string;
      }>(
        `SELECT attachment_id,upload_id,completion_json FROM evidence_upload_attempt_v12
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?`,
        input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion,
        input.evidence.facilityId, input.evidence.localId,
      );
      assertRuntimeCurrent();
      if (current) {
        let currentCompletion: MobileAttachmentCompleteRequest;
        try {
          currentCompletion = MobileAttachmentCompleteRequestSchema.parse(JSON.parse(current.completion_json));
        } catch {
          throw new Error('ATTACHMENT_UPLOAD_ATTEMPT_INVALID');
        }
        if (current.attachment_id !== completion.attachmentId
          || current.upload_id !== completion.uploadId
          || JSON.stringify(currentCompletion) !== JSON.stringify(completion)) {
          throw new Error('ATTACHMENT_UPLOAD_ATTEMPT_CAS_CONFLICT');
        }
      } else {
        const inserted = await transaction.runAsync(
          `INSERT INTO evidence_upload_attempt_v12(
            company_id,principal_id,authz_version,facility_id,local_id,attachment_id,upload_id,
            completion_json,state,retry_at,last_error_code,updated_at,quarantined_at,quarantine_reason
           ) VALUES (?,?,?,?,?,?,?,?,'PARTS_UPLOADED',NULL,NULL,?,NULL,NULL)`,
          input.evidence.companyId, input.evidence.principalId, input.evidence.authzVersion,
          input.evidence.facilityId, input.evidence.localId,
          completion.attachmentId, completion.uploadId, JSON.stringify(completion),
          (input.now?.() ?? new Date()).toISOString(),
        );
        assertRuntimeCurrent();
        if (inserted.changes !== 1) throw new Error('ATTACHMENT_UPLOAD_ATTEMPT_PERSISTENCE_FAILED');
        assertRuntimeCurrent();
      }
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
        `UPDATE evidence_upload_attempt_v12 SET state='COMPLETING',updated_at=?
         WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
           AND quarantined_at IS NULL`,
        new Date().toISOString(), input.evidence.companyId, input.evidence.principalId,
        input.evidence.authzVersion, input.evidence.facilityId, input.evidence.localId,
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
          `UPDATE evidence_upload_attempt_v12
           SET state='COMPLETE',retry_at=NULL,last_error_code=NULL,updated_at=?
           WHERE company_id=? AND principal_id=? AND authz_version=? AND facility_id=? AND local_id=?
             AND quarantined_at IS NULL`,
          new Date().toISOString(), input.evidence.companyId, input.evidence.principalId,
          input.evidence.authzVersion, input.evidence.facilityId, input.evidence.localId,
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
