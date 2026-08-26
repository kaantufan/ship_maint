import { EvidenceError } from './types';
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
