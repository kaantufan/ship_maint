import { test, expect } from './fixtures';

// Checklist templates are listed in HIDDEN_MODULES
// (frontend/src/config/capabilityRegistry.ts): no work order can use a template.
// When the module comes back, restore the page-load check from git history.
test.describe('Checklist Templates (A-08)', () => {
    test('Checklists route answers 404 while the module is hidden', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/checklists');
        await expect(loggedInAdmin.getByText('404', { exact: true })).toBeVisible();
        await expect(loggedInAdmin.getByRole('heading', {
            level: 1,
            name: /checklist|kontrol listesi/i,
        })).toHaveCount(0);
    });
});
