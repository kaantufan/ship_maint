import {
  EvidenceError,
  MAX_EVIDENCE_BYTES,
  type CanonicalEvidenceInspection,
  type EvidenceKind,
} from './types';
import { inspectExactPdf } from './pdf';

const FORBIDDEN_DISPLAY_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069/:\\]/gu;
const MAX_DISPLAY_NAME_BYTES = 255;
const PDF_EXTENSION = '.pdf';
const SAFE_TRANSIENT_PLAINTEXT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:pdf|png)$/u;

function truncateUtf8(value: string, limit: number): string {
  const encoder = new TextEncoder();
  const result: string[] = [];
  let byteSize = 0;
  for (const character of value) {
    const characterByteSize = encoder.encode(character).byteLength;
    if (byteSize + characterByteSize > limit) break;
    result.push(character);
    byteSize += characterByteSize;
  }
  return result.join('');
}

export function sanitizeEvidenceDisplayName(value: string | null | undefined, fallback: string): string {
  const clean = (candidate: string) => candidate
    .slice(0, 4_096)
    .normalize('NFC')
    .replace(FORBIDDEN_DISPLAY_CHARACTERS, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+$/u, '');
  const safeFallback = clean(fallback);
  if (!safeFallback) throw new EvidenceError('EVIDENCE_DISPLAY_NAME_INVALID');
  const normalized = clean(value ?? '') || safeFallback;
  const truncated = truncateUtf8(normalized, MAX_DISPLAY_NAME_BYTES).trim();
  if (!truncated) throw new EvidenceError('EVIDENCE_DISPLAY_NAME_INVALID');
  return truncated;
}

export function canonicalEvidenceDisplayName(
  kind: EvidenceKind,
  value: string | null | undefined,
): string {
  if (kind === 'PHOTO') return 'evidence.jpg';
  if (kind === 'SIGNATURE') return 'signature.png';
  const sanitized = sanitizeEvidenceDisplayName(value, 'document.pdf');
  const withoutExtension = sanitized.toLocaleLowerCase('en-US').endsWith(PDF_EXTENSION)
    ? sanitized.slice(0, -PDF_EXTENSION.length).trim()
    : sanitized;
  const base = truncateUtf8(withoutExtension || 'document', MAX_DISPLAY_NAME_BYTES - PDF_EXTENSION.length)
    .trim()
    .replace(/[. ]+$/u, '') || 'document';
  return `${base}${PDF_EXTENSION}`;
}

function validatedExternalPdfSize(size: number | null | undefined): number {
  if (!Number.isFinite(size) || !Number.isInteger(size) || (size ?? 0) < 1) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  if (size! > MAX_EVIDENCE_BYTES) throw new EvidenceError('EVIDENCE_OVERSIZE');
  return size!;
}

export async function collectBoundedEvidenceBytes(
  chunks: AsyncIterable<Uint8Array>,
  declaredByteSize: number,
  maxByteSize = MAX_EVIDENCE_BYTES,
): Promise<Uint8Array> {
  if (!Number.isInteger(maxByteSize) || maxByteSize < 1) {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  validatedExternalPdfSize(declaredByteSize);
  if (declaredByteSize > maxByteSize) throw new EvidenceError('EVIDENCE_OVERSIZE');
  const collected: Uint8Array[] = [];
  let byteSize = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength < 1) {
      throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    }
    byteSize += chunk.byteLength;
    if (byteSize > maxByteSize) throw new EvidenceError('EVIDENCE_OVERSIZE');
    if (byteSize > declaredByteSize) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    collected.push(new Uint8Array(chunk));
  }
  if (byteSize !== declaredByteSize) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  const output = new Uint8Array(byteSize);
  let offset = 0;
  for (const chunk of collected) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export type OwnedTransientPlaintext = {
  name: string;
  exists: boolean;
  delete(): void;
};

