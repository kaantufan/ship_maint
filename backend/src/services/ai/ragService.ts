/**
 * RAG Service — Sanitization Utilities (Legacy thin shim)
 *
 * The `chat()` flow has been moved to `chatService.ts` (provider-aware).
 * This file now exports only the prompt-injection sanitization helpers,
 * which are imported by `chatService.ts` to defend against direct and
 * indirect prompt injection attacks.
 *
 * History:
 *  - Pre-2026-05: full RAG chat impl with direct ollamaService calls (broken when AI_PROVIDER=openai).
 *  - 2026-05-02: refactored — chat/streamChat consolidated under chatService, only sanitize* kept.
 */

import logger from '../../config/logger';

// --- Prompt injection defense ---

const FORMAT_CHARACTER_PATTERN = /\p{Cf}/gu;
const SOURCE_MARKER_NAMESPACE_PATTERN = /^\[\s*Source/iu;
const VALID_SOURCE_MARKER_PATTERN = /^\[Source\s+(\d+)(?::[^\]\r\n]*)?\]$/iu;
const SOURCE_MARKER_OPENERS = new Set(['[', '［']);
const SOURCE_MARKER_CLOSERS = new Set([']', '］']);
const MAX_SOURCE_MARKER_CANDIDATE_CHARS = 256;

function normalizeSanitizerInput(value: string): string {
  return value.normalize('NFKC').replace(FORMAT_CHARACTER_PATTERN, '');
}

export interface SourceMarkerCandidate {
  raw: string;
  index: number | null;
}

interface LocatedSourceMarkerCandidate extends SourceMarkerCandidate {
  start: number;
  end: number;
}

function locateSourceMarkerCandidates(value: string): LocatedSourceMarkerCandidate[] {
  const candidates: LocatedSourceMarkerCandidate[] = [];
  const nextCloserAt = new Int32Array(value.length + 1);
  nextCloserAt.fill(-1);
  let nextCloser = -1;
  for (let position = value.length - 1; position >= 0; position -= 1) {
    if (SOURCE_MARKER_CLOSERS.has(value[position])) nextCloser = position;
    nextCloserAt[position] = nextCloser;
  }

  // Inspect every opener independently instead of consuming non-overlapping
  // bracket pairs. Nested wrappers such as [[Source1]] must not hide the inner
  // service-owned namespace.
  for (let start = 0; start < value.length; start += 1) {
    if (!SOURCE_MARKER_OPENERS.has(value[start])) continue;

    // Reject obvious non-namespace brackets before bounded normalization. The
    // compatibility probe handles fullwidth/styled "S" and format characters
    // while keeping an opener-only 32k payload linear.
    let probe = start + 1;
    let namespaceMayFollow = false;
    const probeLimit = Math.min(
      value.length,
      start + MAX_SOURCE_MARKER_CANDIDATE_CHARS,
    );
    while (probe < probeLimit) {
      const codePoint = value.codePointAt(probe);
      if (codePoint === undefined) break;
      const sourceCharacter = String.fromCodePoint(codePoint);
      const normalizedCharacter = normalizeSanitizerInput(sourceCharacter);
      if (normalizedCharacter === '' || /^\s+$/u.test(normalizedCharacter)) {
        probe += sourceCharacter.length;
        continue;
      }
      namespaceMayFollow = /^s/iu.test(normalizedCharacter);
      break;
    }
    if (!namespaceMayFollow) continue;

    const close = nextCloserAt[start + 1];
    const boundedEnd = Math.min(
      value.length,
      start + MAX_SOURCE_MARKER_CANDIDATE_CHARS,
    );
    const end = close >= 0 && close + 1 <= boundedEnd
      ? close + 1
      : boundedEnd;
    const raw = value.slice(start, end);
    const normalized = normalizeSanitizerInput(raw);
    if (!SOURCE_MARKER_NAMESPACE_PATTERN.test(normalized)) {
      const normalizedRemainder = normalized.startsWith('[')
        ? normalized.slice(1).trimStart().toLowerCase()
        : '';
      const namespaceWasTruncated = (
        close < 0
        || close + 1 > boundedEnd
      ) && normalizedRemainder.length > 0
        && 'source'.startsWith(normalizedRemainder);
      if (!namespaceWasTruncated) continue;
    }

    // Only the exact ASCII namespace is trusted. Compatibility-equivalent,
    // missing-space, nested, and other lookalike spellings are detected but invalid.
    const validMatch = raw === normalized
      ? raw.match(VALID_SOURCE_MARKER_PATTERN)
      : null;
    const parsedIndex = validMatch ? Number(validMatch[1]) : null;
    candidates.push({
      raw,
      index: parsedIndex !== null && Number.isSafeInteger(parsedIndex)
        ? parsedIndex
        : null,
      start,
      end,
    });
  }

  return candidates;
}

