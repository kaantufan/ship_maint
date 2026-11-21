import { test, expect, login, prepareLoginPage, TEST_USERS } from './fixtures';

test.describe('Login & Authentication', () => {
    test('admin can login with valid credentials', async ({ page }) => {
        await login(page, TEST_USERS.admin);
        await expect(page).not.toHaveURL(/\/login/, { timeout: 10_000 });
    });

    test('invalid credentials show an error without poisoning the seeded admin account', async ({ page }) => {
        await prepareLoginPage(page);
        // A unique nonexistent identifier exercises the same public 401 response while
        // keeping brute-force counters for the shared seeded admin untouched. Repeated
        // local/CI runs must not lock out every subsequent authenticated test.
        await page.getByLabel(/email/i).fill(`invalid-e2e-${Date.now()}@example.invalid`);
        await page.getByLabel(/password|şifre/i).fill('WrongPassword');
        const rejectedLogin = page.waitForResponse((response) => (
            response.url().includes('/api/auth/login')
            && response.request().method() === 'POST'
        ));
        await page.getByRole('button', { name: /sign in|login|giriş/i }).click();
        expect((await rejectedLogin).status()).toBe(401);
        const error = page.getByRole('alert');
        await expect(error).toBeVisible({ timeout: 5_000 });
        await expect(error).toHaveText(/invalid|incorrect|hatalı/i);
        await expect(page).toHaveURL(/\/login(?:\?|$)/);
    });

    test('protected route redirects to /login when logged out', async ({ page }) => {
        await page.goto('/work-orders');
        await expect(page).toHaveURL(/\/login/);
    });
});
