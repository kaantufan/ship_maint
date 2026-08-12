import { SYSTEM_KB_LANGUAGES, type SystemKbLanguage } from './systemKbIngestionService';

export class SystemKbRetrievalError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'SystemKbRetrievalError';
    this.code = code;
  }
}

export type SystemKbResult = {
  sourceType: 'SYSTEM_KB';
  documentId: string;
  documentSlug: string;
  title: string;
  version: string;
  language: SystemKbLanguage;
  chunkId: string;
  ordinal: number;
  heading: string;
  content: string;
  score: number;
};

type SystemKbRetrievalDb = {
  systemKbChunk: {
    findMany(args: unknown): Promise<any[]>;
  };
};

function tokens(value: string): string[] {
  return value.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function lexicalScore(query: string, content: string): number {
  const queryTokens = [...new Set(tokens(query))];
  if (queryTokens.length === 0) return 0;
  const contentTokens = new Set(tokens(content));
  return queryTokens.filter((token) => contentTokens.has(token)).length / queryTokens.length;
}

/**
 * System KB is platform-owned. This query intentionally has no company or
 * facility predicate and projects an explicit sourceType so callers cannot
 * present it as a tenant manual.
 */
export async function retrieveSystemKb(
  db: SystemKbRetrievalDb,
  input: { query: string; language: string; limit?: number },
): Promise<SystemKbResult[]> {
  if (!SYSTEM_KB_LANGUAGES.includes(input.language as SystemKbLanguage)) {
    throw new SystemKbRetrievalError('SYSTEM_KB_LANGUAGE_INVALID');
  }
  if (!input.query.trim()) return [];
  const limit = Math.max(1, Math.min(Math.floor(input.limit ?? 5), 20));
  const rows = await db.systemKbChunk.findMany({
    where: { document: { language: input.language, status: 'ACTIVE' } },
    select: {
      id: true, ordinal: true, heading: true, content: true,
      document: { select: { id: true, slug: true, title: true, version: true, language: true, status: true } },
    },
  });
  return rows.filter((row) => row.document?.status === 'ACTIVE' && row.document?.language === input.language).map((row) => ({
    sourceType: 'SYSTEM_KB' as const,
    documentId: row.document.id,
    documentSlug: row.document.slug,
    title: row.document.title,
    version: row.document.version,
    language: row.document.language as SystemKbLanguage,
    chunkId: row.id,
    ordinal: row.ordinal,
    heading: row.heading,
    content: row.content,
    score: lexicalScore(input.query, `${row.heading}\n${row.content}`),
  })).filter((row) => row.score > 0).sort((a, b) => b.score - a.score || a.ordinal - b.ordinal).slice(0, limit);
}
