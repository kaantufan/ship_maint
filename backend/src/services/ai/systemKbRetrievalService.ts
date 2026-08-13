import type { Prisma } from '@prisma/client';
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

const systemKbChunkSelect = {
  id: true,
  ordinal: true,
  heading: true,
  content: true,
  document: {
    select: {
      id: true,
      slug: true,
      title: true,
      version: true,
      language: true,
      status: true,
    },
  },
} satisfies Prisma.SystemKbChunkSelect;

export type SystemKbRetrievedRow = Prisma.SystemKbChunkGetPayload<{
  select: typeof systemKbChunkSelect;
}>;

type SystemKbFindManyArgs = Pick<Prisma.SystemKbChunkFindManyArgs, 'where'> & {
  select: typeof systemKbChunkSelect;
};

export interface SystemKbRetrievalDb {
  systemKbChunk: {
    findMany(args: SystemKbFindManyArgs): Promise<SystemKbRetrievedRow[]>;
  };
}

function isSystemKbLanguage(value: string): value is SystemKbLanguage {
  return (SYSTEM_KB_LANGUAGES as readonly string[]).includes(value);
}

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
  if (!isSystemKbLanguage(input.language)) {
    throw new SystemKbRetrievalError('SYSTEM_KB_LANGUAGE_INVALID');
  }
  const language = input.language;
  if (!input.query.trim()) return [];
  const limit = Math.max(1, Math.min(Math.floor(input.limit ?? 5), 20));
  const rows = await db.systemKbChunk.findMany({
    where: { document: { language, status: 'ACTIVE' } },
    select: systemKbChunkSelect,
  });
  return rows.flatMap((row): SystemKbResult[] => {
    const document = row.document;
    if (!document || document.status !== 'ACTIVE' || document.language !== language) return [];
    const score = lexicalScore(input.query, `${row.heading}\n${row.content}`);
    if (score <= 0) return [];
    return [{
      sourceType: 'SYSTEM_KB',
      documentId: document.id,
      documentSlug: document.slug,
      title: document.title,
      version: document.version,
      language,
      chunkId: row.id,
      ordinal: row.ordinal,
      heading: row.heading,
      content: row.content,
      score,
    }];
  }).sort((a, b) => b.score - a.score || a.ordinal - b.ordinal).slice(0, limit);
}
