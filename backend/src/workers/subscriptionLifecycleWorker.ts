import { reconcileSubscriptionLifecycles } from '../services/subscriptionLifecycleService';

export async function runSubscriptionLifecycleReconciliation(now = new Date()) {
    return reconcileSubscriptionLifecycles(now);
}
