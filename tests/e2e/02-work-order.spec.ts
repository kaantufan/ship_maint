import { test, expect } from './fixtures';

test.describe('Work Order CRUD', () => {
    test('admin can navigate to work orders list', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        await expect(loggedInAdmin.getByRole('heading', { name: /work orders|iş emirleri/i })).toBeVisible();
    });

    test('work order list loads and shows table or empty state', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        // Either rows exist OR empty-state message
        const hasRows = await loggedInAdmin.locator('tbody tr').count() > 0;
        const hasEmpty = await loggedInAdmin.locator('text=/no.*work orders|henüz.*iş emri/i').isVisible();
        expect(hasRows || hasEmpty).toBe(true);
    });
});
