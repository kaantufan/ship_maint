import {
  MobileAttachmentCompleteRequestSchema,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentInitRequestSchema,
  type MobileAttachmentCompleteRequest,
  type MobileAttachmentDescriptor,
  type MobileAttachmentInitRequest,
} from '@neryth/shared/mobile';
import { z } from 'zod';
import type { SqlDatabase } from '@/db/types';
import type { EvidenceRecord } from './types';

export type EphemeralMultipartIntent = {
  uploadId: string;
  expiresAt: string;
  parts: readonly {
    partNumber: number;
    url: string;
    headers?: Readonly<Record<string, string>>;
  }[];
};

export type AttachmentTransport = {
  init(request: MobileAttachmentInitRequest): Promise<{
    descriptor: MobileAttachmentDescriptor;
    multipartIntent: EphemeralMultipartIntent;
  }>;
  uploadPart(intent: EphemeralMultipartIntent['parts'][number], ciphertext: Uint8Array): Promise<string>;
  complete(request: MobileAttachmentCompleteRequest): Promise<unknown>;
};

const AttachmentCompletionReceiptSchema = z.object({
  attachmentId: z.string().uuid(),
  state: z.enum(['STAGED', 'UPLOADING', 'UPLOADED', 'PENDING_SCAN', 'SCANNING', 'QUARANTINED', 'AVAILABLE', 'REJECTED']),
  scannerStatus: z.enum(['NOT_RUN', 'CLEAN', 'MALICIOUS', 'PENDING', 'UNAVAILABLE']),
  available: z.boolean(),
}).strict().superRefine((receipt, context) => {
  if (receipt.available !== (receipt.state === 'AVAILABLE')) {
    context.addIssue({ code: 'custom', path: ['available'], message: 'Availability must match server state' });
  }
  if (receipt.state === 'AVAILABLE' && receipt.scannerStatus !== 'CLEAN') {
    context.addIssue({ code: 'custom', path: ['scannerStatus'], message: 'Available evidence must be scanner-clean' });
  }
});

