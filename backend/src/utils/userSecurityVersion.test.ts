import { describe, expect, it } from 'vitest';
import {
    INITIAL_USER_SECURITY_VERSION,
    isUserSecurityVersionCurrent,
} from './userAuthorizationVersion';

describe('durable user security version', () => {
    it('keeps pre-epoch access tokens compatible only at the initial version', () => {
        expect(isUserSecurityVersionCurrent(undefined, INITIAL_USER_SECURITY_VERSION)).toBe(true);
        expect(isUserSecurityVersionCurrent(undefined, INITIAL_USER_SECURITY_VERSION + 1)).toBe(false);
    });

    it('requires an exact positive safe-integer epoch for current tokens', () => {
        expect(isUserSecurityVersionCurrent(2, 2)).toBe(true);
        for (const candidate of [1, 3, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2', null]) {
            expect(isUserSecurityVersionCurrent(candidate, 2)).toBe(false);
        }
    });

    it('fails closed for an invalid database epoch', () => {
        expect(isUserSecurityVersionCurrent(1, 0)).toBe(false);
        expect(isUserSecurityVersionCurrent(1, Number.NaN)).toBe(false);
    });
});
