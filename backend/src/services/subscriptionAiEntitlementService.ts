import { ForbiddenError } from '../utils/errors';
import {
    consumeAiAssistEntitlement,
    SubscriptionEntitlementError,
    SubscriptionInactiveError,
} from './subscriptionUsageService';

/**
 * Enforce the commercial AI-assist allowance before a chat reaches a paid
 * provider. Existing provider token/cost reservations remain a separate,
 * stricter safety boundary.
 */
export async function assertAiAssistEntitlement(companyId: string, userId: string) {
    try {
        return await consumeAiAssistEntitlement(companyId, userId);
    } catch (error) {
        if (error instanceof SubscriptionEntitlementError) {
            throw new ForbiddenError(
                'The monthly AI-assist allowance has been reached.',
                'SUBSCRIPTION_AI_LIMIT_REACHED',
            );
        }
        if (error instanceof SubscriptionInactiveError) {
            throw new ForbiddenError(
                'The subscription is not active.',
                'SUBSCRIPTION_INACTIVE',
            );
        }
        throw error;
    }
}
