import { EvidenceError, type CanonicalEvidenceInspection } from './types';
import { inspectExactPdf } from './pdf';

const FORBIDDEN_DISPLAY_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069/:\\]/gu;
const MAX_DISPLAY_NAME_BYTES = 255;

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

export type ExternalPdfDocumentAsset = {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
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
  copyImmediately(sourceUri: string, ownedUri: string): Promise<void>;
  readOwnedBytes(ownedUri: string): Promise<Uint8Array>;
  isOwnedUri(uri: string): boolean;
  cleanupPickerCopy(uri: string): Promise<void>;
  deleteOwnedUri(uri: string): Promise<void>;
}): Promise<OwnedPdfDocument> {
  if (!input.asset.uri || (input.asset.mimeType && input.asset.mimeType !== 'application/pdf')) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  const ownedUri = input.allocateOwnedUri();
  if (!input.isOwnedUri(ownedUri) || ownedUri === input.asset.uri) {
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  let copied = false;
  try {
    await input.copyImmediately(input.asset.uri, ownedUri);
    copied = true;
    const inspected = inspectExactPdf(await input.readOwnedBytes(ownedUri));
    await input.cleanupPickerCopy(input.asset.uri);
    return {
      ...inspected,
      ownedUri,
      displayName: sanitizeEvidenceDisplayName(input.asset.name, 'document.pdf'),
    };
  } catch (error) {
    if (copied) {
      try { await input.deleteOwnedUri(ownedUri); } catch { /* caller still receives a fail-closed import error */ }
    }
    if (error instanceof EvidenceError) throw error;
    throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED', error);
  }
}
