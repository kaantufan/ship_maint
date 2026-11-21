import { sha256 } from '@noble/hashes/sha256';
import { EvidenceError, MAX_EVIDENCE_BYTES, type CanonicalEvidenceInspection } from './types';

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_SIGNATURE_DIMENSION = 4_096;

type ParsedPng = {
  criticalChunks: Uint8Array[];
  hadAncillaryChunks: boolean;
};

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function parsePng(bytes: Uint8Array): ParsedPng {
  if (bytes.byteLength < PNG_SIGNATURE.byteLength + 12 || bytes.byteLength > MAX_EVIDENCE_BYTES) {
    throw new EvidenceError(bytes.byteLength > MAX_EVIDENCE_BYTES ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
  }
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }

  let offset = PNG_SIGNATURE.byteLength;
  let sawHeader = false;
  let sawImageData = false;
  let imageDataEnded = false;
  let sawEnd = false;
  let hadAncillaryChunks = false;
  const criticalChunks: Uint8Array[] = [];
  while (offset < bytes.byteLength) {
    if (offset + 12 > bytes.byteLength || sawEnd) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, bytes.byteLength - offset);
    const length = view.getUint32(0);
    const totalLength = length + 12;
    if (length > MAX_EVIDENCE_BYTES || offset + totalLength > bytes.byteLength) {
      throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    }
    const typeBytes = bytes.slice(offset + 4, offset + 8);
    if (typeBytes.some((byte) => byte < 0x41 || (byte > 0x5a && byte < 0x61) || byte > 0x7a)) {
      throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    }
    const type = new TextDecoder().decode(typeBytes);
    if ((typeBytes[2]! & 0x20) !== 0) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    const data = bytes.slice(offset + 8, offset + 8 + length);
    const expectedCrc = view.getUint32(8 + length);
    if (crc32(bytes.slice(offset + 4, offset + 8 + length)) !== expectedCrc) {
      throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    }
    const ancillary = (typeBytes[0]! & 0x20) !== 0;
    if (ancillary) {
      hadAncillaryChunks = true;
      if (sawImageData) imageDataEnded = true;
    } else {
      if (!['IHDR', 'IDAT', 'IEND'].includes(type)) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
      criticalChunks.push(bytes.slice(offset, offset + totalLength));
    }

    if (type === 'IHDR') {
      if (sawHeader || offset !== PNG_SIGNATURE.byteLength || length !== 13) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const width = header.getUint32(0);
      const height = header.getUint32(4);
      if (width < 1 || height < 1 || width > MAX_SIGNATURE_DIMENSION || height > MAX_SIGNATURE_DIMENSION
        || data[8] !== 8 || data[9] !== 6 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
      }
      sawHeader = true;
    } else if (type === 'IDAT') {
      if (!sawHeader || sawEnd || imageDataEnded || length < 1) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
      sawImageData = true;
    } else if (type === 'IEND') {
      if (!sawHeader || !sawImageData || length !== 0 || offset + totalLength !== bytes.byteLength) {
        throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
      }
      sawEnd = true;
    } else if (sawImageData) {
      imageDataEnded = true;
    }
    offset += totalLength;
  }
  if (!sawHeader || !sawImageData || !sawEnd) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  return { criticalChunks, hadAncillaryChunks };
}

export function sanitizeSignaturePngBytes(bytes: Uint8Array): Uint8Array {
  const parsed = parsePng(bytes);
  const byteSize = PNG_SIGNATURE.byteLength
    + parsed.criticalChunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const output = new Uint8Array(byteSize);
  output.set(PNG_SIGNATURE);
  let offset = PNG_SIGNATURE.byteLength;
  for (const chunk of parsed.criticalChunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export function inspectCanonicalSignaturePng(bytes: Uint8Array): CanonicalEvidenceInspection & {
  mimeType: 'image/png';
  metadataProtection: 'SIGNATURE_PNG_ANCILLARY_STRIPPED';
} {
  const parsed = parsePng(bytes);
  if (parsed.hadAncillaryChunks) throw new EvidenceError('EVIDENCE_METADATA_PRESENT');
  return {
    mimeType: 'image/png',
    byteSize: bytes.byteLength,
    sha256: hex(sha256(bytes)),
    metadataProtection: 'SIGNATURE_PNG_ANCILLARY_STRIPPED',
  };
}