const availableReceiptBrand: unique symbol = Symbol('AvailableAttachmentReceipt');
export type AttachmentCompletionReceipt = z.infer<typeof AttachmentCompletionReceiptSchema>;
export type AvailableAttachmentReceipt = AttachmentCompletionReceipt & {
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
export function parseAttachmentCompletionReceipt(input: unknown): AttachmentCompletionReceipt | AvailableAttachmentReceipt;
export function parseAttachmentCompletionReceipt(input: unknown): AttachmentCompletionReceipt | AvailableAttachmentReceipt {
  const receipt = AttachmentCompletionReceiptSchema.parse(input);
  if (receipt.state !== 'AVAILABLE' || receipt.available !== true) return receipt;
  return Object.defineProperty(receipt, availableReceiptBrand, { value: true }) as AvailableAttachmentReceipt;
}

export function isAvailableAttachmentReceipt(
  receipt: AttachmentCompletionReceipt | AvailableAttachmentReceipt,
): receipt is AvailableAttachmentReceipt {
  return receipt.state === 'AVAILABLE' && receipt.available === true
    && (receipt as AvailableAttachmentReceipt)[availableReceiptBrand] === true;
}

export async function persistAttachmentCompletionReceipt(input: {
  database: SqlDatabase;
  evidence: EvidenceRecord;
  receipt: AttachmentCompletionReceipt | AvailableAttachmentReceipt;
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

export function buildEvidenceInitRequest(input: {
  protocolVersion: number;
  schemaVersion: number;
  evidence: EvidenceRecord;
}): MobileAttachmentInitRequest {
  return MobileAttachmentInitRequestSchema.parse({
    protocolVersion: input.protocolVersion,
    schemaVersion: input.schemaVersion,
    clientEvidenceId: input.evidence.clientEvidenceId,
    idempotencyKey: input.evidence.idempotencyKey,
    facilityId: input.evidence.facilityId,
    entityType: 'WorkOrder',
    entityId: input.evidence.workOrderId,
    fileName: 'evidence.jpg',
    mimeType: input.evidence.mimeType,
    byteSize: input.evidence.plaintextByteSize,
    sha256: input.evidence.plaintextSha256,
  });
}

export async function uploadSanitizedEvidence(input: {
  transport: AttachmentTransport;
  request: MobileAttachmentInitRequest;
  plaintext: Uint8Array;
  database: SqlDatabase;
  evidence: EvidenceRecord;
  maxStatusPolls?: number;
  waitForPoll?: (attempt: number) => Promise<void>;
}): Promise<AttachmentCompletionReceipt | AvailableAttachmentReceipt> {
  const request = MobileAttachmentInitRequestSchema.parse(input.request);
  if (request.clientEvidenceId !== input.evidence.clientEvidenceId
    || request.idempotencyKey !== input.evidence.idempotencyKey
    || request.facilityId !== input.evidence.facilityId
    || request.entityId !== input.evidence.workOrderId
    || request.sha256 !== input.evidence.plaintextSha256
    || request.byteSize !== input.evidence.plaintextByteSize) {
    throw new Error('ATTACHMENT_REQUEST_EVIDENCE_MISMATCH');
  }
  const initialized = await input.transport.init(request);
  const descriptor = MobileAttachmentDescriptorSchema.parse(initialized.descriptor);
  if (descriptor.companyId !== input.evidence.companyId
    || descriptor.facilityId !== request.facilityId
    || descriptor.entityType !== request.entityType
    || descriptor.entityId !== request.entityId
    || descriptor.sha256 !== request.sha256
    || descriptor.byteSize !== request.byteSize) {
    throw new Error('ATTACHMENT_DESCRIPTOR_SCOPE_MISMATCH');
  }
  const orderedParts = [...initialized.multipartIntent.parts].sort((left, right) => left.partNumber - right.partNumber);
  if (orderedParts.length !== initialized.multipartIntent.parts.length
    || orderedParts.some((part, index) => index > 0 && part.partNumber <= orderedParts[index - 1]!.partNumber)) {
    throw new Error('ATTACHMENT_INTENT_INVALID');
  }
  if (orderedParts.length !== 1) throw new Error('ATTACHMENT_MULTIPART_LAYOUT_UNSUPPORTED');
  // The upload intent is deliberately confined to this stack frame. Callers only
  // receive the opaque descriptor and cannot persist provider URLs or object keys.
  const completedParts: { partNumber: number; etag: string }[] = [];
  for (const part of orderedParts) {
    completedParts.push({ partNumber: part.partNumber, etag: await input.transport.uploadPart(part, input.plaintext) });
  }
  const completion = MobileAttachmentCompleteRequestSchema.parse({
    attachmentId: descriptor.attachmentId,
    uploadId: initialized.multipartIntent.uploadId,
    parts: completedParts,
  });
  const maxStatusPolls = input.maxStatusPolls ?? 1;
  if (!Number.isInteger(maxStatusPolls) || maxStatusPolls < 1 || maxStatusPolls > 100) {
    throw new Error('ATTACHMENT_POLL_LIMIT_INVALID');
  }
  let receipt: AttachmentCompletionReceipt | AvailableAttachmentReceipt | null = null;
  for (let attempt = 0; attempt < maxStatusPolls; attempt += 1) {
    if (attempt > 0) await input.waitForPoll?.(attempt);
    receipt = parseAttachmentCompletionReceipt(await input.transport.complete(completion));
    if (receipt.attachmentId !== descriptor.attachmentId) throw new Error('ATTACHMENT_RECEIPT_SCOPE_MISMATCH');
    await persistAttachmentCompletionReceipt({ database: input.database, evidence: input.evidence, receipt });
    if (isAvailableAttachmentReceipt(receipt) || receipt.state === 'REJECTED') return receipt;
  }
  if (!receipt) throw new Error('ATTACHMENT_RECEIPT_MISSING');
  return receipt;
}
