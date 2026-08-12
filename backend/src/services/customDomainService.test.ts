import { describe, expect, it } from 'vitest';
import {
  CustomDomainError,
  createOwnershipChallenge,
  digestOwnershipChallenge,
  normalizeCustomDomain,
  transitionDomainStatus,
  verifyOwnershipChallenge,
} from './customDomainService';

describe('custom domain lifecycle contract', () => {
  it('normalizes IDNA and rejects wildcards, private hosts, and platform hosts', () => {
    expect(normalizeCustomDomain('  Bücher.Example.com.  ', 'neryth.example')).toBe('xn--bcher-kva.example.com');
    for (const value of ['*.example.com', 'http://example.com', 'localhost', '127.0.0.1', 'admin.neryth.example']) {
      expect(() => normalizeCustomDomain(value, 'neryth.example')).toThrow(CustomDomainError);
    }
  });

  it('creates a purpose-bound, expiring challenge without storing the raw token', () => {
    const challenge = createOwnershipChallenge('company-1', 'example.com', new Date('2026-08-12T10:00:00.000Z'), 600, () => Buffer.alloc(32, 7));
    expect(challenge.token).toHaveLength(64);
    expect(challenge.digest).toBe(digestOwnershipChallenge(challenge.token, 'company-1', 'example.com'));
    expect(challenge.digest).not.toContain(challenge.token);
    expect(challenge.expiresAt.toISOString()).toBe('2026-08-12T10:10:00.000Z');
  });

  it('is fail-closed for expiry, wrong tenant/domain, and replay', () => {
    const now = new Date('2026-08-12T10:00:00.000Z');
    const challenge = createOwnershipChallenge('company-1', 'example.com', now, 600, () => Buffer.alloc(32, 8));
    expect(verifyOwnershipChallenge(challenge, challenge.token, 'company-1', 'example.com', now)).toBe(true);
    expect(verifyOwnershipChallenge(challenge, challenge.token, 'company-1', 'example.com', now)).toBe(false);
    expect(verifyOwnershipChallenge(challenge, challenge.token, 'company-2', 'example.com', now)).toBe(false);
    expect(verifyOwnershipChallenge(challenge, challenge.token, 'company-1', 'other.example', now)).toBe(false);
    expect(verifyOwnershipChallenge(challenge, challenge.token, 'company-1', 'example.com', new Date('2026-08-12T10:11:00.000Z'))).toBe(false);
  });

  it('allows only the documented forward state transitions and revocation rollback', () => {
    expect(transitionDomainStatus('PENDING_OWNERSHIP', 'OWNERSHIP_VERIFIED')).toBe('OWNERSHIP_VERIFIED');
    expect(transitionDomainStatus('OWNERSHIP_VERIFIED', 'TLS_PENDING')).toBe('TLS_PENDING');
    expect(transitionDomainStatus('TLS_PENDING', 'ACTIVE')).toBe('ACTIVE');
    expect(transitionDomainStatus('ACTIVE', 'REVOKED')).toBe('REVOKED');
    expect(() => transitionDomainStatus('REVOKED', 'ACTIVE')).toThrow(CustomDomainError);
    expect(() => transitionDomainStatus('PENDING_OWNERSHIP', 'ACTIVE')).toThrow(CustomDomainError);
  });
});
