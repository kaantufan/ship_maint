import type { Prisma } from '@prisma/client';
import { MobilePushPayloadSchema, type MobilePushPayload } from '@neryth/shared/mobile';

import { createMobilePushRuntimeConfig } from '../config/mobilePushConfig';
import { getTenantPrisma } from '../config/tenantPrisma';
import { MobileApiError } from './mobileAuthService';
import {
    createNodeMobilePushHttp2Transport,
    createNodeMobilePushHttpTransport,
    isMobilePushProviderError,
} from './mobilePushProviders';
import { createApnsMobilePushAdapter } from './mobilePushProvidersApns';
import { createFcmMobilePushAdapter } from './mobilePushProvidersFcm';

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

type MobilePushCompany = Prisma.CompanyGetPayload<{
    select: { id: true; features: true };
}>;
type MobilePushRegistration = Prisma.MobilePushTokenGetPayload<{
    select: { id: true; platform: true; tokenCiphertext: true };
}>;

interface MobilePushDataClient {
    company: {
        findFirst(args: Prisma.CompanyFindFirstArgs): Promise<MobilePushCompany | null>;
    };
    mobilePushToken: {
        findMany(args: Prisma.MobilePushTokenFindManyArgs): Promise<MobilePushRegistration[]>;
        updateMany?(args: Prisma.MobilePushTokenUpdateManyArgs): Promise<{ count: number }>;
    };
}

export function validateMobilePushPayload(value: unknown): MobilePushPayload {
    const parsed = MobilePushPayloadSchema.safeParse(value);
    if (!parsed.success) {
        throw new MobileApiError(400, 'MOBILE_PUSH_PAYLOAD_INVALID', 'Mobile push payload must be opaque and PII-free');
    }
    return parsed.data;
}

export function createMobilePushService(dependencies: {
    tenantDb: (companyId: string) => MobilePushDataClient;
    adapters?: readonly MobilePushProviderAdapter[];
    now?: () => Date;
}) {
    const adapters = new Map((dependencies.adapters ?? []).map((adapter) => [adapter.platform, adapter]));
    const now = dependencies.now ?? (() => new Date());

    async function dispatch(companyId: string, userId: string, value: unknown) {
        const payload = validateMobilePushPayload(value);
        const db = dependencies.tenantDb(companyId);
        const company = await db.company.findFirst({ where: { id: companyId }, select: { id: true, features: true } });
        const features = company?.features && typeof company.features === 'object' && !Array.isArray(company.features)
            ? company.features as Record<string, unknown>
            : {};
        if (!company || features.mobilePushDeliveryDisabled === true || features.mobileAccessDisabled === true) {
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
            if (registration.platform !== 'APNS' && registration.platform !== 'FCM') {
                results.push({ pushTokenId: registration.id, platform: registration.platform, status: 'NOT_CONFIGURED' as const });
                continue;
            }
            const adapter = adapters.get(registration.platform);
            if (!adapter) {
                results.push({ pushTokenId: registration.id, platform: registration.platform, status: 'NOT_CONFIGURED' as const });
                continue;
            }
            try {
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
            } catch (error) {
                if (!isMobilePushProviderError(error)) {
                    results.push({ pushTokenId: registration.id, platform: registration.platform, status: 'NOT_READY' as const });
                    continue;
                }
                if (error.disposition === 'TERMINAL_TOKEN') {
                    if (!db.mobilePushToken.updateMany) {
                        throw new Error('Mobile push data client cannot revoke terminal provider tokens');
                    }
                    // Compare the exact ciphertext that was sent. A concurrent
                    // registration rotation therefore survives a late provider
                    // rejection for the old token.
                    const revoked = await db.mobilePushToken.updateMany({
                        where: {
                            id: registration.id,
                            userId,
                            tokenCiphertext: registration.tokenCiphertext,
                            revokedAt: null,
                        },
                        data: { revokedAt: now() },
                    });
                    results.push({
                        pushTokenId: registration.id,
                        platform: registration.platform,
                        status: revoked.count === 1 ? 'TOKEN_REVOKED' as const : 'TOKEN_ROTATED' as const,
                    });
                    continue;
                }
                if (error.disposition === 'RETRYABLE') {
                    results.push({
                        pushTokenId: registration.id,
                        platform: registration.platform,
                        status: 'RETRYABLE' as const,
                        ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
                    });
                    continue;
                }
                results.push({
                    pushTokenId: registration.id,
                    platform: registration.platform,
                    status: error.disposition === 'NOT_READY' ? 'NOT_READY' as const : 'REJECTED' as const,
                });
            }
        }
        return { eventId: payload.eventId, deliveries: results };
    }

    return { dispatch };
}

const productionRuntime = createMobilePushRuntimeConfig(process.env);
const productionAdapters: MobilePushProviderAdapter[] = [];
if (productionRuntime.apns) {
    productionAdapters.push(createApnsMobilePushAdapter({
        config: productionRuntime.apns,
        secretResolver: productionRuntime.secretResolver,
        transport: createNodeMobilePushHttp2Transport(),
    }));
}
if (productionRuntime.fcm) {
    productionAdapters.push(createFcmMobilePushAdapter({
        config: productionRuntime.fcm,
        secretResolver: productionRuntime.secretResolver,
        transport: createNodeMobilePushHttpTransport(),
    }));
}

export const mobilePushProviderReadiness = Object.freeze({ ...productionRuntime.readiness });
export const mobilePushProviderConfigurationIssues = Object.freeze([...productionRuntime.issues]);
export const mobilePushService = createMobilePushService({ tenantDb: getTenantPrisma, adapters: productionAdapters });
