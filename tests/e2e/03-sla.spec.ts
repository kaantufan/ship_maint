import { test, expect } from './fixtures';

test.describe('SLA Configuration (A-07)', () => {
    test('SLA page loads (not 404)', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/slas');
        await expect(loggedInAdmin.getByRole('heading', { name: /sla/i })).toBeVisible();
    });

    test('Create button opens modal', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/slas');
        await loggedInAdmin.getByTestId('sla-create-btn').click();
        await expect(loggedInAdmin.locator('form')).toBeVisible();
    });
});
