import { generateKeyPairSync } from 'crypto';
import { describe, expect, it, vi } from 'vitest';

import { createMobilePushService, validateMobilePushPayload } from './mobilePushService';
import { MobilePushProviderError } from './mobilePushProviders';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const payload = {
    protocolVersion: 2,
    eventId: '33333333-3333-4333-8333-333333333333',
    eventType: 'RECORD_CHANGED',
    deepLinkHint: { target: 'WORK_ORDER', recordId: '44444444-4444-4444-8444-444444444444' },
};

describe('mobile push provider boundary', () => {
    it.each(['personName', 'facilityName', 'defect', 'cost', 'maintenanceDetail'])('rejects PII field %s before database access', async (field) => {
        expect(() => validateMobilePushPayload({ ...payload, [field]: 'secret' }))
            .toThrowError(expect.objectContaining({ code: 'MOBILE_PUSH_PAYLOAD_INVALID' }));
    });

    it('selects only active owned registrations and dispatches through the matching APNs/FCM abstraction', async () => {
        const findMany = vi.fn().mockResolvedValue([{ id: 'push-1', platform: 'APNS', tokenCiphertext: 'v1.encrypted' }]);
        const db = {
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
            mobilePushToken: { findMany },
        };
        const send = vi.fn().mockResolvedValue({ providerMessageId: 'apns-message-1' });
        const service = createMobilePushService({
            tenantDb: () => db,
            adapters: [{ platform: 'APNS', send }],
        });

        await expect(service.dispatch(COMPANY_ID, USER_ID, payload)).resolves.toEqual({
            eventId: payload.eventId,
            deliveries: [{ pushTokenId: 'push-1', platform: 'APNS', status: 'SUBMITTED', providerMessageId: 'apns-message-1' }],
        });
        expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                userId: USER_ID,
                revokedAt: null,
                device: { isActive: true, revokedAt: null },
            },
        }));
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            companyId: COMPANY_ID,
            userId: USER_ID,
            pushTokenId: 'push-1',
            tokenCiphertext: 'v1.encrypted',
            payload,
        }));
    });

    it('CAS-revokes only the exact stale ciphertext after a terminal provider token signal', async () => {
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const db = {
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
            mobilePushToken: { findMany: vi.fn().mockResolvedValue([
                { id: 'push-1', platform: 'APNS', tokenCiphertext: 'v1.old' },
                { id: 'push-2', platform: 'APNS', tokenCiphertext: 'v1.rotated' },
            ]), updateMany },
        };
        const send = vi.fn()
            .mockRejectedValueOnce(new MobilePushProviderError('MOBILE_PUSH_TOKEN_TERMINAL', 'TERMINAL_TOKEN', 'Push token is no longer registered'))
            .mockRejectedValueOnce(new MobilePushProviderError('MOBILE_PUSH_PROVIDER_RATE_LIMITED', 'RETRYABLE', 'Push provider rate limited', { retryAfterMs: 12_000 }));
        const service = createMobilePushService({ tenantDb: () => db, adapters: [{ platform: 'APNS', send }], now: () => new Date('2026-08-10T12:00:00Z') });

        await expect(service.dispatch(COMPANY_ID, USER_ID, payload)).resolves.toEqual({
            eventId: payload.eventId,
            deliveries: [
                { pushTokenId: 'push-1', platform: 'APNS', status: 'TOKEN_REVOKED' },
                { pushTokenId: 'push-2', platform: 'APNS', status: 'RETRYABLE', retryAfterMs: 12_000 },
            ],
        });
        expect(updateMany).toHaveBeenCalledWith({
            where: { id: 'push-1', userId: USER_ID, tokenCiphertext: 'v1.old', revokedAt: null },
            data: { revokedAt: new Date('2026-08-10T12:00:00Z') },
        });
    });

    it('does not revoke a concurrently rotated token and sanitizes unknown provider failures', async () => {
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const db = {
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
            mobilePushToken: { findMany: vi.fn().mockResolvedValue([
                { id: 'push-1', platform: 'FCM', tokenCiphertext: 'v1.old' },
                { id: 'push-2', platform: 'FCM', tokenCiphertext: 'v1.current' },
            ]), updateMany },
        };
        const send = vi.fn()
            .mockRejectedValueOnce(new MobilePushProviderError('MOBILE_PUSH_TOKEN_TERMINAL', 'TERMINAL_TOKEN', 'Push token is no longer registered'))
            .mockRejectedValueOnce(new Error('provider body contains person@example.test password=secret'));
        const service = createMobilePushService({ tenantDb: () => db, adapters: [{ platform: 'FCM', send }] });

        await expect(service.dispatch(COMPANY_ID, USER_ID, payload)).resolves.toEqual({
            eventId: payload.eventId,
            deliveries: [
                { pushTokenId: 'push-1', platform: 'FCM', status: 'TOKEN_ROTATED' },
                { pushTokenId: 'push-2', platform: 'FCM', status: 'NOT_READY' },
            ],
        });
    });

    it('fails closed when the tenant or delivery feature is disabled', async () => {
        const findMany = vi.fn();
        const tenantDb = vi.fn(() => ({
            company: { findFirst: vi.fn().mockResolvedValue(null) },
            mobilePushToken: { findMany },
        }));
        const missingCompany = createMobilePushService({ tenantDb });
        await expect(missingCompany.dispatch(COMPANY_ID, USER_ID, payload)).rejects.toMatchObject({
            statusCode: 503,
            code: 'MOBILE_PUSH_DELIVERY_DISABLED',
        });
        expect(findMany).not.toHaveBeenCalled();

        const disabled = createMobilePushService({
            tenantDb: () => ({
                company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: { mobilePushDeliveryDisabled: true } }) },
                mobilePushToken: { findMany },
            }),
        });
        await expect(disabled.dispatch(COMPANY_ID, USER_ID, payload)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_DELIVERY_DISABLED',
        });
        expect(findMany).not.toHaveBeenCalled();

        const accessDisabled = createMobilePushService({
            tenantDb: () => ({
                company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: { mobileAccessDisabled: true } }) },
                mobilePushToken: { findMany },
            }),
        });
        await expect(accessDisabled.dispatch(COMPANY_ID, USER_ID, payload)).rejects.toMatchObject({
            code: 'MOBILE_PUSH_DELIVERY_DISABLED',
        });
        expect(findMany).not.toHaveBeenCalled();
    });

    it('reports unsupported platforms, missing adapters, and all non-terminal provider dispositions', async () => {
        const db = {
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: [] }) },
            mobilePushToken: { findMany: vi.fn().mockResolvedValue([
                { id: 'unknown', platform: 'WEB', tokenCiphertext: 'v1.web' },
                { id: 'missing', platform: 'FCM', tokenCiphertext: 'v1.fcm' },
                { id: 'not-ready', platform: 'APNS', tokenCiphertext: 'v1.not-ready' },
                { id: 'permanent', platform: 'APNS', tokenCiphertext: 'v1.permanent' },
                { id: 'retry', platform: 'APNS', tokenCiphertext: 'v1.retry' },
            ]) },
        };
        const send = vi.fn()
            .mockRejectedValueOnce(new MobilePushProviderError('NOT_READY', 'NOT_READY', 'not ready'))
            .mockRejectedValueOnce(new MobilePushProviderError('REJECTED', 'PERMANENT', 'rejected'))
            .mockRejectedValueOnce(new MobilePushProviderError('RETRY', 'RETRYABLE', 'retry'));
        const service = createMobilePushService({ tenantDb: () => db, adapters: [{ platform: 'APNS', send }] });

        await expect(service.dispatch(COMPANY_ID, USER_ID, payload)).resolves.toEqual({
            eventId: payload.eventId,
            deliveries: [
                { pushTokenId: 'unknown', platform: 'WEB', status: 'NOT_CONFIGURED' },
                { pushTokenId: 'missing', platform: 'FCM', status: 'NOT_CONFIGURED' },
                { pushTokenId: 'not-ready', platform: 'APNS', status: 'NOT_READY' },
                { pushTokenId: 'permanent', platform: 'APNS', status: 'REJECTED' },
                { pushTokenId: 'retry', platform: 'APNS', status: 'RETRYABLE' },
            ],
        });
    });

    it('refuses to claim terminal revocation when the scoped data client lacks CAS support', async () => {
        const db = {
            company: { findFirst: vi.fn().mockResolvedValue({ id: COMPANY_ID, features: {} }) },
            mobilePushToken: { findMany: vi.fn().mockResolvedValue([
                { id: 'push-1', platform: 'APNS', tokenCiphertext: 'v1.old' },
            ]) },
        };
        const send = vi.fn().mockRejectedValue(
            new MobilePushProviderError('MOBILE_PUSH_TOKEN_TERMINAL', 'TERMINAL_TOKEN', 'terminal'),
        );
        const service = createMobilePushService({ tenantDb: () => db, adapters: [{ platform: 'APNS', send }] });
        await expect(service.dispatch(COMPANY_ID, USER_ID, payload))
            .rejects.toThrow('Mobile push data client cannot revoke terminal provider tokens');
    });

    it('constructs both production adapters only when the exact runtime configuration is ready', async () => {
        const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
            .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
            .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        const environment = {
            MOBILE_PUSH_ENABLED: 'true',
            JWT_SECRET: 'mobile-push-test-jwt-secret-at-least-32-characters',
            MOBILE_PUSH_APNS_ORIGIN: 'https://api.push.apple.com',
            MOBILE_PUSH_APNS_TEAM_ID: 'TEAMID1234',
            MOBILE_PUSH_APNS_KEY_ID: 'KEYID12345',
            MOBILE_PUSH_APNS_BUNDLE_ID: 'com.neryth.mobile',
            MOBILE_PUSH_APNS_PRIVATE_KEY: ec,
            MOBILE_PUSH_FCM_ORIGIN: 'https://fcm.googleapis.com',
            MOBILE_PUSH_FCM_TOKEN_URI: 'https://oauth2.googleapis.com/token',
            MOBILE_PUSH_FCM_PROJECT_ID: 'neryth-prod',
            MOBILE_PUSH_FCM_CLIENT_EMAIL: 'push@neryth-prod.iam.gserviceaccount.com',
            MOBILE_PUSH_FCM_PACKAGE_NAME: 'com.neryth.mobile',
            MOBILE_PUSH_FCM_PRIVATE_KEY: rsa,
        } as const;
        const previous = new Map(Object.keys(environment).map((name) => [name, process.env[name]]));
        for (const [name, value] of Object.entries(environment)) process.env[name] = value;
        vi.resetModules();
        try {
            const production = await import('./mobilePushService');
            expect(production.mobilePushProviderReadiness).toEqual({ enabled: true, apns: true, fcm: true, ready: true });
            expect(production.mobilePushProviderConfigurationIssues).toEqual([]);
        } finally {
            for (const [name, value] of previous) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
            vi.resetModules();
        }
    });
});
