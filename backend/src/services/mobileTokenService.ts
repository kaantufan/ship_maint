import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import {
    isCurrentUserAuthorizationVersion,
    isLegacyUserAuthorizationVersion,
} from '../utils/userAuthorizationVersion';

const MOBILE_ISSUER = 'neryth-api';
const MOBILE_AUDIENCE = 'neryth-mobile';
const WORKSPACE_TTL_SECONDS = 5 * 60;
const CHALLENGE_TTL_SECONDS = 2 * 60;
const ACCESS_TTL_SECONDS = 15 * 60;
const PRIVACY_STATUS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
const MOBILE_TENANT_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER']);
export const MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH = 4_096;
export const MOBILE_CHALLENGE_TOKEN_MAX_LENGTH = 8_192;
const MOBILE_WORKSPACE_TOKEN_MAX_LENGTH = 4_096;
const MOBILE_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;

type TenantRole = 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
type MobileSessionAccountAccess = 'FULL' | 'READ_ONLY';

type LegacyMobileSessionClaims = {
    contractVersion?: undefined;
    accountAccess?: undefined;
    accountAccessRevision?: undefined;
};

type V2MobileSessionClaims = {
    contractVersion: 2;
    accountAccess: MobileSessionAccountAccess;
    accountAccessRevision: string;
};

type MobileSessionClaims = LegacyMobileSessionClaims | V2MobileSessionClaims;

type OpaqueEnvelope = {
    type: 'mobile_workspace' | 'mobile_challenge' | 'mobile_privacy_status';
    exp: number;
    iat: number;
    jti: string;
    [key: string]: unknown;
};

type MobileAccessClaimsBase = {
    type: 'mobile_access';
    clientType: 'MOBILE';
    companyId: string;
    userId: string;
    email: string;
    role: TenantRole;
    deviceId: string;
    deviceSessionId: string;
    /** Full server authorization fingerprint. This, never authzWireVersion, is authoritative. */
    authzVersion: string;
    authzWireVersion: number;
    iat: number;
    exp: number;
};

export type MobileAccessClaims = MobileAccessClaimsBase & MobileSessionClaims;

type MobileRefreshClaimsBase = {
    type: 'mobile_refresh';
    clientType: 'MOBILE';
    companyId: string;
    userId: string;
    deviceId: string;
    deviceSessionId: string;
    authzVersion: string;
    refreshGeneration: number;
    iat: number;
    exp: number;
};

export type MobileRefreshClaims = MobileRefreshClaimsBase & MobileSessionClaims;

type MobileAccessTokenInput = Omit<MobileAccessClaimsBase, 'type' | 'clientType' | 'authzWireVersion' | 'iat' | 'exp'>
    & MobileSessionClaims;
type MobileRefreshTokenInput = Omit<MobileRefreshClaimsBase, 'type' | 'clientType' | 'iat' | 'exp'>
    & MobileSessionClaims;

export type MobileLeaseClaims = {
    type: 'mobile_offline_lease';
    clientType: 'MOBILE';
    companyId: string;
    userId: string;
    facilityId: string;
    deviceId: string;
    deviceSessionId: string;
    leaseId: string;
    authzVersion: string;
    /** Required for protocol v2; intentionally absent from drain-only v1 tokens. */
    accountAccessRevision?: string;
    protocolVersion: number;
    iat: number;
    exp: number;
};

export interface WorkspaceTokenClaims extends OpaqueEnvelope {
    type: 'mobile_workspace';
    companyId: string;
    eligible: boolean;
}

export interface ChallengeTokenClaims extends OpaqueEnvelope {
    type: 'mobile_challenge';
    companyId: string;
    userId: string;
    deviceId: string;
    identifierHash: string;
    challengeDigest: string;
    eligible: boolean;
    installationId: string;
    deviceName: string;
    platform: 'IOS' | 'ANDROID';
    osVersion: string | null;
    appVersion: string | null;
    publicKey: string | null;
}

