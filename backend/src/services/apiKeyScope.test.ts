import { describe, expect, it } from 'vitest';
import { companyIdFromApiKey, createApiKeyMaterial, normalizeApiKeyScope, prefixFromApiKey } from './apiKeyScope';

const FACILITY = '11111111-1111-4111-8111-111111111111';

describe('API key tenant and facility scope encoding', () => {
  it('fails legacy permissions closed to an empty facility set', () => {
    expect(normalizeApiKeyScope(['read', 42, 'write'])).toEqual({ version: 1, permissions: ['read', 'write'], facilityIds: [] });
    expect(normalizeApiKeyScope(null)).toEqual({ version: 1, permissions: [], facilityIds: [] });
  });

  it('deduplicates permissions and retains only canonical UUID facility scopes', () => {
    expect(normalizeApiKeyScope({ permissions: ['read', 'read', false], facilityIds: [FACILITY, FACILITY, 'facility-slug', 9] }))
      .toEqual({ version: 1, permissions: ['read'], facilityIds: [FACILITY] });
    expect(normalizeApiKeyScope({ permissions: 'read', facilityIds: FACILITY }))
      .toEqual({ version: 1, permissions: [], facilityIds: [] });
  });

  it('round-trips the tenant token and derives a log-safe prefix', () => {
    const material = createApiKeyMaterial('company_1-import');
    expect(material.rawKey).toMatch(/^gemi_[A-Za-z0-9_-]+_[0-9a-f]{64}$/);
    expect(material.prefix).toBe(prefixFromApiKey(material.rawKey));
    expect(companyIdFromApiKey(material.rawKey)).toBe('company_1-import');
  });

  it('rejects malformed, non-canonical, or unscoped key material', () => {
    for (const companyId of ['', 'bad company', 'a'.repeat(129)]) expect(() => createApiKeyMaterial(companyId)).toThrow();
    expect(companyIdFromApiKey('not-a-key')).toBeNull();
    expect(prefixFromApiKey('not-a-key')).toBeNull();
    const secret = 'a'.repeat(64);
    expect(companyIdFromApiKey(`gemi_Y29tcGFueS0x==_${secret}`)).toBeNull();
    expect(companyIdFromApiKey(`gemi_${Buffer.from('bad company').toString('base64url')}_${secret}`)).toBeNull();
  });
});
