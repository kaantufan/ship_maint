import { describe, expect, it } from 'vitest';
import { canonicalizeEmail, isCanonicalEmail } from './emailCanonicalization';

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

  it('never treats a non-string or empty value as an identity', () => {
    expect(canonicalizeEmail(null)).toBeNull();
    expect(canonicalizeEmail('   ')).toBeNull();
    expect(isCanonicalEmail('valid@example.com')).toBe(true);
    expect(isCanonicalEmail(' valid@example.com ')).toBe(false);
  });
});