export function deleteOwnedPlaintextWithRetry(
  entry: Pick<OwnedTransientPlaintext, 'exists' | 'delete'>,
  maxDeleteAttempts = 2,
): { absent: boolean; removed: boolean } {
  if (!Number.isInteger(maxDeleteAttempts) || maxDeleteAttempts < 1 || maxDeleteAttempts > 3) {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  const existed = entry.exists;
  for (let attempt = 0; entry.exists && attempt < maxDeleteAttempts; attempt += 1) {
    try { entry.delete(); } catch { /* bounded retry */ }
  }
  return { absent: !entry.exists, removed: existed && !entry.exists };
}

export function sweepOwnedTransientPlaintext(
  entries: readonly OwnedTransientPlaintext[],
  maxDeleteAttempts = 2,
): { removed: number; remaining: number; ignored: number } {
  if (!Number.isInteger(maxDeleteAttempts) || maxDeleteAttempts < 1 || maxDeleteAttempts > 3) {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  let removed = 0;
  let remaining = 0;
  let ignored = 0;
  for (const entry of entries) {
    if (!SAFE_TRANSIENT_PLAINTEXT_NAME.test(entry.name)) {
      ignored += 1;
      continue;
    }
    const outcome = deleteOwnedPlaintextWithRetry(entry, maxDeleteAttempts);
    if (!outcome.absent) remaining += 1;
    else if (outcome.removed) removed += 1;
  }
  return { removed, remaining, ignored };
}

export type ExternalPdfDocumentAsset = {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
  size?: number | null;
};

export type OwnedPdfDocument = CanonicalEvidenceInspection & {
  ownedUri: string;
  displayName: string;
  mimeType: 'application/pdf';
};

/**
 * Establishes the ownership boundary before returning any document reference.
 * The provider URI is call-local and is never present in the returned object.
 */
export async function importPdfDocumentToOwnedCache(input: {
  asset: ExternalPdfDocumentAsset;
  allocateOwnedUri(): string;
  copyImmediately(sourceUri: string, ownedUri: string, declaredByteSize: number): Promise<void>;
  readOwnedBytes(ownedUri: string): Promise<Uint8Array>;
  isOwnedUri(uri: string): boolean;
  cleanupPickerCopy(uri: string): Promise<void>;
  deleteOwnedUri(uri: string): Promise<void>;
}): Promise<OwnedPdfDocument> {
  const sourceUri = input.asset.uri;
  const sourceMimeType = input.asset.mimeType;
  const sourceDisplayName = input.asset.name;
  const sourceByteSize = input.asset.size;
  let declaredByteSize = 0;
  let preflightFailure: EvidenceError | null = null;
  try {
    if (!sourceUri || sourceMimeType !== 'application/pdf') {
      throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    }
    declaredByteSize = validatedExternalPdfSize(sourceByteSize);
  } catch (error) {
    preflightFailure = error instanceof EvidenceError
      ? error
      : new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  if (preflightFailure) {
    try { await input.cleanupPickerCopy(sourceUri); } catch {
      throw new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    }
    throw preflightFailure;
  }
  let ownedUri: string | null = null;
  let result: OwnedPdfDocument | null = null;
  let failure: EvidenceError | null = null;
  try {
    ownedUri = input.allocateOwnedUri();
    if (!input.isOwnedUri(ownedUri) || ownedUri === sourceUri) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    await input.copyImmediately(sourceUri, ownedUri, declaredByteSize);
    const inspected = inspectExactPdf(await input.readOwnedBytes(ownedUri));
    if (inspected.byteSize !== declaredByteSize) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    result = {
      ...inspected,
      ownedUri,
      displayName: canonicalEvidenceDisplayName('FILE', sourceDisplayName),
    };
  } catch (error) {
    failure = error instanceof EvidenceError
      ? error
      : new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  try {
    await input.cleanupPickerCopy(sourceUri);
  } catch {
    failure = new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
  }
  if (failure || !result) {
    try {
      if (ownedUri && input.isOwnedUri(ownedUri) && ownedUri !== sourceUri) {
        await input.deleteOwnedUri(ownedUri);
      }
    } catch {
      failure = new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    }
    throw failure ?? new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  return result;
}