export interface MobilePrivacyStatusClaims extends OpaqueEnvelope {
    type: 'mobile_privacy_status';
    companyId: string;
    userId: string;
    deletionRequestId: string;
}

type SerializedWorkspaceTokenClaims = OpaqueEnvelope & {
    type: 'mobile_workspace';
    companyId: string;
    eligible: 0 | 1;
};
type SerializedChallengeTokenClaims = OpaqueEnvelope & {
    type: 'mobile_challenge';
    companyId: string;
    userId: string;
    deviceId: string;
    identifierHash: string;
    challengeDigest: string;
    eligible: 0 | 1;
    installationId: string;
    deviceName: string;
    platform: 'IOS' | 'ANDROID';
    osVersion: string | null;
    appVersion: string | null;
    publicKey: string | null;
};

export class MobileTokenError extends Error {
    constructor(message = 'Invalid or expired mobile token') {
        super(message);
        this.name = 'MobileTokenError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export function isValidMobileChallengePublicKey(value: unknown): value is string {
    return typeof value === 'string'
        && value.length > 0
        && value.length <= MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH
        && MOBILE_PUBLIC_KEY_PATTERN.test(value);
}

export function assertMobileChallengeTokenLength(token: string): void {
    if (token.length > MOBILE_CHALLENGE_TOKEN_MAX_LENGTH) {
        throw new MobileTokenError('Mobile challenge token exceeds the supported size');
    }
}

/**
 * Shared mobile DTOs require a positive signed 32-bit version. This is a stable
 * cache/mismatch signal only. Authorization always compares the complete
 * SHA-256 fingerprint carried in signed server tokens and current DB state.
 */
export function toMobileWireAuthzVersion(fingerprint: string): number {
    const digest = isCurrentUserAuthorizationVersion(fingerprint)
        ? fingerprint.slice('v2:'.length)
        : isLegacyUserAuthorizationVersion(fingerprint) ? fingerprint : null;
    if (!digest) {
        throw new MobileTokenError('Invalid authorization fingerprint');
    }
    const value = Buffer.from(digest, 'hex').readUInt32BE(0) & 0x7fffffff;
    return value || 1;
}

function assertString(value: unknown, field: string): asserts value is string {
    if (typeof value !== 'string' || value.length === 0) {
        throw new MobileTokenError(`Invalid ${field}`);
    }
}

function assertFingerprint(value: unknown): asserts value is string {
    if (!isCurrentUserAuthorizationVersion(value) && !isLegacyUserAuthorizationVersion(value)) {
        throw new MobileTokenError('Invalid authorization fingerprint');
    }
}

function assertCurrentFingerprint(value: unknown): asserts value is string {
    if (!isCurrentUserAuthorizationVersion(value)) {
        throw new MobileTokenError('Invalid current authorization fingerprint');
    }
}

function assertSha256Revision(value: unknown): asserts value is string {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
        throw new MobileTokenError('Invalid authorization revision');
    }
}

function assertMobileSessionClaims(
    value: Record<string, unknown>,
): asserts value is Record<string, unknown> & MobileSessionClaims {
    const hasContractVersion = value.contractVersion !== undefined;
    const hasAccountAccess = value.accountAccess !== undefined;
    const hasAccountAccessRevision = value.accountAccessRevision !== undefined;
    if (!hasContractVersion && !hasAccountAccess && !hasAccountAccessRevision) return;
    if (
        value.contractVersion !== 2
        || (value.accountAccess !== 'FULL' && value.accountAccess !== 'READ_ONLY')
    ) {
        throw new MobileTokenError('Invalid mobile session contract claims');
    }
    assertSha256Revision(value.accountAccessRevision);
}

