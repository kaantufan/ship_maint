import { test, expect, TEST_USERS } from './fixtures';

test.describe('Login & Authentication', () => {
    test('admin can login with valid credentials', async ({ page }) => {
        await page.goto('/login');
        await page.getByLabel(/email/i).fill(TEST_USERS.admin.email);
        await page.getByLabel(/password|şifre/i).fill(TEST_USERS.admin.password);
        await page.getByRole('button', { name: /sign in|login|giriş/i }).click();
        await expect(page).not.toHaveURL(/\/login/, { timeout: 10_000 });
    });

    test('invalid password shows error', async ({ page }) => {
        await page.goto('/login');
        await page.getByLabel(/email/i).fill(TEST_USERS.admin.email);
        await page.getByLabel(/password|şifre/i).fill('WrongPassword');
        await page.getByRole('button', { name: /sign in|login|giriş/i }).click();
        await expect(page.locator('text=/invalid|incorrect|hatalı/i')).toBeVisible({ timeout: 5_000 });
    });

    test('protected route redirects to /login when logged out', async ({ page }) => {
        await page.goto('/work-orders');
        await expect(page).toHaveURL(/\/login/);
    });
});
