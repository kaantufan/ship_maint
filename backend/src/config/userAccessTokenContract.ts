import type { Algorithm, SignOptions, VerifyOptions } from 'jsonwebtoken';

export const USER_ACCESS_TOKEN_ISSUER = 'neryth-user';
export const USER_ACCESS_TOKEN_AUDIENCE = 'neryth-api';

export const USER_ACCESS_TOKEN_VERIFY_OPTIONS: Readonly<VerifyOptions> = Object.freeze({
    algorithms: ['HS256' as Algorithm],
    issuer: USER_ACCESS_TOKEN_ISSUER,
    audience: USER_ACCESS_TOKEN_AUDIENCE,
});

export function userAccessTokenSignOptions(
    expiresIn: SignOptions['expiresIn'],
): SignOptions {
    return {
        algorithm: 'HS256',
        issuer: USER_ACCESS_TOKEN_ISSUER,
        audience: USER_ACCESS_TOKEN_AUDIENCE,
        expiresIn,
    };
}
