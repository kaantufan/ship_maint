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
const BRACKETED_TEXT_PATTERN = /[\u005B\uFF3B][^\u005D\uFF3D\r\n]*[\u005D\uFF3D]/gu;
const SOURCE_MARKER_NAMESPACE_PATTERN = /^\[\s*Source/iu;
const VALID_SOURCE_MARKER_PATTERN = /^\[Source\s+(\d+)(?::[^\]\r\n]*)?\]$/iu;

function normalizeSanitizerInput(value: string): string {
  return value.normalize('NFKC').replace(FORMAT_CHARACTER_PATTERN, '');
}

export interface SourceMarkerCandidate {
  raw: string;
  index: number | null;
}

export function findSourceMarkerCandidates(value: string): SourceMarkerCandidate[] {
  return [...value.matchAll(BRACKETED_TEXT_PATTERN)]
    .flatMap(match => {
      const raw = match[0];
      const normalized = normalizeSanitizerInput(raw);
      if (!SOURCE_MARKER_NAMESPACE_PATTERN.test(normalized)) return [];

      // Only the exact ASCII namespace is trusted. Compatibility-equivalent,
      // missing-space, and other lookalike spellings are detected but invalid.
      const validMatch = raw === normalized
        ? raw.match(VALID_SOURCE_MARKER_PATTERN)
        : null;
      if (!validMatch) return [{ raw, index: null }];

      const index = Number(validMatch[1]);
      return [{
        raw,
        index: Number.isSafeInteger(index) ? index : null,
      }];
    });
}

export function neutralizeSourceMarkers(value: string): string {
  return value.replace(BRACKETED_TEXT_PATTERN, marker => (
    SOURCE_MARKER_NAMESPACE_PATTERN.test(normalizeSanitizerInput(marker))
      ? '[source-marker-removed]'
      : marker
  ));
}

export function canonicalizeSourceMarkers(value: string): string {
  return value.replace(BRACKETED_TEXT_PATTERN, marker => {
    const validMatch = marker.match(VALID_SOURCE_MARKER_PATTERN);
    if (!validMatch) return marker;
    return `[Source ${validMatch[1]}]`;
  });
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
