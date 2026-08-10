import { createPrivateKey } from 'crypto';

import {
    decryptMobilePushToken,
    MobilePushProviderError,
    type MobilePushSecretResolver,
} from '../services/mobilePushProviders';
import type { ApnsMobilePushConfig } from '../services/mobilePushProvidersApns';
import type { FcmMobilePushConfig } from '../services/mobilePushProvidersFcm';

export type MobilePushProviderReadiness = {
    enabled: boolean;
    apns: boolean;
    fcm: boolean;
    ready: boolean;
};

export type MobilePushRuntimeConfig = {
    apns?: ApnsMobilePushConfig;
    fcm?: FcmMobilePushConfig;
    secretResolver: MobilePushSecretResolver;
    readiness: MobilePushProviderReadiness;
    /** Safe machine codes only. Never contains credentials or provider response bodies. */
    issues: readonly string[];
};

const APNS_ORIGINS = new Set(['https://api.push.apple.com', 'https://api.development.push.apple.com']);
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/;
const SERVICE_ACCOUNT_EMAIL = /^[a-z0-9][a-z0-9._-]{0,62}@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;

function normalizePrivateKey(value: string | undefined): string {
    return (value ?? '').replace(/\\n/g, '\n').trim();
}

function timeout(value: string | undefined, fallback: number, minimum: number, maximum: number): number | null {
    if (value === undefined || value === '') return fallback;
    if (!/^\d+$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

function validApnsKey(value: string): boolean {
    try {
        const key = createPrivateKey(value);
        return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
    } catch {
        return false;
    }
}

function validFcmKey(value: string): boolean {
    try {
        const key = createPrivateKey(value);
        return key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048;
    } catch {
        return false;
    }
}

function anyPresent(environment: NodeJS.ProcessEnv, names: readonly string[]): boolean {
    return names.some((name) => Boolean(environment[name]));
}

export function createMobilePushRuntimeConfig(environment: NodeJS.ProcessEnv): MobilePushRuntimeConfig {
    const enabled = environment.MOBILE_PUSH_ENABLED === 'true';
    const issues = new Set<string>();
    const jwtSecret = environment.JWT_SECRET ?? '';
    const apnsPrivateKey = normalizePrivateKey(environment.MOBILE_PUSH_APNS_PRIVATE_KEY);
    const fcmPrivateKey = normalizePrivateKey(environment.MOBILE_PUSH_FCM_PRIVATE_KEY);

    const secretResolver: MobilePushSecretResolver = {
        async resolvePushToken(ciphertext) {
            if (jwtSecret.length < 32) {
                throw new MobilePushProviderError(
                    'MOBILE_PUSH_TOKEN_KEY_NOT_READY',
                    'NOT_READY',
                    'Mobile push token decryption is not ready',
                );
            }
            return decryptMobilePushToken(ciphertext, jwtSecret);
        },
        async resolveProviderPrivateKey(platform) {
            const value = platform === 'APNS' ? apnsPrivateKey : fcmPrivateKey;
            if (!value) {
                throw new MobilePushProviderError(
                    'MOBILE_PUSH_PROVIDER_NOT_READY',
                    'NOT_READY',
                    `${platform} provider credential is not ready`,
                );
            }
            return value;
        },
    };

    if (!enabled) {
        return {
            secretResolver,
            readiness: { enabled: false, apns: false, fcm: false, ready: false },
            issues: [],
        };
    }
    if (jwtSecret.length < 32) issues.add('TOKEN_DECRYPTION_KEY_INVALID');

    const connectTimeoutMs = timeout(environment.MOBILE_PUSH_CONNECT_TIMEOUT_MS, 3_000, 250, 10_000);
    const requestTimeoutMs = timeout(environment.MOBILE_PUSH_REQUEST_TIMEOUT_MS, 10_000, 250, 30_000);
    if (connectTimeoutMs === null) issues.add('CONNECT_TIMEOUT_INVALID');
    if (requestTimeoutMs === null) issues.add('REQUEST_TIMEOUT_INVALID');

    const apnsNames = [
        'MOBILE_PUSH_APNS_ORIGIN', 'MOBILE_PUSH_APNS_TEAM_ID', 'MOBILE_PUSH_APNS_KEY_ID',
        'MOBILE_PUSH_APNS_BUNDLE_ID', 'MOBILE_PUSH_APNS_PRIVATE_KEY',
    ] as const;
    const apnsRequested = anyPresent(environment, apnsNames);
    const apnsOrigin = environment.MOBILE_PUSH_APNS_ORIGIN ?? '';
    const apnsTeamId = environment.MOBILE_PUSH_APNS_TEAM_ID ?? '';
    const apnsKeyId = environment.MOBILE_PUSH_APNS_KEY_ID ?? '';
    const apnsBundleId = environment.MOBILE_PUSH_APNS_BUNDLE_ID ?? '';
    if (!apnsRequested) issues.add('APNS_CONFIG_MISSING');
    if (apnsRequested && !APNS_ORIGINS.has(apnsOrigin)) issues.add('APNS_ORIGIN_INVALID');
    if (apnsRequested && !/^[A-Z0-9]{10}$/.test(apnsTeamId)) issues.add('APNS_TEAM_ID_INVALID');
    if (apnsRequested && !/^[A-Z0-9]{10}$/.test(apnsKeyId)) issues.add('APNS_KEY_ID_INVALID');
    if (apnsRequested && (!BUNDLE_ID.test(apnsBundleId) || apnsBundleId.length > 255)) issues.add('APNS_BUNDLE_ID_INVALID');
    if (apnsRequested && !validApnsKey(apnsPrivateKey)) issues.add('APNS_PRIVATE_KEY_INVALID');
    const apnsValid = apnsRequested
        && APNS_ORIGINS.has(apnsOrigin)
        && /^[A-Z0-9]{10}$/.test(apnsTeamId)
        && /^[A-Z0-9]{10}$/.test(apnsKeyId)
        && BUNDLE_ID.test(apnsBundleId) && apnsBundleId.length <= 255
        && validApnsKey(apnsPrivateKey)
        && connectTimeoutMs !== null && requestTimeoutMs !== null
        && jwtSecret.length >= 32;

    const fcmNames = [
        'MOBILE_PUSH_FCM_ORIGIN', 'MOBILE_PUSH_FCM_TOKEN_URI', 'MOBILE_PUSH_FCM_PROJECT_ID',
        'MOBILE_PUSH_FCM_CLIENT_EMAIL', 'MOBILE_PUSH_FCM_PACKAGE_NAME', 'MOBILE_PUSH_FCM_PRIVATE_KEY',
    ] as const;
    const fcmRequested = anyPresent(environment, fcmNames);
    const fcmOrigin = environment.MOBILE_PUSH_FCM_ORIGIN ?? '';
    const fcmTokenUri = environment.MOBILE_PUSH_FCM_TOKEN_URI ?? '';
    const fcmProjectId = environment.MOBILE_PUSH_FCM_PROJECT_ID ?? '';
    const fcmClientEmail = environment.MOBILE_PUSH_FCM_CLIENT_EMAIL ?? '';
    const fcmPackageName = environment.MOBILE_PUSH_FCM_PACKAGE_NAME ?? '';
    if (!fcmRequested) issues.add('FCM_CONFIG_MISSING');
    if (fcmRequested && fcmOrigin !== 'https://fcm.googleapis.com') issues.add('FCM_ORIGIN_INVALID');
    if (fcmRequested && fcmTokenUri !== 'https://oauth2.googleapis.com/token') issues.add('FCM_TOKEN_URI_INVALID');
    if (fcmRequested && !PROJECT_ID.test(fcmProjectId)) issues.add('FCM_PROJECT_ID_INVALID');
    if (fcmRequested && !SERVICE_ACCOUNT_EMAIL.test(fcmClientEmail)) issues.add('FCM_CLIENT_EMAIL_INVALID');
    if (fcmRequested && (!PACKAGE_NAME.test(fcmPackageName) || fcmPackageName.length > 255)) issues.add('FCM_PACKAGE_NAME_INVALID');
    if (fcmRequested && !validFcmKey(fcmPrivateKey)) issues.add('FCM_PRIVATE_KEY_INVALID');
    const fcmValid = fcmRequested
        && fcmOrigin === 'https://fcm.googleapis.com'
        && fcmTokenUri === 'https://oauth2.googleapis.com/token'
        && PROJECT_ID.test(fcmProjectId)
        && SERVICE_ACCOUNT_EMAIL.test(fcmClientEmail)
        && PACKAGE_NAME.test(fcmPackageName) && fcmPackageName.length <= 255
        && validFcmKey(fcmPrivateKey)
        && requestTimeoutMs !== null
        && jwtSecret.length >= 32;

    const apns = apnsValid ? {
        origin: apnsOrigin as ApnsMobilePushConfig['origin'],
        teamId: apnsTeamId,
        keyId: apnsKeyId,
        bundleId: apnsBundleId,
        connectTimeoutMs: connectTimeoutMs!,
        requestTimeoutMs: requestTimeoutMs!,
    } : undefined;
    const fcm = fcmValid ? {
        origin: fcmOrigin as FcmMobilePushConfig['origin'],
        tokenUri: fcmTokenUri as FcmMobilePushConfig['tokenUri'],
        projectId: fcmProjectId,
        clientEmail: fcmClientEmail,
        packageName: fcmPackageName,
        requestTimeoutMs: requestTimeoutMs!,
    } : undefined;
    return {
        apns,
        fcm,
        secretResolver,
        readiness: { enabled: true, apns: Boolean(apns), fcm: Boolean(fcm), ready: Boolean(apns && fcm) },
        issues: [...issues],
    };
}