export function createMobileTokenService(secret: string) {
    // Production secret strength is enforced by validateConfig(). Deriving
    // fixed-size, purpose-separated keys here keeps test/dev boot compatible.
    if (!secret) throw new Error('Mobile token secret is required');
    const encryptionKey = crypto.createHash('sha256').update(`neryth-mobile-encryption:${secret}`).digest();
    const signingKey = crypto.createHash('sha256').update(`neryth-mobile-signing:${secret}`).digest();

    function issueOpaque(payload: Omit<OpaqueEnvelope, 'iat' | 'jti'>, nowSeconds: number): string {
        const envelope = {
            ...payload,
            iat: nowSeconds,
            jti: crypto.randomUUID(),
        } as OpaqueEnvelope;
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
        const ciphertext = Buffer.concat([
            cipher.update(JSON.stringify(envelope), 'utf8'),
            cipher.final(),
        ]);
        const tag = cipher.getAuthTag();
        const unsigned = ['v1', iv.toString('base64url'), ciphertext.toString('base64url'), tag.toString('base64url')].join('.');
        const signature = crypto.createHmac('sha256', signingKey).update(unsigned).digest('base64url');
        return `${unsigned}.${signature}.m`;
    }

    function verifyOpaque<T extends OpaqueEnvelope>(token: string, expectedType: T['type'], nowSeconds: number): T {
        const maximumLength = expectedType === 'mobile_challenge'
            ? MOBILE_CHALLENGE_TOKEN_MAX_LENGTH
            : MOBILE_WORKSPACE_TOKEN_MAX_LENGTH;
        if (typeof token !== 'string' || token.length < 32 || token.length > maximumLength) throw new MobileTokenError();
        const parts = token.split('.');
        if (parts.length !== 6 || parts[0] !== 'v1' || parts[5] !== 'm') throw new MobileTokenError();
        const unsigned = parts.slice(0, 4).join('.');
        const expected = crypto.createHmac('sha256', signingKey).update(unsigned).digest();
        const supplied = Buffer.from(parts[4], 'base64url');
        if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) throw new MobileTokenError();
        try {
            const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(parts[1], 'base64url'));
            decipher.setAuthTag(Buffer.from(parts[3], 'base64url'));
            const plaintext = Buffer.concat([
                decipher.update(Buffer.from(parts[2], 'base64url')),
                decipher.final(),
            ]).toString('utf8');
            const payload = JSON.parse(plaintext) as T;
            if (payload.type !== expectedType || !Number.isInteger(payload.exp) || payload.exp <= nowSeconds) {
                throw new MobileTokenError();
            }
            return payload;
        } catch (error) {
            if (error instanceof MobileTokenError) throw error;
            throw new MobileTokenError();
        }
    }

    function signJwt(payload: Record<string, unknown>, nowSeconds: number, expiresInSeconds: number): string {
        return jwt.sign({
            ...payload,
            iat: nowSeconds,
            exp: nowSeconds + expiresInSeconds,
        }, secret, {
            algorithm: 'HS256',
            issuer: MOBILE_ISSUER,
            audience: MOBILE_AUDIENCE,
            jwtid: crypto.randomUUID(),
        });
    }

    function verifyJwt<T extends Record<string, unknown>>(token: string, expectedType: string, nowSeconds: number): T {
        try {
            const payload = jwt.verify(token, secret, {
                algorithms: ['HS256'],
                issuer: MOBILE_ISSUER,
                audience: MOBILE_AUDIENCE,
                clockTimestamp: nowSeconds,
            }) as T;
            if (payload.type !== expectedType || payload.clientType !== 'MOBILE') throw new MobileTokenError();
            assertString(payload.companyId, 'companyId');
            assertString(payload.userId, 'userId');
            assertString(payload.deviceId, 'deviceId');
            assertString(payload.deviceSessionId, 'deviceSessionId');
            assertFingerprint(payload.authzVersion);
            return payload;
        } catch (error) {
            if (error instanceof MobileTokenError) throw error;
            throw new MobileTokenError();
        }
    }

    return {
        issueWorkspaceToken(companyId: string, eligible: boolean, nowSeconds = Math.floor(Date.now() / 1_000)): string {
            const payload: Omit<SerializedWorkspaceTokenClaims, 'iat' | 'jti'> = {
                type: 'mobile_workspace',
                companyId,
                // Fixed-width encoding prevents token length from becoming an
                // existence oracle (`true` and `false` differ by one byte).
                eligible: eligible ? 1 : 0,
                exp: nowSeconds + WORKSPACE_TTL_SECONDS,
            };
            return issueOpaque(payload, nowSeconds);
        },
        verifyWorkspaceToken(token: string, nowSeconds = Math.floor(Date.now() / 1_000)): WorkspaceTokenClaims {
            const payload = verifyOpaque<SerializedWorkspaceTokenClaims>(token, 'mobile_workspace', nowSeconds);
            if (payload.eligible !== 0 && payload.eligible !== 1) throw new MobileTokenError();
            return { ...payload, eligible: payload.eligible === 1 };
        },
        issueChallengeToken(
            claims: Omit<ChallengeTokenClaims, 'type' | 'iat' | 'exp' | 'jti'>,
            nowSeconds = Math.floor(Date.now() / 1_000),
        ): string {
            if (claims.publicKey !== null && !isValidMobileChallengePublicKey(claims.publicKey)) {
                throw new MobileTokenError('Invalid publicKey');
            }
            const payload: Omit<SerializedChallengeTokenClaims, 'iat' | 'jti'> = {
                ...claims,
                eligible: claims.eligible ? 1 : 0,
                type: 'mobile_challenge',
                exp: nowSeconds + CHALLENGE_TTL_SECONDS,
            };
            const token = issueOpaque(payload, nowSeconds);
            assertMobileChallengeTokenLength(token);
            return token;
        },
        verifyChallengeToken(token: string, nowSeconds = Math.floor(Date.now() / 1_000)): ChallengeTokenClaims {
            const payload = verifyOpaque<SerializedChallengeTokenClaims>(token, 'mobile_challenge', nowSeconds);
            if (
                (payload.eligible !== 0 && payload.eligible !== 1)
                || !/^[0-9a-f-]{36}$/i.test(payload.companyId)
                || !/^[0-9a-f-]{36}$/i.test(payload.userId)
                || !/^[0-9a-f-]{36}$/i.test(payload.deviceId)
                || !/^[a-f0-9]{64}$/.test(payload.identifierHash)
                || !/^[a-f0-9]{64}$/.test(payload.challengeDigest)
                || !/^[0-9a-f-]{36}$/i.test(payload.installationId)
                || typeof payload.deviceName !== 'string'
                || payload.deviceName.length < 1
                || payload.deviceName.length > 160
                || (payload.platform !== 'IOS' && payload.platform !== 'ANDROID')
                || (payload.osVersion !== null && (typeof payload.osVersion !== 'string' || payload.osVersion.length > 80))
                || (payload.appVersion !== null && (typeof payload.appVersion !== 'string' || payload.appVersion.length > 80))
                || (payload.publicKey !== null && !isValidMobileChallengePublicKey(payload.publicKey))
            ) throw new MobileTokenError();
            return { ...payload, eligible: payload.eligible === 1 };
        },
        issuePrivacyStatusToken(
            claims: Omit<MobilePrivacyStatusClaims, 'type' | 'iat' | 'exp' | 'jti'>,
            nowSeconds = Math.floor(Date.now() / 1_000),
        ): string {
            return issueOpaque({
                ...claims,
                type: 'mobile_privacy_status',
                exp: nowSeconds + PRIVACY_STATUS_TTL_SECONDS,
            }, nowSeconds);
        },
        verifyPrivacyStatusToken(
            token: string,
            nowSeconds = Math.floor(Date.now() / 1_000),
        ): MobilePrivacyStatusClaims {
            const payload = verifyOpaque<MobilePrivacyStatusClaims>(token, 'mobile_privacy_status', nowSeconds);
            assertString(payload.companyId, 'companyId');
            assertString(payload.userId, 'userId');
            assertString(payload.deletionRequestId, 'deletionRequestId');
            return payload;
        },
        issueAccessToken(
            claims: MobileAccessTokenInput,
            nowSeconds = Math.floor(Date.now() / 1_000),
        ): string {
            assertCurrentFingerprint(claims.authzVersion);
            assertMobileSessionClaims(claims);
            return signJwt({
                ...claims,
                type: 'mobile_access',
                clientType: 'MOBILE',
                authzWireVersion: toMobileWireAuthzVersion(claims.authzVersion),
            }, nowSeconds, ACCESS_TTL_SECONDS);
        },
        verifyAccessToken(token: string, nowSeconds = Math.floor(Date.now() / 1_000)): MobileAccessClaims {
            const claims = verifyJwt<MobileAccessClaims>(token, 'mobile_access', nowSeconds);
            if (
                typeof claims.email !== 'string'
                || typeof claims.role !== 'string'
                || !MOBILE_TENANT_ROLES.has(claims.role)
                || claims.authzWireVersion !== toMobileWireAuthzVersion(claims.authzVersion)
            ) {
                throw new MobileTokenError();
            }
            assertMobileSessionClaims(claims);
            return claims;
        },
        issueRefreshToken(
            claims: MobileRefreshTokenInput,
            nowSeconds = Math.floor(Date.now() / 1_000),
        ): string {
            assertCurrentFingerprint(claims.authzVersion);
            assertMobileSessionClaims(claims);
            return signJwt({ ...claims, type: 'mobile_refresh', clientType: 'MOBILE' }, nowSeconds, REFRESH_TTL_SECONDS);
        },
        verifyRefreshToken(token: string, nowSeconds = Math.floor(Date.now() / 1_000)): MobileRefreshClaims {
            const claims = verifyJwt<MobileRefreshClaims>(token, 'mobile_refresh', nowSeconds);
            if (!Number.isInteger(claims.refreshGeneration) || claims.refreshGeneration < 1) throw new MobileTokenError();
            assertMobileSessionClaims(claims);
            return claims;
        },
        issueLeaseToken(
            claims: Omit<MobileLeaseClaims, 'type' | 'clientType' | 'iat' | 'exp'> & { expiresAtSeconds: number },
            nowSeconds = Math.floor(Date.now() / 1_000),
        ): string {
            const { expiresAtSeconds, ...payload } = claims;
            if (!Number.isInteger(expiresAtSeconds) || expiresAtSeconds <= nowSeconds) throw new MobileTokenError();
            assertCurrentFingerprint(payload.authzVersion);
            if (payload.protocolVersion >= 2 || payload.accountAccessRevision !== undefined) {
                assertSha256Revision(payload.accountAccessRevision);
            }
            return signJwt({ ...payload, type: 'mobile_offline_lease', clientType: 'MOBILE' }, nowSeconds, expiresAtSeconds - nowSeconds);
        },
        verifyLeaseToken(token: string, nowSeconds = Math.floor(Date.now() / 1_000)): MobileLeaseClaims {
            const claims = verifyJwt<MobileLeaseClaims>(token, 'mobile_offline_lease', nowSeconds);
            assertString(claims.facilityId, 'facilityId');
            assertString(claims.leaseId, 'leaseId');
            if (!Number.isInteger(claims.protocolVersion)) throw new MobileTokenError();
            if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)) throw new MobileTokenError();
            if (claims.protocolVersion >= 2 || claims.accountAccessRevision !== undefined) {
                assertSha256Revision(claims.accountAccessRevision);
            }
            return claims;
        },
    };
}

export type MobileTokenService = ReturnType<typeof createMobileTokenService>;
