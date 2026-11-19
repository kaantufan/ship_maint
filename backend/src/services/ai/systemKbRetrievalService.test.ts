import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  retrieveSystemKb,
  type SystemKbRetrievalDb,
  type SystemKbRetrievedRow,
} from './systemKbRetrievalService';

describe('system KB retrieval', () => {
  it('exposes the exact selected Prisma row type', () => {
    expectTypeOf<SystemKbRetrievalDb['systemKbChunk']['findMany']>()
      .returns.resolves.toMatchTypeOf<SystemKbRetrievedRow[]>();
  });

  it('returns only active language-matched system sources with provenance', async () => {
    const db = {
      systemKbChunk: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'chunk-1', ordinal: 0, heading: 'Login', content: 'Reset your password from login.', document: { id: 'doc-1', slug: 'guide', title: 'Neryth Guide', version: '1.0.0', language: 'en', status: 'ACTIVE' } },
          { id: 'chunk-2', ordinal: 1, heading: 'Other', content: 'Unrelated content.', document: { id: 'doc-2', slug: 'old', title: 'Old', version: '0.9.0', language: 'en', status: 'RETIRED' } },
        ]),
      },
    };
    const results = await retrieveSystemKb(db as never, { query: 'password login', language: 'en' });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ sourceType: 'SYSTEM_KB', documentSlug: 'guide', version: '1.0.0', heading: 'Login' });
    expect(results[0]).not.toHaveProperty('companyId');
  });

  it('abstains when storage returns a malformed nullable document relation', async () => {
    const db = {
      systemKbChunk: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'chunk-1', ordinal: 0, heading: 'Login', content: 'Reset your password.', document: null },
        ]),
      },
    };
    await expect(retrieveSystemKb(db as never, { query: 'password', language: 'en' })).resolves.toEqual([]);
  });

  it('fails closed for empty query and invalid language', async () => {
    const db = { systemKbChunk: { findMany: vi.fn() } };
    await expect(retrieveSystemKb(db as never, { query: '', language: 'en' })).resolves.toEqual([]);
    await expect(retrieveSystemKb(db as never, { query: 'login', language: 'xx' })).rejects.toMatchObject({ code: 'SYSTEM_KB_LANGUAGE_INVALID' });
    expect(db.systemKbChunk.findMany).not.toHaveBeenCalled();
  });

  describe('prefix token matching', () => {
    const rowFor = (content: string) => ({
      systemKbChunk: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'c1', ordinal: 0, heading: 'Guide', content, document: { id: 'd1', slug: 'guide', title: 'Guide', version: '1.0.0', language: 'tr', status: 'ACTIVE' } },
        ]),
      },
    });

    it('matches Turkish suffix variants by a shared 5-letter prefix', async () => {
      const db = rowFor('iş emri tamamlama adımları');
      const results = await retrieveSystemKb(db as never, { query: 'iş emrini tamamlarım', language: 'tr' });
      // "emrini"~"emri", "tamamlarım"~"tamamlama"; "iş" is an exact match.
      expect(results[0]?.score).toBe(1);
    });

    it('folds Turkish dotted and dotless i so capitalised words still match', async () => {
      const db = rowFor('İş emri için ISI uyarısı');
      expect((await retrieveSystemKb(db as never, { query: 'iş ısı', language: 'tr' }))[0]?.score).toBe(1);
    });

    it('still requires an exact match for tokens shorter than 4 letters', async () => {
      const db = rowFor('oil pumps and valves');
      expect(await retrieveSystemKb(db as never, { query: 'pum', language: 'tr' })).toEqual([]);
      expect(await retrieveSystemKb(db as never, { query: 'oil', language: 'tr' })).toHaveLength(1);
    });

    it('ignores function words, so an off-topic question does not match on "how do I"', async () => {
      const db = rowFor('How do I reset my password? Open the sign-in page.');
      expect(await retrieveSystemKb(db as never, { query: 'how do I bake bread', language: 'tr' })).toEqual([]);
      expect(await retrieveSystemKb(db as never, { query: 'nasıl bir şey', language: 'tr' })).toEqual([]);
      const turkish = rowFor('Şifre sıfırlama için giriş sayfasını açın.');
      expect(await retrieveSystemKb(turkish as never, { query: 'kek için', language: 'tr' })).toEqual([]);
    });
  });

  it('breaks score ties in favour of the chunk whose heading matches the question', async () => {
    const document = { id: 'd1', slug: 'guide', title: 'Guide', version: '1.0.0', language: 'en', status: 'ACTIVE' };
    const db = {
      systemKbChunk: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'c1', ordinal: 0, heading: 'Roles', content: 'Managers can cancel a work order.', document },
          { id: 'c2', ordinal: 1, heading: 'How do I cancel a work order?', content: 'Open it and press Cancel.', document },
        ]),
      },
    };
    const results = await retrieveSystemKb(db as never, { query: 'cancel work order', language: 'en' });
    expect(results.map((r) => r.chunkId)).toEqual(['c2', 'c1']);
  });
});
