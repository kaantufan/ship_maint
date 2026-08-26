import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const { reconcileMock } = vi.hoisted(() => ({ reconcileMock: vi.fn() }));
vi.mock('../services/subscriptionLifecycleService', () => ({
    reconcileSubscriptionLifecycles: reconcileMock,
}));

import { runSubscriptionLifecycleReconciliation } from './subscriptionLifecycleWorker';

describe('subscription lifecycle worker', () => {
    it('delegates one idempotent UTC reconciliation run', async () => {
        const now = new Date('2026-08-23T12:00:00.000Z');
        reconcileMock.mockResolvedValue({ expiredTrials: 2, expiredEnrollments: 3, conflicts: 0 });
        await expect(runSubscriptionLifecycleReconciliation(now)).resolves.toEqual({
            expiredTrials: 2,
            expiredEnrollments: 3,
            conflicts: 0,
        });
        expect(reconcileMock).toHaveBeenCalledWith(now);
    });

    it('is registered and scheduled hourly through the existing queue', () => {
        const source = readFileSync(path.resolve(__dirname, '../services/jobQueue.ts'), 'utf8');
        expect(source).toContain("SUBSCRIPTION_LIFECYCLE_RECONCILE: 'subscription-lifecycle-reconcile'");
        expect(source).toContain('runSubscriptionLifecycleReconciliation()');
        expect(source).toContain("boss.schedule(JOBS.SUBSCRIPTION_LIFECYCLE_RECONCILE, '15 * * * *'");
    });
});
