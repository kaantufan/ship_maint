import { expect, test } from '@playwright/test';

/**
 * This journey is intentionally opt-in. It requires a disposable admin seed,
 * a loopback app/API and a browser WebAuthn virtual authenticator; enabling it
 * against a live/provider environment would make the test mutate credentials.
 */
test.describe('admin passkey session bootstrap', () => {
    test.skip(process.env.E2E_ENABLE_ADMIN_PASSKEY !== '1', 'requires disposable admin/WebAuthn test fixture');

    test('keeps the protected route after passkey verification and me bootstrap', async ({ page }) => {
        await page.goto('/admin/login');
        await page.getByLabel(/email/i).fill(process.env.E2E_ADMIN_EMAIL ?? '');
        await page.getByLabel(/password/i).fill(process.env.E2E_ADMIN_PASSWORD ?? '');
        await page.getByRole('button', { name: /sign in/i }).click();

        await expect(page.getByRole('heading', { name: /passkey/i })).toBeVisible();
        await page.getByRole('button', { name: /passkey/i }).click();
        await expect(page).toHaveURL(/\/admin(?:\/|$)/);
        await expect(page.getByRole('navigation', { name: /admin/i })).toBeVisible();
        expect(await page.evaluate(() => window.location.pathname)).not.toBe('/admin/login');
    });
});
