import { EvidenceError, MAX_EVIDENCE_BYTES } from './types';

/** Walk marker boundaries, including markers between progressive scans. */
function walkJpeg(bytes: Uint8Array, remove: (start: number, end: number) => void): void {
  if (bytes.byteLength < 4 || bytes.byteLength > MAX_EVIDENCE_BYTES) {
    throw new EvidenceError(bytes.byteLength > MAX_EVIDENCE_BYTES ? 'EVIDENCE_OVERSIZE' : 'EVIDENCE_FORMAT_INVALID');
  }
  const invalid = (): never => { throw new EvidenceError('EVIDENCE_FORMAT_INVALID'); };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) invalid();
  let offset = 2;
  let inScan = false;
  let sawScan = false;
  while (offset < bytes.byteLength) {
    if (inScan && bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    if (bytes[offset] !== 0xff) invalid();
    const markerStart = offset;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) invalid();
    const marker = bytes[offset++]!;
    if (marker === 0x00) {
      // A literal entropy byte is exactly FF00; marker fill cannot prefix it.
      if (!inScan || offset - markerStart !== 2) invalid();
      continue;
    }
    if (marker >= 0xd0 && marker <= 0xd7) {
      if (!inScan) invalid();
      continue;
    }
    if (marker === 0x01) continue; // TEM is a standalone marker.
    if (marker === 0xd9) {
      if (!sawScan || offset !== bytes.byteLength) invalid();
      return;
    }
    if (marker === 0xd8 || marker < 0xc0) invalid();
    inScan = false;
    if (offset + 2 > bytes.byteLength) invalid();
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (length < 2 || length > bytes.byteLength - offset) invalid();
    const end = offset + length;
    if (marker === 0xe1 || marker === 0xed) remove(markerStart, end);
    offset = end;
    if (marker === 0xda) {
      sawScan = true;
      inScan = true;
    }
  }
  invalid(); // Every accepted stream must end with an EOI marker.
}

/** Remove APP1/APP13 only after native pixel/orientation normalization. */
export function stripReencodedJpegMetadata(bytes: Uint8Array): Uint8Array {
  let removedBytes = 0;
  walkJpeg(bytes, (start, end) => { removedBytes += end - start; });
  if (removedBytes === 0) return bytes;

  // Two bounded linear passes avoid a per-segment allocation or retained metadata.
  const sanitized = new Uint8Array(bytes.byteLength - removedBytes);
  let sourceOffset = 0;
  let targetOffset = 0;
  walkJpeg(bytes, (start, end) => {
    sanitized.set(bytes.subarray(sourceOffset, start), targetOffset);
    targetOffset += start - sourceOffset;
    sourceOffset = end;
  });
  sanitized.set(bytes.subarray(sourceOffset), targetOffset);
  return sanitized;
}
