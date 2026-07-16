import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import {
    USER_ACCESS_TOKEN_AUDIENCE,
    USER_ACCESS_TOKEN_ISSUER,
    USER_ACCESS_TOKEN_VERIFY_OPTIONS,
    userAccessTokenSignOptions,
} from './userAccessTokenContract';

const TEST_SECRET = 'user-access-contract-test-secret';
const TEST_PAYLOAD = {
    userId: 'user-1',
    companyId: 'company-1',
    type: 'user',
};

describe('user access token contract', () => {
    it('pins HS256, issuer and audience for signing and verification', () => {
        const token = jwt.sign(
            TEST_PAYLOAD,
            TEST_SECRET,
            userAccessTokenSignOptions('15m'),
        );

        expect(jwt.decode(token, { complete: true })).toMatchObject({
            header: { alg: 'HS256' },
            payload: {
                iss: USER_ACCESS_TOKEN_ISSUER,
                aud: USER_ACCESS_TOKEN_AUDIENCE,
            },
        });
        expect(jwt.verify(token, TEST_SECRET, USER_ACCESS_TOKEN_VERIFY_OPTIONS)).toMatchObject(
            TEST_PAYLOAD,
        );
    });

    it.each([
        ['missing issuer', { algorithm: 'HS256', audience: USER_ACCESS_TOKEN_AUDIENCE }],
        ['wrong issuer', {
            algorithm: 'HS256',
            issuer: 'other-issuer',
            audience: USER_ACCESS_TOKEN_AUDIENCE,
        }],
        ['missing audience', { algorithm: 'HS256', issuer: USER_ACCESS_TOKEN_ISSUER }],
        ['wrong audience', {
            algorithm: 'HS256',
            issuer: USER_ACCESS_TOKEN_ISSUER,
            audience: 'other-audience',
        }],
        ['wrong algorithm', {
            algorithm: 'HS384',
            issuer: USER_ACCESS_TOKEN_ISSUER,
            audience: USER_ACCESS_TOKEN_AUDIENCE,
        }],
    ] as const)('rejects %s', (_caseName, signOptions) => {
        const token = jwt.sign(TEST_PAYLOAD, TEST_SECRET, signOptions);

        expect(() => jwt.verify(
            token,
            TEST_SECRET,
            USER_ACCESS_TOKEN_VERIFY_OPTIONS,
        )).toThrow();
    });
});
