import crypto from 'node:crypto';

type MobileE2ePaidTenantRole = 'PRIMARY' | 'DECOY' | 'PRIVACY';

const PAID_ACCESS_START = '2026-01-01T00:00:00.000Z';
const PAID_ACCESS_END = '2099-01-01T00:00:00.000Z';
const READ_ONLY_ENDED_AT = '2026-08-01T00:00:00.000Z';
const PRIVACY_DELETION_REQUESTED_AT = '2026-08-26T00:00:00.000Z';

export function deterministicMobileE2eUuid(runNonce: string, label: string): string {
    const bytes = crypto.createHash('sha256').update(`${runNonce}\u0000${label}`).digest().subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Canonical paid account graph for disposable mobile tests. Keeping this pure
 * lets the contract suite prove determinism without starting the full Prisma
 * fixture process more than once.
 */
export function buildMobileE2ePaidAccountFixture(
    runNonce: string,
    companyId: string,
    tenantRole: MobileE2ePaidTenantRole,
) {
    const startedAt = new Date(PAID_ACCESS_START);
    const currentPeriodEnd = new Date(PAID_ACCESS_END);
    const subscription = {
        id: deterministicMobileE2eUuid(runNonce, tenantRole === 'PRIMARY'
            ? 'subscription'
            : tenantRole === 'DECOY' ? 'decoy-subscription' : 'privacy-subscription'),
        companyId,
        planCode: 'enterprise',
        status: 'ACTIVE' as const,
        source: 'ADMIN' as const,
        provider: 'MANUAL' as const,
        startedAt,
        trialStartedAt: null,
        trialEndsAt: null,
        readOnlyEndsAt: null,
        currentPeriodStart: startedAt,
        currentPeriodEnd,
        cancelAtPeriodEnd: false,
        canceledAt: null,
        endedAt: null,
        version: 1,
    };
    return {
        companyMirror: {
            isActive: true,
            status: 'active',
            subscriptionStartDate: startedAt,
            subscriptionEndDate: currentPeriodEnd,
            trialEndsAt: null,
            suspendedAt: null,
        },
        subscription,
        receipt: {
            subscriptionId: subscription.id,
            status: subscription.status,
            source: subscription.source,
        },
    };
}

/** A coherent canceled subscription whose grace window remains read-only. */
export function buildMobileE2eReadOnlyAccountFixture(runNonce: string, companyId: string) {
    const startedAt = new Date(PAID_ACCESS_START);
    const endedAt = new Date(READ_ONLY_ENDED_AT);
    const readOnlyEndsAt = new Date(PAID_ACCESS_END);
    const subscription = {
        id: deterministicMobileE2eUuid(runNonce, 'read-only-subscription'),
        companyId,
        planCode: 'enterprise',
        status: 'CANCELED' as const,
        source: 'ADMIN' as const,
        provider: 'MANUAL' as const,
        startedAt,
        trialStartedAt: null,
        trialEndsAt: null,
        readOnlyEndsAt,
        currentPeriodStart: startedAt,
        currentPeriodEnd: endedAt,
        cancelAtPeriodEnd: false,
        canceledAt: endedAt,
        endedAt,
        version: 1,
    };
    return {
        companyMirror: {
            isActive: false,
            status: 'canceled',
            subscriptionStartDate: startedAt,
            subscriptionEndDate: endedAt,
            trialEndsAt: null,
            suspendedAt: endedAt,
        },
        subscription,
        receipt: {
            subscriptionId: subscription.id,
            status: subscription.status,
            source: subscription.source,
            mode: 'READ_ONLY' as const,
            readOnlyEndsAt,
        },
    };
}

/** Active commercial graph plus a deterministic privacy-only login marker. */
export function buildMobileE2ePrivacyAccountFixture(runNonce: string, companyId: string) {
    const paid = buildMobileE2ePaidAccountFixture(runNonce, companyId, 'PRIVACY');
    const deletionRequestedAt = new Date(PRIVACY_DELETION_REQUESTED_AT);
    return {
        ...paid,
        deletionRequestedAt,
        receipt: {
            ...paid.receipt,
            mode: 'PRIVACY_STATUS_ONLY' as const,
            deletionRequestedAt,
        },
    };
}
