import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import {
    assertMobileChallengeTokenLength,
    createMobileTokenService,
    MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH,
    MOBILE_CHALLENGE_TOKEN_MAX_LENGTH,
    toMobileWireAuthzVersion,
} from './mobileTokenService';

const SECRET = 'test-secret-that-is-long-enough-for-mobile-token-tests';

describe('mobile token service', () => {
    it('keeps workspace eligibility opaque while preserving a signed short-lived round trip', () => {
        const service = createMobileTokenService(SECRET);
        const valid = service.issueWorkspaceToken('00000000-0000-4000-8000-000000000001', true, 1_000);
        const decoy = service.issueWorkspaceToken('00000000-0000-4000-8000-000000000002', false, 1_000);

        expect(valid.split('.')).toHaveLength(6);
        expect(decoy.split('.')).toHaveLength(6);
        expect(valid).toHaveLength(decoy.length);
        expect(Buffer.from(valid, 'base64url').toString('utf8')).not.toContain('00000000');
        expect(service.verifyWorkspaceToken(valid, 1_001).eligible).toBe(true);
        expect(service.verifyWorkspaceToken(decoy, 1_001).eligible).toBe(false);
        expect(() => service.verifyWorkspaceToken(`${valid.slice(0, -1)}x`, 1_001)).toThrow();
        expect(() => service.verifyWorkspaceToken(valid, 1_400)).toThrow();
    });

    it('uses the full fingerprint as authority and only a deterministic positive integer on wire DTOs', () => {
        const fingerprint = 'a'.repeat(64);
        const version = toMobileWireAuthzVersion(fingerprint);
        expect(version).toBeGreaterThan(0);
        expect(version).toBeLessThanOrEqual(2_147_483_647);
        expect(toMobileWireAuthzVersion(fingerprint)).toBe(version);

        const token = createMobileTokenService(SECRET).issueAccessToken({
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            email: 'crew@example.com',
            role: 'TECHNICIAN',
            deviceId: '00000000-0000-4000-8000-000000000003',
            deviceSessionId: '00000000-0000-4000-8000-000000000004',
            authzVersion: fingerprint,
        }, 1_000);
        const decoded = jwt.verify(token, SECRET, { clockTimestamp: 1_001 }) as Record<string, unknown>;
        expect(decoded).toMatchObject({
            type: 'mobile_access',
            clientType: 'MOBILE',
            authzVersion: fingerprint,
            authzWireVersion: version,
        });
    });

    it('binds refresh and offline lease tokens to device, session and full authorization fingerprint', () => {
        const service = createMobileTokenService(SECRET);
        const common = {
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000003',
            deviceSessionId: '00000000-0000-4000-8000-000000000004',
            authzVersion: 'b'.repeat(64),
        };
        const refresh = service.issueRefreshToken({ ...common, refreshGeneration: 7 }, 1_000);
        expect(service.verifyRefreshToken(refresh, 1_001)).toMatchObject({
            ...common,
            refreshGeneration: 7,
            clientType: 'MOBILE',
        });

        const lease = service.issueLeaseToken({
            ...common,
            facilityId: '00000000-0000-4000-8000-000000000005',
            leaseId: '00000000-0000-4000-8000-000000000006',
            protocolVersion: 1,
            expiresAtSeconds: 1_400,
        }, 1_000);
        expect(service.verifyLeaseToken(lease, 1_001)).toMatchObject({
            ...common,
            facilityId: '00000000-0000-4000-8000-000000000005',
            protocolVersion: 1,
        });

        const challenge = service.issueChallengeToken({
            companyId: common.companyId,
            userId: common.userId,
            deviceId: common.deviceId,
            identifierHash: 'c'.repeat(64),
            challengeDigest: 'd'.repeat(64),
            eligible: true,
            installationId: '00000000-0000-4000-8000-000000000007',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            osVersion: '19.0',
            appVersion: '1.0.0',
            publicKey: 'device-public-key',
        }, 1_000);
        expect(challenge).not.toContain('device-public-key');
        expect(() => service.verifyChallengeToken(challenge, 1_120)).toThrow();
        expect(() => service.verifyChallengeToken('x'.repeat(12_289), 1_001)).toThrow();
    });

    it('requires an exact account lifecycle revision on protocol-v2 lease tokens', () => {
        const service = createMobileTokenService(SECRET);
        const common = {
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            facilityId: '00000000-0000-4000-8000-000000000005',
            deviceId: '00000000-0000-4000-8000-000000000003',
            deviceSessionId: '00000000-0000-4000-8000-000000000004',
            leaseId: '00000000-0000-4000-8000-000000000006',
            authzVersion: 'b'.repeat(64),
            protocolVersion: 2,
            expiresAtSeconds: 1_400,
        };

        expect(() => service.issueLeaseToken(common, 1_000)).toThrow();
        expect(() => service.issueLeaseToken({
            ...common,
            accountAccessRevision: 'not-a-revision',
        }, 1_000)).toThrow();

        const revision = 'c'.repeat(64);
        const token = service.issueLeaseToken({ ...common, accountAccessRevision: revision }, 1_000);
        expect(service.verifyLeaseToken(token, 1_001)).toMatchObject({
            protocolVersion: 2,
            accountAccessRevision: revision,
        });
        const tokenParts = token.split('.');
        tokenParts[2] = `${tokenParts[2][0] === 'A' ? 'B' : 'A'}${tokenParts[2].slice(1)}`;
        expect(() => service.verifyLeaseToken(tokenParts.join('.'), 1_001)).toThrow();

        const unsignedMissingRevision = jwt.sign({
            ...common,
            expiresAtSeconds: undefined,
            type: 'mobile_offline_lease',
            clientType: 'MOBILE',
            iat: 1_000,
            exp: 1_400,
        }, SECRET, {
            algorithm: 'HS256',
            issuer: 'neryth-api',
            audience: 'neryth-mobile',
            jwtid: '00000000-0000-4000-8000-000000000099',
        });
        expect(() => service.verifyLeaseToken(unsignedMissingRevision, 1_001)).toThrow();
    });

    it('uses one challenge-token ceiling for issue and verify while accepting the maximum valid public key', () => {
        const service = createMobileTokenService(SECRET);
        const publicKey = 'A'.repeat(MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH);
        const challenge = service.issueChallengeToken({
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000003',
            identifierHash: 'c'.repeat(64),
            challengeDigest: 'd'.repeat(64),
            eligible: true,
            installationId: '00000000-0000-4000-8000-000000000007',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            osVersion: '19.0',
            appVersion: '1.0.0',
            publicKey,
        }, 1_000);

        expect(challenge.length).toBeLessThanOrEqual(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH);
        expect(service.verifyChallengeToken(challenge, 1_001).publicKey).toBe(publicKey);
        expect(() => assertMobileChallengeTokenLength('x'.repeat(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH))).not.toThrow();
        expect(() => assertMobileChallengeTokenLength('x'.repeat(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH + 1))).toThrow();
        expect(() => service.verifyChallengeToken('x'.repeat(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH + 1), 1_001)).toThrow();
    });

    it('rejects non-printable public-key expansion before issuing a challenge token', () => {
        const service = createMobileTokenService(SECRET);
        expect(() => service.issueChallengeToken({
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000003',
            identifierHash: 'c'.repeat(64),
            challengeDigest: 'd'.repeat(64),
            eligible: true,
            installationId: '00000000-0000-4000-8000-000000000007',
            deviceName: 'Test iPhone',
            platform: 'IOS',
            osVersion: null,
            appVersion: null,
            publicKey: '\u0000'.repeat(MOBILE_CHALLENGE_PUBLIC_KEY_MAX_LENGTH),
        }, 1_000)).toThrow();
    });
});
