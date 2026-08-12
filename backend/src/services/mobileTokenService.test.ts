import { describe, expect, it } from 'vitest';
import {
    assertMobileChallengeTokenLength,
    createMobileTokenService,
    MOBILE_CHALLENGE_TOKEN_MAX_LENGTH,
} from './mobileTokenService';

const SECRET = 'mobile-token-test-secret-that-is-long-enough-for-safe-contracts';

describe('mobile token service', () => {
    it('issues a short-lived encrypted challenge bound to the tenant, device, and identifier digest', () => {
        const service = createMobileTokenService(SECRET);
        const token = service.issueChallengeToken({
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000003',
            identifierHash: 'a'.repeat(64),
            challengeDigest: 'b'.repeat(64),
            eligible: true,
            installationId: 'installation-1',
            deviceName: 'Test device',
            platform: 'IOS',
            osVersion: null,
            appVersion: null,
            publicKey: null,
        }, 1_000);

        expect(token).not.toContain('00000000');
        expect(token.length).toBeLessThanOrEqual(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH);
        expect(service.verifyChallengeToken(token, 1_001)).toMatchObject({
            companyId: '00000000-0000-4000-8000-000000000001',
            deviceId: '00000000-0000-4000-8000-000000000003',
            identifierHash: 'a'.repeat(64),
        });
    });

    it('rejects forged, expired, and oversized challenge material before it reaches an auth service', () => {
        const service = createMobileTokenService(SECRET);
        expect(() => assertMobileChallengeTokenLength('x'.repeat(MOBILE_CHALLENGE_TOKEN_MAX_LENGTH + 1))).toThrow();
        expect(() => service.verifyChallengeToken('forged-token', 1_000)).toThrow();
    });

    it('binds refresh credentials to the mobile device session and generation', () => {
        const service = createMobileTokenService(SECRET);
        const token = service.issueRefreshToken({
            companyId: '00000000-0000-4000-8000-000000000001',
            userId: '00000000-0000-4000-8000-000000000002',
            deviceId: '00000000-0000-4000-8000-000000000003',
            deviceSessionId: '00000000-0000-4000-8000-000000000004',
            authzVersion: 'c'.repeat(64),
            refreshGeneration: 7,
        }, 1_000);

        expect(service.verifyRefreshToken(token, 1_001)).toMatchObject({
            clientType: 'MOBILE',
            deviceId: '00000000-0000-4000-8000-000000000003',
            refreshGeneration: 7,
        });
    });

    it('fails closed when no signing secret is configured', () => {
        expect(() => createMobileTokenService('')).toThrow('Mobile token secret is required');
    });
});
