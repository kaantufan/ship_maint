import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    SELF_REGISTRATION_LEGAL_VERSIONS,
    canonicalRegistrationEmailDigest,
    exactRegistrationEmailDigest,
    canonicalRegistrationWorkspaceDigest,
    isReservedSelfRegistrationWorkspace,
    isSelfRegistrationEnabled,
    resolveSelfRegistrationMaxPerHour,
    resolveSelfRegistrationMode,
    selfRegistrationPlanForMode,
    validateSelfRegistrationConsent,
    validateSelfRegistrationEnvironment,
} from './selfRegistration';

describe('self-registration configuration', () => {
    afterEach(() => {
        delete process.env.SELF_REGISTRATION_MODE;
        delete process.env.SELF_REGISTRATION_HMAC_SECRET;
        delete process.env.SELF_REGISTRATION_MAX_PER_HOUR;
    });

    it('is fail-closed unless the server explicitly selects evaluation mode', () => {
        expect(isSelfRegistrationEnabled()).toBe(false);
        process.env.SELF_REGISTRATION_MODE = 'enabled';
        expect(isSelfRegistrationEnabled()).toBe(false);
        process.env.SELF_REGISTRATION_MODE = 'evaluation';
        expect(isSelfRegistrationEnabled()).toBe(true);
    });

    it('parses the open mode and maps each mode to its sign-up plan', () => {
        expect(resolveSelfRegistrationMode('open')).toBe('open');
        expect(resolveSelfRegistrationMode('evaluation')).toBe('evaluation');
        expect(resolveSelfRegistrationMode('OPEN')).toBe('disabled');
        expect(resolveSelfRegistrationMode(undefined)).toBe('disabled');
        process.env.SELF_REGISTRATION_MODE = 'open';
        expect(isSelfRegistrationEnabled()).toBe(true);
        expect(selfRegistrationPlanForMode('open')).toBe('free');
        expect(selfRegistrationPlanForMode('evaluation')).toBe('evaluation');
        expect(selfRegistrationPlanForMode('disabled')).toBeNull();
    });

    it('requires the same dedicated production HMAC secret for open mode', () => {
        expect(() => validateSelfRegistrationEnvironment({
            NODE_ENV: 'production', SELF_REGISTRATION_MODE: 'open', SELF_REGISTRATION_HMAC_SECRET: 'short',
        })).toThrow(/SELF_REGISTRATION_HMAC_SECRET/);
        expect(() => validateSelfRegistrationEnvironment({
            NODE_ENV: 'production', SELF_REGISTRATION_MODE: 'open', SELF_REGISTRATION_HMAC_SECRET: 'x'.repeat(32),
        })).not.toThrow();
    });

    it('defaults the hourly ceiling to 30 and validates it as a positive integer at boot', () => {
        expect(resolveSelfRegistrationMaxPerHour(undefined)).toBe(30);
        expect(resolveSelfRegistrationMaxPerHour('')).toBe(30);
        expect(resolveSelfRegistrationMaxPerHour('12')).toBe(12);
        expect(resolveSelfRegistrationMaxPerHour('garbage')).toBe(30);
        expect(() => validateSelfRegistrationEnvironment({ SELF_REGISTRATION_MAX_PER_HOUR: '12' })).not.toThrow();
        expect(() => validateSelfRegistrationEnvironment({})).not.toThrow();
        for (const bad of ['0', '-3', '1.5', 'abc', '1e3']) {
            expect(() => validateSelfRegistrationEnvironment({ SELF_REGISTRATION_MAX_PER_HOUR: bad }), bad)
                .toThrow(/SELF_REGISTRATION_MAX_PER_HOUR/);
        }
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

    it('rejects unsupported policy configuration instead of silently enabling registration', () => {
        expect(() => validateSelfRegistrationEnvironment({
            NODE_ENV: 'production', SELF_REGISTRATION_MODE: 'enabled',
        })).toThrow(/SELF_REGISTRATION_MODE/);
    });

    it('rejects unusable identities and weak digest secrets before issuing a registration identity', () => {
        expect(() => canonicalRegistrationEmailDigest('not-an-email', 's'.repeat(32))).toThrow();
        expect(() => canonicalRegistrationWorkspaceDigest('   ', 's'.repeat(32))).toThrow();
        expect(() => canonicalRegistrationEmailDigest('pilot@example.com', 's'.repeat(31))).toThrow();
        expect(() => canonicalRegistrationWorkspaceDigest('north-star', 's'.repeat(31))).toThrow();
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
        expect(SELF_REGISTRATION_LEGAL_VERSIONS).toEqual({ terms: '2026-11-14', privacy: '2026-11-14' });
        expect(validateSelfRegistrationConsent({
            acceptedTerms: true,
            termsVersion: '2026-08-24',
            acceptedPrivacy: true,
            privacyVersion: '2026-08-24',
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

    it('digests the mailbox so aliases collide, and keeps the v1 digest of plain addresses', () => {
        const secret = 's'.repeat(32);
        const digest = (email: string) => canonicalRegistrationEmailDigest(email, secret);
        for (const alias of ['ad+x@gmail.com', 'a.d@googlemail.com', 'AD@gmail.com', 'A.D+promo@GoogleMail.com']) {
            expect(digest(alias)).toBe(digest('ad@gmail.com'));
        }
        expect(digest('ad+x@company.com')).toBe(digest('ad@company.com'));
        expect(digest('a.d@company.com')).not.toBe(digest('ad@company.com'));
        // Rows stored before mailbox folding used the exact canonical address under the same label.
        const legacy = createHmac('sha256', secret).update('neryth:self-registration-email:v1\0ad@company.com', 'utf8').digest('hex');
        expect(digest('ad@company.com')).toBe(legacy);
        expect(exactRegistrationEmailDigest('ad@company.com', secret)).toBe(legacy);
        expect(exactRegistrationEmailDigest('ad+x@company.com', secret)).not.toBe(legacy);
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

    it('forwards the fail-closed registration policy to the production backend', () => {
        const compose = readFileSync(resolve(__dirname, '../../../docker-compose.prod.yml'), 'utf8');
        const backendStart = compose.indexOf('  backend:\n');
        const workerStart = compose.indexOf('  worker:\n');
        expect(backendStart).toBeGreaterThanOrEqual(0);
        expect(workerStart).toBeGreaterThan(backendStart);

        const backend = compose.slice(backendStart, workerStart);
        expect(backend.match(/^ {6}SELF_REGISTRATION_MODE: \$\{SELF_REGISTRATION_MODE:-disabled\}$/gm)).toHaveLength(1);
        expect(backend.match(/^ {6}SELF_REGISTRATION_HMAC_SECRET: \$\{SELF_REGISTRATION_HMAC_SECRET:-\}$/gm)).toHaveLength(1);
        expect(compose.match(/^ {6}SELF_REGISTRATION_MODE:/gm)).toHaveLength(1);
        expect(compose.match(/^ {6}SELF_REGISTRATION_HMAC_SECRET:/gm)).toHaveLength(1);
    });
});
