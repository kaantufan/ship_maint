import { describe, expect, it } from 'vitest';
import { frontendReleaseSha } from './releaseIdentity';

describe('frontendReleaseSha', () => {
    it('accepts only an exact lowercase 40-character commit SHA', () => {
        expect(frontendReleaseSha('0123456789abcdef0123456789abcdef01234567')).toBe('0123456789abcdef0123456789abcdef01234567');
        expect(frontendReleaseSha('0123456789ABCDEF0123456789abcdef01234567')).toBeNull();
        expect(frontendReleaseSha('abc123')).toBeNull();
        expect(frontendReleaseSha('')).toBeNull();
        expect(frontendReleaseSha(undefined)).toBeNull();
    });

    it('reads the build-time value by default (unset in tests)', () => {
        expect(frontendReleaseSha()).toBeNull();
    });
});
