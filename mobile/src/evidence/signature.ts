import { EvidenceError, MAX_EVIDENCE_BYTES } from './types';
import { createEvidenceDiagnostics, type EvidenceDiagnosticSink } from './diagnostics';
import { inspectCanonicalSignaturePng, sanitizeSignaturePngBytes } from './png';

export type SignaturePoint = Readonly<{ x: number; y: number; pressure?: number }>;
export type SignatureStroke = Readonly<{ points: readonly SignaturePoint[] }>;

const MAX_SIGNATURE_STROKES = 64;
const MAX_SIGNATURE_POINTS = 8_192;

export function validateSignatureStrokes(strokes: readonly SignatureStroke[]): void {
  if (strokes.length < 1 || strokes.length > MAX_SIGNATURE_STROKES) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  let points = 0;
  for (const stroke of strokes) {
    if (stroke.points.length < 2) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    points += stroke.points.length;
    if (points > MAX_SIGNATURE_POINTS) throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
    for (const point of stroke.points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)
        || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1
        || (point.pressure !== undefined
          && (!Number.isFinite(point.pressure) || point.pressure < 0 || point.pressure > 1))) {
        throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
      }
    }
  }
}

export function sanitizeSignaturePng(bytes: Uint8Array): Uint8Array {
  const sanitized = sanitizeSignaturePngBytes(bytes);
  inspectCanonicalSignaturePng(sanitized);
  return sanitized;
}

/**
 * Keeps strokes call-local. A UI renderer (for example react-native-view-shot
 * over react-native-svg) returns PNG bytes; only sanitized PNG bytes cross the
 * durable evidence boundary.
 */
export async function renderCanonicalSignaturePng(input: {
  strokes: readonly SignatureStroke[];
  renderPng(strokes: readonly SignatureStroke[]): Promise<Uint8Array>;
}): Promise<Uint8Array> {
  validateSignatureStrokes(input.strokes);
  const rendered = await input.renderPng(input.strokes);
  return sanitizeSignaturePng(rendered);
}

export async function persistCanonicalSignatureCapture(input: {
  renderedUri: string;
  destinationUri: string;
  isOwnedUri(uri: string): boolean;
  readRenderedBytes(uri: string): Promise<Uint8Array>;
  writeDestination(uri: string, bytes: Uint8Array): Promise<void>;
  verifyDestination(uri: string, expectedByteSize: number): Promise<boolean>;
  deleteRenderedSource(uri: string): Promise<void>;
  deleteDestination(uri: string): Promise<void>;
}): Promise<string> {
  let failure: EvidenceError | null = null;
  try {
    if (!input.isOwnedUri(input.renderedUri) || !input.isOwnedUri(input.destinationUri)
      || input.renderedUri === input.destinationUri) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    const canonical = sanitizeSignaturePng(await input.readRenderedBytes(input.renderedUri));
    await input.writeDestination(input.destinationUri, canonical);
    if (!await input.verifyDestination(input.destinationUri, canonical.byteLength)) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
  } catch (error) {
    failure = error instanceof EvidenceError
      ? error
      : new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
  }
  if (input.isOwnedUri(input.renderedUri)) {
    try {
      await input.deleteRenderedSource(input.renderedUri);
    } catch {
      failure = new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
    }
  }
  if (failure) {
    if (input.isOwnedUri(input.destinationUri)) {
      try { await input.deleteDestination(input.destinationUri); } catch {
        failure = new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
      }
    }
    throw failure;
  }
  return input.destinationUri;
}

/** Decode the native in-memory capture without relying on Node Buffer or web atob. */
export function decodeSignaturePngBase64(encoded: string): Uint8Array {
  const maximumEncodedLength = Math.ceil(MAX_EVIDENCE_BYTES / 3) * 4;
  if (typeof encoded !== 'string' || encoded.length < 4 || encoded.length % 4 !== 0) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  if (encoded.length > maximumEncodedLength) throw new EvidenceError('EVIDENCE_OVERSIZE');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const byteLength = encoded.length / 4 * 3 - padding;
  if (byteLength > MAX_EVIDENCE_BYTES) throw new EvidenceError('EVIDENCE_OVERSIZE');
  const digit = (index: number): number => {
    const code = encoded.charCodeAt(index);
    if (code >= 65 && code <= 90) return code - 65;
    if (code >= 97 && code <= 122) return code - 71;
    if (code >= 48 && code <= 57) return code + 4;
    if (code === 43) return 62;
    if (code === 47) return 63;
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  };
  // Validate the entire string before allocating decoded plaintext.
  for (let index = 0; index < encoded.length - padding; index += 1) digit(index);
  if ((padding === 2 && (digit(encoded.length - 3) & 15) !== 0)
    || (padding === 1 && (digit(encoded.length - 2) & 3) !== 0)) {
    throw new EvidenceError('EVIDENCE_FORMAT_INVALID');
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (let index = 0; index < encoded.length; index += 4) {
    const a = digit(index);
    const b = digit(index + 1);
    const c = index + 2 < encoded.length - padding ? digit(index + 2) : 0;
    const d = index + 3 < encoded.length - padding ? digit(index + 3) : 0;
    bytes[offset++] = (a << 2) | (b >>> 4);
    if (offset < byteLength) bytes[offset++] = ((b & 15) << 4) | (c >>> 2);
    if (offset < byteLength) bytes[offset++] = ((c & 3) << 6) | d;
  }
  return bytes;
}

/** Only canonical PNG bytes are written; no renderer tmp URI enters ownership. */
export async function persistCanonicalSignatureBytes(input: {
  renderedBytes: Uint8Array;
  destinationUri: string;
  isOwnedUri(uri: string): boolean;
  writeDestination(uri: string, bytes: Uint8Array): Promise<void>;
  verifyDestination(uri: string, expectedByteSize: number): Promise<boolean>;
  deleteDestination(uri: string): Promise<void>;
  diagnostic?: EvidenceDiagnosticSink;
}): Promise<string> {
  const diagnostic = createEvidenceDiagnostics(input.diagnostic);
  let canonical: Uint8Array | undefined;
  try {
    diagnostic.start('PREPARED_URI');
    if (!input.isOwnedUri(input.destinationUri)) throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    diagnostic.start('INSPECT');
    canonical = sanitizeSignaturePng(input.renderedBytes);
    diagnostic.start('WRITE');
    await input.writeDestination(input.destinationUri, canonical);
    if (!await input.verifyDestination(input.destinationUri, canonical.byteLength)) {
      throw new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    }
    diagnostic.finish();
    return input.destinationUri;
  } catch (error) {
    let failure = error instanceof EvidenceError ? error : new EvidenceError('EVIDENCE_PERSISTENCE_FAILED');
    diagnostic.fail(failure);
    if (input.isOwnedUri(input.destinationUri)) {
      diagnostic.start('CLEANUP');
      try { await input.deleteDestination(input.destinationUri); diagnostic.finish(); } catch {
        failure = new EvidenceError('EVIDENCE_PLAINTEXT_CLEANUP_FAILED');
        diagnostic.fail(failure);
      }
    }
    throw failure;
  } finally {
    canonical?.fill(0);
  }
}
