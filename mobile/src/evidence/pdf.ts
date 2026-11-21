import { sha256 } from '@noble/hashes/sha256';
import { EvidenceError, MAX_EVIDENCE_BYTES, type CanonicalEvidenceInspection } from './types';

const PDF_MAGIC = new TextEncoder().encode('%PDF-');
const PDF_EOF = new TextEncoder().encode('%%EOF');

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

function hasTerminalEof(bytes: Uint8Array): boolean {
  const lowerBound = Math.max(0, bytes.byteLength - 1_024);
  for (let offset = bytes.byteLength - PDF_EOF.byteLength; offset >= lowerBound; offset -= 1) {
    if (!PDF_EOF.every((byte, index) => bytes[offset + index] === byte)) continue;
    for (let index = offset + PDF_EOF.byteLength; index < bytes.byteLength; index += 1) {
      const byte = bytes[index]!;
      if (byte !== 0x00 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d && byte !== 0x20) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Validates only the bounded PDF transport envelope. It deliberately returns
 * the exact selected bytes and makes no claim that embedded PDF metadata was removed.
 */
export function inspectExactPdf(bytes: Uint8Array): CanonicalEvidenceInspection & {
  mimeType: 'application/pdf';
  metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM';
} {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_EVIDENCE_BYTES) {
    throw new EvidenceError(bytes.byteLength > MAX_EVIDENCE_BYTES ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
  }
  if (!startsWith(bytes, PDF_MAGIC)
    || bytes[5] === undefined || bytes[6] !== 0x2e || bytes[7] === undefined
    || bytes[5] < 0x31 || bytes[5] > 0x39 || bytes[7] < 0x30 || bytes[7] > 0x39
    || !hasTerminalEof(bytes)) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  return {
    mimeType: 'application/pdf',
    byteSize: bytes.byteLength,
    sha256: hex(sha256(bytes)),
    metadataProtection: 'PDF_EXACT_BYTES_NO_METADATA_CLEAN_CLAIM',
  };
}
