import type { Frame, Request } from '@playwright/test';
import { test, expect, selectAuditFacility } from './fixtures';

test.describe('Tenant / Facility Isolation (A-05)', () => {
    test('X-Facility-ID header sent on API calls after facility switch', async ({ loggedInAdmin }) => {
        // Start on a non-dashboard route so the first-run greeting/tour cannot
        // cover the global facility switcher. Those overlays are unrelated to
        // the facility-scoping contract this test exercises.
        await loggedInAdmin.goto('/work-orders');
        const selectedFacilityId = await selectAuditFacility(loggedInAdmin, 'MARITIME');

        let scopedRequestPromise: Promise<Request> | undefined;
        let hydrationRequestPromise: Promise<Request> | undefined;
        const armReloadRequests = (frame: Frame) => {
            if (frame !== loggedInAdmin.mainFrame() || scopedRequestPromise) return;
            // Arm synchronously at the new document's commit. Requests issued
            // by the facility switch in the previous document cannot satisfy
            // the reload assertion, including a late /auth/me response.
            scopedRequestPromise = loggedInAdmin.waitForRequest((request) => (
                request.url().includes('/api/work-orders')
                && request.headers()['x-facility-id'] === selectedFacilityId
            ));
            hydrationRequestPromise = loggedInAdmin.waitForRequest((request) => (
                request.url().includes('/api/auth/me') && request.method() === 'GET'
            ));
            // Navigation errors must not leave rejected observer promises
            // unhandled after this test has already failed.
            void scopedRequestPromise.catch(() => undefined);
            void hydrationRequestPromise.catch(() => undefined);
        };
        loggedInAdmin.on('framenavigated', armReloadRequests);
        try {
            await loggedInAdmin.reload();
            expect(scopedRequestPromise, 'Reload must commit its main document.').toBeDefined();
            expect(hydrationRequestPromise).toBeDefined();
            const hydrationRequest = await hydrationRequestPromise!;
            const hydrationResponse = await hydrationRequest.response();
            expect(hydrationResponse?.ok(), 'The reloaded document must hydrate a real session.').toBe(true);
            await expect(loggedInAdmin.getByTestId('facility-switcher-trigger')).toBeVisible();
            const scopedRequest = await scopedRequestPromise!;

            expect(scopedRequest.headers()['x-facility-id']).toBe(selectedFacilityId);
        } finally {
            loggedInAdmin.off('framenavigated', armReloadRequests);
        }
    });
});
