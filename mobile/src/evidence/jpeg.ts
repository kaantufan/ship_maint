import { sha256 } from '@noble/hashes/sha256';
import { EvidenceError, MAX_EVIDENCE_BYTES } from './types';

const FORBIDDEN_MARKERS = new Set([0xe1, 0xed]);
const FORBIDDEN_TEXT = [
  'Exif\u0000\u0000',
  'http://ns.adobe.com/xap',
  'http://ns.adobe.com/xmp',
  'Photoshop 3.0',
  'GPSLatitude',
  'GPSLongitude',
  'IPTC',
];

function containsAscii(bytes: Uint8Array, value: string): boolean {
  const needle = new TextEncoder().encode(value);
  outer: for (let offset = 0; offset <= bytes.length - needle.length; offset += 1) {
    for (let index = 0; index < needle.length; index += 1) {
      if (bytes[offset + index] !== needle[index]) continue outer;
    }
    return true;
  }
  return false;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function inspectSanitizedJpeg(bytes: Uint8Array): {
  mimeType: 'image/jpeg';
  byteSize: number;
  sha256: string;
  metadataProtection: 'PHOTO_REENCODED_METADATA_REMOVED';
} {
  if (bytes.byteLength < 4 || bytes.byteLength > MAX_EVIDENCE_BYTES) {
    throw new EvidenceError(bytes.byteLength > MAX_EVIDENCE_BYTES ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }

  let offset = 2;
  let reachedScan = false;
  while (offset < bytes.length - 2) {
    if (bytes[offset] !== 0xff) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === undefined) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    if (marker === 0xd9) break;
    if (marker === 0xda) {
      reachedScan = true;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (FORBIDDEN_MARKERS.has(marker)) throw new EvidenceError('EVIDENCE_METADATA_PRESENT');
    if (offset + 2 > bytes.length) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (length < 2 || offset + length > bytes.length) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    offset += length;
  }
  if (!reachedScan) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');

  if (FORBIDDEN_TEXT.some((needle) => containsAscii(bytes, needle))) {
    throw new EvidenceError('EVIDENCE_METADATA_PRESENT');
  }
  return {
    mimeType: 'image/jpeg',
    byteSize: bytes.byteLength,
    sha256: hex(sha256(bytes)),
    metadataProtection: 'PHOTO_REENCODED_METADATA_REMOVED',
  };
}
