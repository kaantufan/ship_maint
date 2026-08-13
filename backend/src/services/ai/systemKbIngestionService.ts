import { createHash } from 'node:crypto';
import type { Prisma, SystemKbDocument } from '@prisma/client';

export const SYSTEM_KB_LANGUAGES = ['en', 'tr', 'de', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'zh', 'ar'] as const;
export type SystemKbLanguage = typeof SYSTEM_KB_LANGUAGES[number];

export class SystemKbIngestionError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'SystemKbIngestionError';
    this.code = code;
  }
}

export type SystemKbChunkInput = {
  ordinal: number;
  heading: string;
  content: string;
};

export type SystemKbIngestionInput = {
  slug: string;
  language: string;
  version: string;
  title: string;
  markdown: string;
  sourceSha256?: string;
  embeddingModel?: string;
};

export type SystemKbDocumentRow = Pick<SystemKbDocument, 'id' | 'sourceSha256'>;
export type SystemKbDocumentCreateRow = Pick<SystemKbDocument, 'id'>;

export interface SystemKbIngestionDb {
  systemKbDocument: {
    findUnique(args: Prisma.SystemKbDocumentFindUniqueArgs): Promise<SystemKbDocumentRow | null>;
    create(args: Prisma.SystemKbDocumentCreateArgs): Promise<SystemKbDocumentCreateRow>;
    updateMany(args: Prisma.SystemKbDocumentUpdateManyArgs): Promise<Prisma.BatchPayload>;
  };
  systemKbChunk: {
    createMany(args: Prisma.SystemKbChunkCreateManyArgs): Promise<Prisma.BatchPayload>;
  };
  $transaction?<T>(callback: (tx: SystemKbIngestionDb) => Promise<T>): Promise<T>;
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function validateMetadata(input: SystemKbIngestionInput): asserts input is SystemKbIngestionInput & { language: SystemKbLanguage } {
  if (!/^[a-z0-9][a-z0-9-]{1,95}$/.test(input.slug)) throw new SystemKbIngestionError('SYSTEM_KB_SLUG_INVALID');
  if (!SYSTEM_KB_LANGUAGES.includes(input.language as SystemKbLanguage)) throw new SystemKbIngestionError('SYSTEM_KB_LANGUAGE_INVALID');
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/.test(input.version)) throw new SystemKbIngestionError('SYSTEM_KB_VERSION_INVALID');
  if (!input.title.trim() || input.title.length > 240) throw new SystemKbIngestionError('SYSTEM_KB_TITLE_INVALID');
  if (!input.markdown.trim() || input.markdown.length > 2_000_000) throw new SystemKbIngestionError('SYSTEM_KB_CONTENT_INVALID');
  if (/(^|[\s("'])https?:\/\/|<\s*script\b|<\s*iframe\b/i.test(input.markdown)) {
    throw new SystemKbIngestionError('SYSTEM_KB_REMOTE_INCLUDE', 'Remote includes and active HTML are not ingested.');
  }
}

/** Split a local Markdown document into heading-anchored, deterministic chunks. */
export function chunkSystemKbMarkdown(markdown: string): SystemKbChunkInput[] {
  const normalized = markdown.replace(/\r\n?/g, '\n').trim();
  const headings = [...normalized.matchAll(/^##\s+(.+?)\s*$/gm)];
  if (headings.length === 0) {
    const heading = normalized.match(/^#\s+(.+?)\s*$/m)?.[1]?.trim() || 'Document';
    return [{ ordinal: 0, heading, content: normalized }];
  }
  return headings.map((match, index) => {
    const start = match.index ?? 0;
    const end = index + 1 < headings.length ? (headings[index + 1].index ?? normalized.length) : normalized.length;
    const content = normalized.slice(start, end).trim();
    return { ordinal: index, heading: match[1].trim(), content };
  }).filter((chunk) => chunk.content.length > 0);
}

function runTransaction<T>(db: SystemKbIngestionDb, callback: (tx: SystemKbIngestionDb) => Promise<T>): Promise<T> {
  return db.$transaction ? db.$transaction(callback) : callback(db);
}

export async function ingestSystemKbDocument(db: SystemKbIngestionDb, input: SystemKbIngestionInput): Promise<{ id: string; unchanged: boolean; chunkCount: number }> {
  validateMetadata(input);
  const sourceSha256 = sha256Text(input.markdown);
  if (input.sourceSha256 && input.sourceSha256 !== sourceSha256) {
    throw new SystemKbIngestionError('SYSTEM_KB_SOURCE_HASH_MISMATCH');
  }
  const chunks = chunkSystemKbMarkdown(input.markdown);
  if (chunks.length === 0) throw new SystemKbIngestionError('SYSTEM_KB_NO_CHUNKS');

  const existing = await db.systemKbDocument.findUnique({ where: { slug_language_version: { slug: input.slug, language: input.language, version: input.version } } });
  if (existing) {
    if (existing.sourceSha256 !== sourceSha256) throw new SystemKbIngestionError('SYSTEM_KB_SOURCE_HASH_MISMATCH');
    return { id: existing.id, unchanged: true, chunkCount: chunks.length };
  }

  return runTransaction(db, async (tx) => {
    const created = await tx.systemKbDocument.create({
      data: {
        slug: input.slug,
        language: input.language,
        title: input.title.trim(),
        version: input.version,
        sourceSha256,
        status: 'ACTIVE',
        publishedAt: new Date(),
        chunks: {
          create: chunks.map((chunk) => ({
            ordinal: chunk.ordinal,
            heading: chunk.heading,
            content: chunk.content,
            embeddingModel: input.embeddingModel || 'text-embedding-3-small',
            embeddingDimensions: 1536,
            contentSha256: sha256Text(chunk.content),
          })),
        },
      },
      select: { id: true },
    });
    await tx.systemKbDocument.updateMany({
      where: { slug: input.slug, language: input.language, status: 'ACTIVE', id: { not: created.id } },
      data: { status: 'RETIRED' },
    });
    return { id: created.id, unchanged: false, chunkCount: chunks.length };
  });
}
