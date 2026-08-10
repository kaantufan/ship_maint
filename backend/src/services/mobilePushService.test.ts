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
});
