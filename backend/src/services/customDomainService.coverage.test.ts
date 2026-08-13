import { describe, expect, it } from 'vitest';
import {
  createOwnershipChallenge,
  normalizeCustomDomain,
  transitionDomainStatus,
  verifyOwnershipChallenge,
} from './customDomainService';

describe('custom domain fail-closed branch coverage', () => {
  it.each([
    '', '.example.com', 'example..com', 'example.com..', 'bad_name.example.com', '-bad.example.com',
    'example', '10.0.0.1', '172.16.0.1', '192.168.1.1', '::1',
    'www.customer.example', 'api.customer.example', 'tenant.neryth.example',
  ])('rejects invalid, private, reserved, or platform-owned host %s', (host) => {
    expect(() => normalizeCustomDomain(host, 'neryth.example')).toThrow();
  });

  it('accepts a registrable customer subdomain and strips one terminal dot', () => {
    expect(normalizeCustomDomain('portal.customer.example.com.')).toBe('portal.customer.example.com');
  });

  it.each([
    ['', 'example.com', 600],
    ['company-1', '', 600],
    ['company-1', 'example.com', 59],
    ['company-1', 'example.com', 3601],
    ['company-1', 'example.com', 60.5],
  ] as const)('rejects invalid ownership challenge boundaries', (companyId, domain, ttlSeconds) => {
    expect(() => createOwnershipChallenge(companyId, domain, new Date(), ttlSeconds)).toThrow();
  });

  it('rejects insufficient randomness, empty tokens, digest length mismatch, and expiry', () => {
    expect(() => createOwnershipChallenge('company-1', 'example.com', new Date(), 600, () => Buffer.alloc(1)))
      .toThrow();
    const now = new Date('2026-08-12T10:00:00.000Z');
    const challenge = createOwnershipChallenge('company-1', 'example.com', now, 600, () => Buffer.alloc(32, 9));
    expect(verifyOwnershipChallenge(challenge, '', 'company-1', 'example.com', now)).toBe(false);
    expect(verifyOwnershipChallenge({ ...challenge, digest: '00' }, challenge.token, 'company-1', 'example.com', now)).toBe(false);
    expect(verifyOwnershipChallenge(challenge, challenge.token, 'company-1', 'example.com', challenge.expiresAt)).toBe(false);
  });

  it('allows failure recovery but rejects unknown status values', () => {
    expect(transitionDomainStatus('FAILED', 'PENDING_OWNERSHIP')).toBe('PENDING_OWNERSHIP');
    expect(() => transitionDomainStatus('UNKNOWN' as never, 'ACTIVE')).toThrow();
    expect(() => transitionDomainStatus('ACTIVE', 'UNKNOWN' as never)).toThrow();
  });
});
