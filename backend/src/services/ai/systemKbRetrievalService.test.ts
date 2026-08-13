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
});
