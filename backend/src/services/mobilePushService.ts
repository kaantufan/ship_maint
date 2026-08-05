import { MobilePushPayloadSchema, type MobilePushPayload } from '@neryth/shared/mobile';

import { getTenantPrisma } from '../config/tenantPrisma';
import { MobileApiError } from './mobileAuthService';

export type MobilePushDeliveryIntent = {
    companyId: string;
    userId: string;
    pushTokenId: string;
    /** Encrypted-at-rest registration token; adapters must resolve it inside the trusted provider boundary. */
    tokenCiphertext: string;
    payload: MobilePushPayload;
};

export interface MobilePushProviderAdapter {
    readonly platform: 'APNS' | 'FCM';
    send(intent: MobilePushDeliveryIntent): Promise<{ providerMessageId: string }>;
}

export type ApnsMobilePushAdapter = MobilePushProviderAdapter & { readonly platform: 'APNS' };
export type FcmMobilePushAdapter = MobilePushProviderAdapter & { readonly platform: 'FCM' };

export function validateMobilePushPayload(value: unknown): MobilePushPayload {
    const parsed = MobilePushPayloadSchema.safeParse(value);
    if (!parsed.success) {
        throw new MobileApiError(400, 'MOBILE_PUSH_PAYLOAD_INVALID', 'Mobile push payload must be opaque and PII-free');
    }
    return parsed.data;
}

export function createMobilePushService(dependencies: {
    tenantDb: (companyId: string) => any;
    adapters?: readonly MobilePushProviderAdapter[];
}) {
    const adapters = new Map((dependencies.adapters ?? []).map((adapter) => [adapter.platform, adapter]));

    async function dispatch(companyId: string, userId: string, value: unknown) {
        const payload = validateMobilePushPayload(value);
        const db = dependencies.tenantDb(companyId);
        const company = await db.company.findFirst({ where: { id: companyId }, select: { id: true, features: true } });
        const features = company?.features && typeof company.features === 'object' && !Array.isArray(company.features)
            ? company.features as Record<string, unknown>
            : {};
        if (!company || features.mobilePushDeliveryDisabled === true) {
            throw new MobileApiError(503, 'MOBILE_PUSH_DELIVERY_DISABLED', 'Mobile push delivery is temporarily disabled');
        }
        const registrations = await db.mobilePushToken.findMany({
            where: {
                userId,
                revokedAt: null,
                device: { isActive: true, revokedAt: null },
            },
            select: { id: true, platform: true, tokenCiphertext: true },
            take: 20,
        });
        const results = [];
        for (const registration of registrations) {
            const adapter = adapters.get(registration.platform);
            if (!adapter) {
                results.push({ pushTokenId: registration.id, platform: registration.platform, status: 'NOT_CONFIGURED' as const });
                continue;
            }
            const sent = await adapter.send({
                companyId,
                userId,
                pushTokenId: registration.id,
                tokenCiphertext: registration.tokenCiphertext,
                payload,
            });
            results.push({
                pushTokenId: registration.id,
                platform: registration.platform,
                status: 'SUBMITTED' as const,
                providerMessageId: sent.providerMessageId,
            });
        }
        return { eventId: payload.eventId, deliveries: results };
    }

    return { dispatch };
}

export const mobilePushService = createMobilePushService({ tenantDb: getTenantPrisma });
