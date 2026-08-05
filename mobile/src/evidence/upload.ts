import {
  MobileAttachmentCompleteRequestSchema,
  MobileAttachmentDescriptorSchema,
  MobileAttachmentInitRequestSchema,
  type MobileAttachmentCompleteRequest,
  type MobileAttachmentDescriptor,
  type MobileAttachmentInitRequest,
} from '@neryth/shared/mobile';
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
}): Promise<MobileAttachmentDescriptor> {
  const request = MobileAttachmentInitRequestSchema.parse(input.request);
  const initialized = await input.transport.init(request);
  const descriptor = MobileAttachmentDescriptorSchema.parse(initialized.descriptor);
  if (descriptor.facilityId !== request.facilityId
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
  await input.transport.complete(completion);
  return descriptor;
}
