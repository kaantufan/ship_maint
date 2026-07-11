import { test, expect } from './fixtures';

test.describe('Tenant / Facility Isolation (A-05)', () => {
    test('X-Facility-ID header sent on API calls after facility switch', async ({ loggedInAdmin }) => {
        // Start on a non-dashboard route so the first-run greeting/tour cannot
        // cover the global facility switcher. Those overlays are unrelated to
        // the facility-scoping contract this test exercises.
        await loggedInAdmin.goto('/work-orders');
        await loggedInAdmin.getByRole('button', { name: /select facility/i }).click();

        const facilityOption = loggedInAdmin.getByRole('button', {
            name: /^MV Marmara Star (General|Maritime)$/i,
        });
        await expect(facilityOption).toBeVisible();
        await facilityOption.click();

        const selectedFacilityId = await loggedInAdmin.evaluate(() => {
            const stored = localStorage.getItem('facility-storage');
            if (!stored) return null;
            return JSON.parse(stored).state?.currentFacilityId as string | null;
        });
        expect(selectedFacilityId).toBeTruthy();

        const scopedRequestPromise = loggedInAdmin.waitForRequest((request) => (
            request.url().includes('/api/work-orders')
            && request.headers()['x-facility-id'] === selectedFacilityId
        ));

        await loggedInAdmin.reload();
        const scopedRequest = await scopedRequestPromise;

        expect(scopedRequest.headers()['x-facility-id']).toBe(selectedFacilityId);
    });
});
