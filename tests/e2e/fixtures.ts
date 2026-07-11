// Shared test fixtures: login helper, tenant seed
import { test as base, Page, expect } from '@playwright/test';

export type TestUser = {
    email: string;
    password: string;
    role: 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
};

export const TEST_USERS: Record<string, TestUser> = {
    admin: {
        email: process.env.E2E_ADMIN_EMAIL || 'ops.admin@demo.com',
        password: process.env.E2E_ADMIN_PASSWORD || 'DemoAdmin!2026',
        role: 'ADMIN',
    },
    technician: {
        email: process.env.E2E_TECH_EMAIL || 'second.eng@demo.com',
        password: process.env.E2E_TECH_PASSWORD || 'SecondDemo!2026',
        role: 'TECHNICIAN',
    },
};

export async function login(page: Page, user: TestUser) {
    await page.goto('/login');
    await page.getByLabel(/email/i).fill(user.email);
    await page.getByLabel(/password|şifre/i).fill(user.password);
    await page.getByRole('button', { name: /sign in|login|giriş/i }).click();
    await expect(page).toHaveURL(/\/(dashboard|facilities|facility-setup)?$/, { timeout: 10_000 });
}

export const test = base.extend<{ loggedInAdmin: Page }>({
    loggedInAdmin: async ({ page }, use) => {
        await login(page, TEST_USERS.admin);
        await use(page);
    },
});

export { expect };