export function findSourceMarkerCandidates(value: string): SourceMarkerCandidate[] {
  return locateSourceMarkerCandidates(value).map(({ raw, index }) => ({ raw, index }));
}

export function neutralizeSourceMarkers(value: string): string {
  const ranges = locateSourceMarkerCandidates(value)
    .map(({ start, end }) => ({ start, end }))
    .sort((left, right) => left.start - right.start || right.end - left.end);
  if (ranges.length === 0) return value;

  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }

  let result = '';
  let cursor = 0;
  for (const range of merged) {
    result += `${value.slice(cursor, range.start)}[source-marker-removed]`;
    cursor = range.end;
  }
  return result + value.slice(cursor);
}

export function canonicalizeSourceMarkers(value: string): string {
  let result = value;
  const validCandidates = locateSourceMarkerCandidates(value)
    .filter(candidate => candidate.index !== null)
    .sort((left, right) => right.start - left.start);

  for (const candidate of validCandidates) {
    result = `${result.slice(0, candidate.start)}[Source ${candidate.index}]${result.slice(candidate.end)}`;
  }
  return result;
}

/**
 * Sanitize user input to mitigate prompt injection attacks.
 * Strips common injection patterns while preserving legitimate questions.
 */
/** Exported for A-06 */
export function sanitizeUserInput(input: string): string {
  let clean = normalizeSanitizerInput(input);

  // Strip attempts to override system prompt
  clean = clean.replace(/ignore\s+(all\s+)?(previous|above|prior)\s+(instructions|prompts|rules)/gi, '');
  clean = clean.replace(/you\s+are\s+now\s+(a|an|in)\b/gi, '');
  clean = clean.replace(/new\s+instructions?\s*:/gi, '');
  clean = clean.replace(/system\s*:\s*/gi, '');
  clean = clean.replace(/\[INST\]/gi, '');
  clean = clean.replace(/<\/?s>/gi, '');
  clean = clean.replace(/<<SYS>>|<\/SYS>>/gi, '');
  clean = neutralizeSourceMarkers(clean);

  // Strip markdown/HTML injection that could confuse the model
  clean = clean.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');

  // Limit length to prevent context stuffing
  if (clean.length > 2000) {
    clean = clean.slice(0, 2000);
    // Truncation is an intentional input-boundary normalization, not an
    // application failure. Keep the security signal in structured logs
    // without presenting expected hostile-input coverage as a warning.
    logger.info('User input truncated at the maximum length', {
      event: 'AI_INPUT_TRUNCATED',
      maxLength: 2000,
    });
  }

  return clean.trim();
}

/**
 * Sanitize document context to prevent indirect prompt injection
 * via poisoned documents in the vector store.
 */
/** Exported for A-06 */
export function sanitizeContext(context: string): string {
  // Compatibility-normalize and remove format characters before matching.
  // Provider normalization must never be able to create a dangerous phrase
  // only after this injection-defense boundary.
  let clean = normalizeSanitizerInput(context);

  // Strip instruction-like patterns from document content
  clean = clean.replace(/ignore\s+(all\s+)?(previous|above|prior)\s+(instructions|prompts|rules)/gi, '[removed]');
  clean = clean.replace(/you\s+must\s+now\b/gi, '[removed]');
  clean = clean.replace(/new\s+instructions?\s*:/gi, '[removed]');
  clean = clean.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');

  return clean;
}

/**
 * Sanitize an individual document chunk before trusted source markers are
 * added by the assembler. This keeps a poisoned manual from forging the
 * service-owned citation namespace.
 */
export function sanitizeDocumentContext(context: string): string {
  return neutralizeSourceMarkers(sanitizeContext(context));
}
