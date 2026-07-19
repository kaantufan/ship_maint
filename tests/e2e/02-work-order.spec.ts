import { test, expect } from './fixtures';

test.describe('Work Order CRUD', () => {
    test('admin can navigate to work orders list', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        await expect(loggedInAdmin.getByRole('heading', { level: 1, name: /work orders|iş emirleri/i })).toBeVisible();
    });

    test('work order list loads and shows records or empty state', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        // The responsive list renders cards on the current design and may render table
        // rows on wider/legacy variants. Either populated representation or the empty
        // state proves the query finished successfully.
        await expect.poll(async () => {
            const hasRows = await loggedInAdmin.locator('tbody tr').count() > 0;
            const hasCards = await loggedInAdmin.getByText(/^WO-\d{4}-\d+$/).count() > 0;
            const emptyHeading = loggedInAdmin.getByRole('heading', {
                name: /no.*work orders|henüz.*iş emri/i,
            });
            const hasEmpty = await emptyHeading.count() > 0 && await emptyHeading.first().isVisible();
            return hasRows || hasCards || hasEmpty;
        }).toBe(true);
    });
});
