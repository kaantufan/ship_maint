import { test, expect, selectAuditFacility } from './fixtures';

test.describe('Tenant / Facility Isolation (A-05)', () => {
    test('X-Facility-ID header sent on API calls after facility switch', async ({ loggedInAdmin }) => {
        // Start on a non-dashboard route so the first-run greeting/tour cannot
        // cover the global facility switcher. Those overlays are unrelated to
        // the facility-scoping contract this test exercises.
        await loggedInAdmin.goto('/work-orders');
        const selectedFacilityId = await selectAuditFacility(loggedInAdmin, 'MARITIME');

        const scopedRequestPromise = loggedInAdmin.waitForRequest((request) => (
            request.url().includes('/api/work-orders')
            && request.headers()['x-facility-id'] === selectedFacilityId
        ));

        const hydrationResponse = loggedInAdmin.waitForResponse((response) => (
            response.url().includes('/api/auth/me')
            && response.request().method() === 'GET'
        ));
        await loggedInAdmin.reload();
        expect((await hydrationResponse).ok()).toBe(true);
        await expect(loggedInAdmin.getByTestId('facility-switcher-trigger')).toBeVisible();
        const scopedRequest = await scopedRequestPromise;

        expect(scopedRequest.headers()['x-facility-id']).toBe(selectedFacilityId);
    });
});
