import { test, expect } from './fixtures';

test.describe('Checklist Templates (A-08)', () => {
    test('Checklists page loads (not 404)', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/checklists');
        await expect(loggedInAdmin.getByRole('heading', {
            level: 1,
            name: /checklist|kontrol listesi/i,
        })).toBeVisible();
    });
});
