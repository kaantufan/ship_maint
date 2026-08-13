import { describe, expect, it, vi } from 'vitest';
import { chunkSystemKbMarkdown, ingestSystemKbDocument, sha256Text } from './systemKbIngestionService';

function database(transaction = true) {
  const db = {
    systemKbDocument: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 'doc-new' }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    systemKbChunk: { createMany: vi.fn() },
  };
  return transaction
    ? { ...db, $transaction: vi.fn(async (callback: (tx: typeof db) => Promise<unknown>) => callback(db)) }
    : db;
}

describe('system KB ingestion branch coverage', () => {
  it('creates deterministic chunks and retires only older active versions', async () => {
    const db = database();
    const markdown = '# Guide\r\n\r\n## Safety\r\nNo remote content.';
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'en', version: '2.0', title: '  Safety Guide  ', markdown, embeddingModel: 'embedding-v1',
      sourceSha256: sha256Text(markdown),
    })).resolves.toEqual({ id: 'doc-new', unchanged: false, chunkCount: 1 });
    expect(db.systemKbDocument.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ title: 'Safety Guide', sourceSha256: sha256Text(markdown), chunks: { create: [expect.objectContaining({
        ordinal: 0, heading: 'Safety', embeddingModel: 'embedding-v1', embeddingDimensions: 1536,
      })] } }),
    }));
    expect(db.systemKbDocument.updateMany).toHaveBeenCalledWith({
      where: { slug: 'guide', language: 'en', status: 'ACTIVE', id: { not: 'doc-new' } },
      data: { status: 'RETIRED' },
    });
  });

  it('supports a database without a transaction helper and applies the default embedding model', async () => {
    const db = database(false);
    const markdown = '# One document';
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'tr', version: '1', title: 'Guide', markdown,
    })).resolves.toMatchObject({ unchanged: false, chunkCount: 1 });
    expect(db.systemKbDocument.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ chunks: { create: [expect.objectContaining({ heading: 'One document', embeddingModel: 'text-embedding-3-small' })] } }),
    }));
    expect(chunkSystemKbMarkdown('Plain text')).toEqual([{ ordinal: 0, heading: 'Document', content: 'Plain text' }]);
  });

  it.each([
    [{ slug: 'x' }, 'SYSTEM_KB_SLUG_INVALID'],
    [{ version: '!bad' }, 'SYSTEM_KB_VERSION_INVALID'],
    [{ title: ' ' }, 'SYSTEM_KB_TITLE_INVALID'],
    [{ title: 'a'.repeat(241) }, 'SYSTEM_KB_TITLE_INVALID'],
    [{ markdown: ' ' }, 'SYSTEM_KB_CONTENT_INVALID'],
    [{ markdown: '<iframe src="x"></iframe>' }, 'SYSTEM_KB_REMOTE_INCLUDE'],
  ])('rejects invalid metadata before touching storage', async (override, code) => {
    const db = database();
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'en', version: '1', title: 'Guide', markdown: '# Guide', ...override,
    })).rejects.toMatchObject({ code });
    expect(db.systemKbDocument.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a conflicting row at the composite identity', async () => {
    const db = database();
    db.systemKbDocument.findUnique.mockResolvedValue({ id: 'doc-old', sourceSha256: '0'.repeat(64) });
    await expect(ingestSystemKbDocument(db as never, {
      slug: 'guide', language: 'en', version: '1', title: 'Guide', markdown: '# Guide',
    })).rejects.toMatchObject({ code: 'SYSTEM_KB_SOURCE_HASH_MISMATCH' });
  });
});
