import { test, expect, selectAuditFacility } from './fixtures';

test.describe('SLA Configuration (A-07)', () => {
    test('SLA page loads (not 404)', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        await selectAuditFacility(loggedInAdmin, 'DEFAULT');
        await loggedInAdmin.goto('/slas');
        await expect(loggedInAdmin.getByRole('heading', { level: 1, name: /sla/i })).toBeVisible();
    });

    test('Create button opens modal', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        await selectAuditFacility(loggedInAdmin, 'DEFAULT');
        await loggedInAdmin.goto('/slas');
        await loggedInAdmin.getByTestId('sla-create-btn').click();
        await expect(loggedInAdmin.locator('form')).toBeVisible();
    });
});
