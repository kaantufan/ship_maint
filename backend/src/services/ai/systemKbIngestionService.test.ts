import type { Prisma } from '@prisma/client';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  chunkSystemKbMarkdown,
  ingestSystemKbDocument,
  sha256Text,
  type SystemKbDocumentCreateRow,
  type SystemKbDocumentRow,
  type SystemKbIngestionDb,
} from './systemKbIngestionService';

const markdown = `# Neryth Guide\n\n## Login\nUse the safe login flow.\n\n## Offline\nWeb mutations require a connection.`;

describe('system KB ingestion', () => {
  it('exposes narrow Prisma result types for ingestion delegates', () => {
    expectTypeOf<SystemKbIngestionDb['systemKbDocument']['findUnique']>()
      .returns.resolves.toMatchTypeOf<SystemKbDocumentRow | null>();
    expectTypeOf<SystemKbIngestionDb['systemKbDocument']['create']>()
      .returns.resolves.toMatchTypeOf<SystemKbDocumentCreateRow>();
    expectTypeOf<SystemKbIngestionDb['systemKbDocument']['updateMany']>()
      .returns.resolves.toMatchTypeOf<Prisma.BatchPayload>();
    expectTypeOf<SystemKbIngestionDb['systemKbChunk']['createMany']>()
      .returns.resolves.toMatchTypeOf<Prisma.BatchPayload>();
  });

  it('chunks markdown by headings and preserves source anchors', () => {
    expect(chunkSystemKbMarkdown(markdown)).toEqual([
      { ordinal: 0, heading: 'Login', content: '## Login\nUse the safe login flow.' },
      { ordinal: 1, heading: 'Offline', content: '## Offline\nWeb mutations require a connection.' },
    ]);
  });

  it('binds ingestion to source hash/version and is idempotent', async () => {
    const existing = {
      id: 'doc-1', slug: 'guide', language: 'en', version: '1.0.0',
      sourceSha256: sha256Text(markdown), status: 'ACTIVE',
    };
    const db = {
      systemKbDocument: {
        findUnique: vi.fn().mockResolvedValue(existing),
        create: vi.fn(), updateMany: vi.fn(),
      },
      systemKbChunk: { deleteMany: vi.fn(), createMany: vi.fn() },
      $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(db)),
    };
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'en', version: '1.0.0', title: 'Guide', markdown,
    })).resolves.toMatchObject({ id: 'doc-1', unchanged: true });
    expect(db.systemKbChunk.createMany).not.toHaveBeenCalled();
  });

  it('fails closed when the declared source hash does not match content', async () => {
    const db = { systemKbDocument: { findUnique: vi.fn() } };
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'en', version: '1.0.0', title: 'Guide', markdown,
      sourceSha256: '0'.repeat(64),
    })).rejects.toMatchObject({ code: 'SYSTEM_KB_SOURCE_HASH_MISMATCH' });
  });

  it('rejects remote includes and unsupported language/status values', async () => {
    const db = { systemKbDocument: { findUnique: vi.fn() } };
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'en', version: '1.0.0', title: 'Guide', markdown: `${markdown}\nhttp://example.com/remote`,
    })).rejects.toMatchObject({ code: 'SYSTEM_KB_REMOTE_INCLUDE' });
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'xx', version: '1.0.0', title: 'Guide', markdown,
    })).rejects.toMatchObject({ code: 'SYSTEM_KB_LANGUAGE_INVALID' });
  });
});
