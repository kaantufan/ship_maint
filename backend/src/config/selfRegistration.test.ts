import { afterEach, describe, expect, it } from 'vitest';
import {
    SELF_REGISTRATION_LEGAL_VERSIONS,
    canonicalRegistrationEmailDigest,
    canonicalRegistrationWorkspaceDigest,
    isReservedSelfRegistrationWorkspace,
    isSelfRegistrationEnabled,
    validateSelfRegistrationConsent,
    validateSelfRegistrationEnvironment,
} from './selfRegistration';

describe('self-registration configuration', () => {
    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
    });

    it('is fail-closed unless the server explicitly selects evaluation mode', () => {
        expect(isSelfRegistrationEnabled()).toBe(false);
        process.env.SELF_REGISTRATION_MODE = 'enabled';
        expect(isSelfRegistrationEnabled()).toBe(false);
        process.env.SELF_REGISTRATION_MODE = 'evaluation';
        expect(isSelfRegistrationEnabled()).toBe(true);
    });

    it('requires a dedicated production HMAC secret when evaluation is enabled', () => {
        expect(() => validateSelfRegistrationEnvironment({
            NODE_ENV: 'production',
            SELF_REGISTRATION_MODE: 'evaluation',
            SELF_REGISTRATION_HMAC_SECRET: 'short',
        })).toThrow(/SELF_REGISTRATION_HMAC_SECRET/);
        expect(() => validateSelfRegistrationEnvironment({
            NODE_ENV: 'production',
            SELF_REGISTRATION_MODE: 'evaluation',
            SELF_REGISTRATION_HMAC_SECRET: 'x'.repeat(32),
        })).not.toThrow();
    });

    it('rejects reserved public and system workspace names', () => {
        for (const workspace of ['www', 'api', 'app', 'admin', 'support', 'billing', 'status', 'mail', 'ftp', 'root', 'neryth']) {
            expect(isReservedSelfRegistrationWorkspace(workspace), workspace).toBe(true);
        }
        expect(isReservedSelfRegistrationWorkspace('north-star-shipping')).toBe(false);
    });

    it('accepts only the exact current terms and privacy versions', () => {
        expect(validateSelfRegistrationConsent({
            acceptedTerms: true,
            termsVersion: SELF_REGISTRATION_LEGAL_VERSIONS.terms,
            acceptedPrivacy: true,
            privacyVersion: SELF_REGISTRATION_LEGAL_VERSIONS.privacy,
            marketingConsent: false,
        })).toEqual({
            accepted: true,
            marketingConsent: false,
        });
        expect(validateSelfRegistrationConsent({
            acceptedTerms: true,
            termsVersion: 'stale',
            acceptedPrivacy: true,
            privacyVersion: SELF_REGISTRATION_LEGAL_VERSIONS.privacy,
        }).accepted).toBe(false);
    });

    it('derives stable non-reversible email digests with a dedicated purpose', () => {
        const secret = 's'.repeat(32);
        const first = canonicalRegistrationEmailDigest('Pilot@Example.com', secret);
        const second = canonicalRegistrationEmailDigest('pilot@example.com', secret);
        expect(first).toMatch(/^[a-f0-9]{64}$/);
        expect(first).toBe(second);
        expect(first).not.toContain('pilot');
        expect(canonicalRegistrationEmailDigest('other@example.com', secret)).not.toBe(first);
    });

    it('derives a distinct stable workspace digest without retaining the workspace value', () => {
        const secret = 's'.repeat(32);
        const first = canonicalRegistrationWorkspaceDigest(' North-Star-Shipping ', secret);
        const second = canonicalRegistrationWorkspaceDigest('north-star-shipping', secret);
        expect(first).toMatch(/^[a-f0-9]{64}$/);
        expect(first).toBe(second);
        expect(first).not.toContain('north-star-shipping');
        expect(first).not.toBe(canonicalRegistrationEmailDigest('north-star-shipping@example.com', secret));
    });
});
