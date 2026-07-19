// Shared test fixtures: login helper, tenant seed
import { test as base, Page, expect, type BrowserContext } from '@playwright/test';
import {
    attestAuthenticatedAuditSession,
    attestGuardedAuditRuntime,
    type AuthenticatedPrincipal,
} from './guardedAuditRuntime';

export type TestUser = {
    email: string;
    password: string;
    role: 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
};

export const TEST_USERS: Record<string, TestUser> = {
    admin: {
        email: process.env.E2E_ADMIN_EMAIL ?? '',
        password: process.env.E2E_ADMIN_PASSWORD ?? '',
        role: 'ADMIN',
    },
    technician: {
        email: process.env.E2E_TECH_EMAIL ?? '',
        password: process.env.E2E_TECH_PASSWORD ?? '',
        role: 'TECHNICIAN',
    },
};

type CachedSession = {
    cookies: Awaited<ReturnType<BrowserContext['cookies']>>;
    persistedAuth: string | null;
    principal: AuthenticatedPrincipal;
};

// The hostile CP4 suite runs serially but creates a fresh browser context for
// every flow.  Re-authenticating each flow would exercise the login endpoint
// more times than its intentional brute-force limiter allows, obscuring the
// actual authorization/accessibility assertions.  Cache only the real
// httpOnly session cookies and the sanitized persisted principal snapshot from
// the first login for each fixture user; never synthesize tokens or intercept
// API responses.  A fresh test process always performs one real login per
// user, so invalid credentials and expired sessions still fail at the boundary.
const cachedSessions = new Map<string, CachedSession>();

export async function login(page: Page, user: TestUser): Promise<AuthenticatedPrincipal> {
    if (!user.email || !user.password) {
        throw new Error(
            'E2E credentials are not configured. Set the required E2E_*_EMAIL and E2E_*_PASSWORD variables; no fallback account is permitted.',
        );
    }
    const cached = cachedSessions.get(user.email);
    if (cached) {
        await page.context().addCookies(cached.cookies);
        if (cached.persistedAuth) {
            await page.addInitScript(({ key, value }) => {
                window.localStorage.setItem(key, value);
            }, { key: 'auth-storage', value: cached.persistedAuth });
        }
        await page.goto('/dashboard');
        await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
        return cached.principal;
    }

    await page.goto('/login');
    const identifier = page.getByLabel(/email/i);
    const password = page.getByLabel(/password|şifre/i);
    const submit = page.getByRole('button', { name: /sign in|login|giriş/i });
    // Login's form reset effect runs on mount. Wait for the actual hydrated
    // controls before filling so a fast browser run cannot have that reset
    // overwrite the credentials between fill and submit.
    await expect(identifier).toBeVisible();
    await expect(password).toBeVisible();
    await expect(submit).toBeEnabled();
    await identifier.fill(user.email);
    await password.fill(user.password);
    const loginResponse = page.waitForResponse((response) => (
        response.url().includes('/api/auth/login')
        && response.request().method() === 'POST'
    ));
    await submit.click();
    const response = await loginResponse;
    const responseBody = await response.json() as {
        data?: { user?: Partial<AuthenticatedPrincipal> };
    };
    expect(response.ok()).toBe(true);
    const principal = responseBody.data?.user;
    expect(principal).toEqual(expect.objectContaining({
        email: user.email,
        role: user.role,
    }));
    cachedSessions.set(user.email, {
        cookies: await page.context().cookies(),
        persistedAuth: await page.evaluate(() => window.localStorage.getItem('auth-storage')),
        principal: principal as AuthenticatedPrincipal,
    });
    await expect(page).toHaveURL(/\/(dashboard|facilities|facility-setup)?$/, { timeout: 10_000 });
    return principal as AuthenticatedPrincipal;
}

export async function selectAuditFacility(page: Page, sector: string): Promise<string> {
    const trigger = page.locator('button[aria-haspopup="listbox"]').first();
    await expect(trigger).toBeVisible();
    // The authoritative facility query can hydrate the switcher immediately
    // after the shell becomes visible. If that hydration replaces the trigger
    // during the first click, retry only until its semantic open state sticks.
    for (let attempt = 0; attempt < 2; attempt += 1) {
        if (await trigger.getAttribute('aria-expanded') === 'true') break;
        await trigger.click();
    }
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();

    const fixtureName = `Audit ${sector.replace(/_/g, ' ')}`;
    const option = listbox.locator('[data-facility-id]').filter({ hasText: fixtureName }).first();
    await expect(option).toBeVisible();
    const facilityId = await option.getAttribute('data-facility-id');
    expect(facilityId).toBeTruthy();
    await option.click();
    await expect(trigger).toContainText(fixtureName);
    return facilityId!;
}

export const test = base.extend<{ loggedInAdmin: Page; guardedLoggedInAdmin: Page }>({
    loggedInAdmin: async ({ page }, use) => {
        await login(page, TEST_USERS.admin);
        await use(page);
    },
    guardedLoggedInAdmin: async ({ page }, use) => {
        // This request is deliberately the first browser-runtime operation:
        // the contacted backend must prove DB ownership and provider disablement
        // before login can navigate or mutate anything.
        await attestGuardedAuditRuntime(page);
        const principal = await login(page, TEST_USERS.admin);
        await attestAuthenticatedAuditSession(page, principal);
        await use(page);
    },
});

export { expect };
