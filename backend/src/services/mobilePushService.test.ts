import { describe, expect, it, vi } from 'vitest';

import { createMobilePushService, validateMobilePushPayload } from './mobilePushService';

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
});
