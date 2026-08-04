import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import {
    createMobileTokenService,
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
});
