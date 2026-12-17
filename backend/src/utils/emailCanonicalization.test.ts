import { describe, expect, it } from 'vitest';
import { canonicalizeEmail, isCanonicalEmail, registrationMailboxKey } from './emailCanonicalization';

describe('canonical email contract', () => {
  it('trims and lower-cases without removing plus tags', () => {
    expect(canonicalizeEmail('  User+Tag@Example.COM  ')).toBe('user+tag@example.com');
    expect(canonicalizeEmail('member+ops@example.com')).toBe('member+ops@example.com');
  });

  it('accepts valid Unicode local parts and domains while rejecting controls', () => {
    expect(canonicalizeEmail(' Üser@example.com ')).toBe('üser@example.com');
    expect(canonicalizeEmail('foo@例え.テスト')).toBe('foo@例え.テスト');
    expect(canonicalizeEmail('user\u200b@example.com')).toBeNull();
    expect(canonicalizeEmail('not-an-email')).toBeNull();
  });

  it('folds registration mailbox aliases without changing the login identity', () => {
    const key = (email: string) => registrationMailboxKey(canonicalizeEmail(email)!);
    expect(key('ad+x@gmail.com')).toBe('ad@gmail.com');
    expect(key('a.d@googlemail.com')).toBe('ad@gmail.com');
    expect(key('AD@gmail.com')).toBe('ad@gmail.com');
    expect(key('ad+x@company.com')).toBe('ad@company.com');
    expect(key('a.d@company.com')).toBe('a.d@company.com');
    expect(key('+x@company.com')).toBe('+x@company.com');
    expect(canonicalizeEmail('A.D+x@GoogleMail.com')).toBe('a.d+x@googlemail.com');
  });

  it('never treats a non-string or empty value as an identity', () => {
    expect(canonicalizeEmail(null)).toBeNull();
    expect(canonicalizeEmail('   ')).toBeNull();
    expect(isCanonicalEmail('valid@example.com')).toBe(true);
    expect(isCanonicalEmail(' valid@example.com ')).toBe(false);
  });
});
