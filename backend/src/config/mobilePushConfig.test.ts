import { generateKeyPairSync } from 'crypto';
import { describe, expect, it } from 'vitest';

import { createMobilePushRuntimeConfig } from './mobilePushConfig';

const ec = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function validEnvironment(): NodeJS.ProcessEnv {
    return {
        MOBILE_PUSH_ENABLED: 'true',
        JWT_SECRET: 'mobile-push-test-jwt-secret-at-least-32-characters',
        MOBILE_PUSH_APNS_ORIGIN: 'https://api.push.apple.com',
        MOBILE_PUSH_APNS_TEAM_ID: 'TEAMID1234',
        MOBILE_PUSH_APNS_KEY_ID: 'KEYID12345',
        MOBILE_PUSH_APNS_BUNDLE_ID: 'com.neryth.mobile',
        MOBILE_PUSH_APNS_PRIVATE_KEY: ec(),
        MOBILE_PUSH_FCM_ORIGIN: 'https://fcm.googleapis.com',
        MOBILE_PUSH_FCM_TOKEN_URI: 'https://oauth2.googleapis.com/token',
        MOBILE_PUSH_FCM_PROJECT_ID: 'neryth-prod',
        MOBILE_PUSH_FCM_CLIENT_EMAIL: 'push@neryth-prod.iam.gserviceaccount.com',
        MOBILE_PUSH_FCM_PACKAGE_NAME: 'com.neryth.mobile',
        MOBILE_PUSH_FCM_PRIVATE_KEY: rsa(),
        MOBILE_PUSH_CONNECT_TIMEOUT_MS: '1000',
        MOBILE_PUSH_REQUEST_TIMEOUT_MS: '2000',
    };
}

describe('mobile push production configuration', () => {
    it('is deny-by-default and ready only when both exact provider configurations and token decryption are valid', async () => {
        expect(createMobilePushRuntimeConfig({}).readiness).toEqual({ enabled: false, apns: false, fcm: false, ready: false });

        const runtime = createMobilePushRuntimeConfig(validEnvironment());
        expect(runtime.readiness).toEqual({ enabled: true, apns: true, fcm: true, ready: true });
        expect(runtime.apns?.origin).toBe('https://api.push.apple.com');
        expect(runtime.fcm?.tokenUri).toBe('https://oauth2.googleapis.com/token');
        expect(runtime.issues).toEqual([]);
    });

    it.each([
        ['MOBILE_PUSH_APNS_ORIGIN', 'http://169.254.169.254/latest/meta-data'],
        ['MOBILE_PUSH_APNS_ORIGIN', 'https://api.push.apple.com.evil.test'],
        ['MOBILE_PUSH_FCM_ORIGIN', 'https://localhost:8443'],
        ['MOBILE_PUSH_FCM_TOKEN_URI', 'https://oauth2.googleapis.com.evil.test/token'],
    ])('rejects SSRF-capable %s override', (name, value) => {
        const environment = validEnvironment();
        environment[name] = value;
        const runtime = createMobilePushRuntimeConfig(environment);
        expect(runtime.readiness.ready).toBe(false);
        expect(runtime.issues).toContain(name === 'MOBILE_PUSH_APNS_ORIGIN' ? 'APNS_ORIGIN_INVALID'
            : name === 'MOBILE_PUSH_FCM_ORIGIN' ? 'FCM_ORIGIN_INVALID' : 'FCM_TOKEN_URI_INVALID');
    });

    it('rejects key/algorithm mismatch, partial credentials, invalid bundle/package IDs, and unsafe timeout values', () => {
        const wrongAlgorithms = validEnvironment();
        wrongAlgorithms.MOBILE_PUSH_APNS_PRIVATE_KEY = rsa();
        wrongAlgorithms.MOBILE_PUSH_FCM_PRIVATE_KEY = ec();
        wrongAlgorithms.MOBILE_PUSH_APNS_BUNDLE_ID = 'https://evil.test/app';
        wrongAlgorithms.MOBILE_PUSH_FCM_PACKAGE_NAME = '../metadata';
        wrongAlgorithms.MOBILE_PUSH_REQUEST_TIMEOUT_MS = '600000';
        const runtime = createMobilePushRuntimeConfig(wrongAlgorithms);
        expect(runtime.readiness).toEqual({ enabled: true, apns: false, fcm: false, ready: false });
        expect(runtime.issues).toEqual(expect.arrayContaining([
            'APNS_PRIVATE_KEY_INVALID', 'FCM_PRIVATE_KEY_INVALID', 'APNS_BUNDLE_ID_INVALID',
            'FCM_PACKAGE_NAME_INVALID', 'REQUEST_TIMEOUT_INVALID',
        ]));

        const partial = validEnvironment();
        delete partial.MOBILE_PUSH_APNS_KEY_ID;
        expect(createMobilePushRuntimeConfig(partial).readiness.ready).toBe(false);
    });

    it('resolves only configured provider keys and fails closed when token decryption is not ready', async () => {
        const environment = validEnvironment();
        const runtime = createMobilePushRuntimeConfig(environment);

        await expect(runtime.secretResolver.resolveProviderPrivateKey('APNS')).resolves.toBe(environment.MOBILE_PUSH_APNS_PRIVATE_KEY?.trim());
        await expect(runtime.secretResolver.resolveProviderPrivateKey('FCM')).resolves.toBe(environment.MOBILE_PUSH_FCM_PRIVATE_KEY?.trim());
        await expect(runtime.secretResolver.resolvePushToken('not-a-mobile-token', {
            platform: 'APNS',
            pushTokenId: 'push-1',
        })).rejects.toMatchObject({ code: 'MOBILE_PUSH_TOKEN_DECRYPTION_FAILED', disposition: 'NOT_READY' });

        const disabled = createMobilePushRuntimeConfig({ MOBILE_PUSH_ENABLED: 'false' });
        await expect(disabled.secretResolver.resolvePushToken('ciphertext', {
            platform: 'FCM',
            pushTokenId: 'push-2',
        })).rejects.toMatchObject({ code: 'MOBILE_PUSH_TOKEN_KEY_NOT_READY', disposition: 'NOT_READY' });
        await expect(disabled.secretResolver.resolveProviderPrivateKey('APNS'))
            .rejects.toMatchObject({ code: 'MOBILE_PUSH_PROVIDER_NOT_READY', disposition: 'NOT_READY' });
    });

    it('reports missing providers, malformed private keys, and invalid timeout syntax without constructing adapters', () => {
        const missing = createMobilePushRuntimeConfig({
            MOBILE_PUSH_ENABLED: 'true',
            JWT_SECRET: 'mobile-push-test-jwt-secret-at-least-32-characters',
        });
        expect(missing.issues).toEqual(expect.arrayContaining(['APNS_CONFIG_MISSING', 'FCM_CONFIG_MISSING']));

        const malformed = validEnvironment();
        malformed.MOBILE_PUSH_APNS_PRIVATE_KEY = 'not-a-private-key';
        malformed.MOBILE_PUSH_FCM_PRIVATE_KEY = 'not-a-private-key';
        malformed.MOBILE_PUSH_CONNECT_TIMEOUT_MS = '1.5';
        expect(createMobilePushRuntimeConfig(malformed).issues).toEqual(expect.arrayContaining([
            'APNS_PRIVATE_KEY_INVALID',
            'FCM_PRIVATE_KEY_INVALID',
            'CONNECT_TIMEOUT_INVALID',
        ]));
    });
});
