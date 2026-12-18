import { test, expect, selectAuditFacility } from './fixtures';

// SLA is listed in HIDDEN_MODULES (frontend/src/config/capabilityRegistry.ts):
// nothing ever attaches an SLA to a work order, so the module is hidden.
// When it comes back, restore the page and create-modal checks from git history.
test.describe('SLA Configuration (A-07)', () => {
    test('SLA route answers 404 while the module is hidden', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/work-orders');
        await selectAuditFacility(loggedInAdmin, 'DEFAULT');
        await loggedInAdmin.goto('/slas');
        await expect(loggedInAdmin.getByText('404', { exact: true })).toBeVisible();
        await expect(loggedInAdmin.getByTestId('sla-create-btn')).toHaveCount(0);
    });

    test('the legacy /sla alias answers 404 too', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/sla');
        await expect(loggedInAdmin.getByText('404', { exact: true })).toBeVisible();
        await expect(loggedInAdmin).toHaveURL(/\/sla$/);
    });
});
