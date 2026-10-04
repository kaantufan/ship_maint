import { beforeEach, describe, expect, it, vi } from 'vitest';

const { assertEntitlementMock } = vi.hoisted(() => ({
    assertEntitlementMock: vi.fn(),
}));

vi.mock('./subscriptionUsageService', () => ({
    consumeAiAssistEntitlement: assertEntitlementMock,
    SubscriptionEntitlementError: class SubscriptionEntitlementError extends Error {
        readonly code = 'SUBSCRIPTION_LIMIT_REACHED';
    },
    SubscriptionInactiveError: class SubscriptionInactiveError extends Error {
        readonly code = 'SUBSCRIPTION_INACTIVE';
    },
}));

import { assertAiAssistEntitlement } from './subscriptionAiEntitlementService';

describe('assertAiAssistEntitlement', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        assertEntitlementMock.mockResolvedValue({ allowed: true });
    });

    it('checks the current tenant AI-assist entitlement', async () => {
        await expect(assertAiAssistEntitlement('company-1', 'user-1')).resolves.toEqual({ allowed: true });
        expect(assertEntitlementMock).toHaveBeenCalledWith('company-1', 'user-1');
    });

    it('maps a plan-limit rejection to the public forbidden contract', async () => {
        const { SubscriptionEntitlementError } = await import('./subscriptionUsageService');
        assertEntitlementMock.mockRejectedValue(new SubscriptionEntitlementError('ai', 25, 25, 1));

        await expect(assertAiAssistEntitlement('company-1', 'user-1')).rejects.toMatchObject({
            statusCode: 403,
            code: 'SUBSCRIPTION_AI_LIMIT_REACHED',
        });
    });

    it('maps an inactive subscription to the public forbidden contract', async () => {
        const { SubscriptionInactiveError } = await import('./subscriptionUsageService');
        assertEntitlementMock.mockRejectedValue(new SubscriptionInactiveError());

        await expect(assertAiAssistEntitlement('company-1', 'user-1')).rejects.toMatchObject({
            statusCode: 403,
            code: 'SUBSCRIPTION_INACTIVE',
        });
    });

    it('preserves unexpected measurement failures as fail-closed errors', async () => {
        const failure = new Error('usage unavailable');
        assertEntitlementMock.mockRejectedValue(failure);
        await expect(assertAiAssistEntitlement('company-1', 'user-1')).rejects.toBe(failure);
    });
});
