import {
    CACHED_AUTH_SEED_MARKER,
    dismissOnboardingTour,
    test,
    expect,
    invalidateCachedSession,
    login,
    prepareLoginPage,
    TEST_USERS,
} from './fixtures';

test.describe('Login & Authentication', () => {
    test.describe.configure({ mode: 'serial' });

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
        await page.getByRole('button', { name: /sign in|login|giriş/i }).click();
        await expect(page.locator('text=/invalid|incorrect|hatalı/i')).toBeVisible({ timeout: 5_000 });
    });

    test('protected route redirects to /login when logged out', async ({ page }) => {
        await page.goto('/work-orders');
        await expect(page).toHaveURL(/\/login/);
    });

    test('cached persisted bootstrap shares exactly one authoritative principal request', async ({
        page,
        context,
    }) => {
        await login(page, TEST_USERS.admin);
        const cachedPage = await context.newPage();
        let meRequests = 0;
        cachedPage.on('request', (request) => {
            if (
                request.method() === 'GET'
                && new URL(request.url()).pathname.endsWith('/api/auth/me')
            ) {
                meRequests += 1;
            }
        });

        await login(cachedPage, TEST_USERS.admin);

        expect(meRequests).toBe(1);
        console.info(`AUTH_PRINCIPAL_BROWSER_REPRO mode=normal meRequests=${meRequests}`);
        await cachedPage.close();
    });
});

test.describe('Login & Authentication', () => {
    test.describe.configure({ mode: 'serial' });
    // Playwright cannot route requests once a service worker controls the
    // page. Only these auth-recovery cases inject exact 401 responses; the
    // baseline login cases above keep the production worker enabled.
    test.use({ serviceWorkers: 'block' });

    test('refresh recovery uses three principal requests and secure logout clears cookies once', async ({
        page,
    }) => {
        let meRequests = 0;
        let refreshRequests = 0;
        let logoutRequests = 0;
        let logoutResponseOk: boolean | null = null;
        await page.route('**/api/auth/me', async (route) => {
            meRequests += 1;
            if (meRequests === 1) {
                await route.fulfill({
                    status: 401,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        error: { code: 'TOKEN_EXPIRED', message: 'Token expired' },
                    }),
                });
                return;
            }
            await route.continue();
        });
        page.on('request', (request) => {
            const pathname = new URL(request.url()).pathname;
            if (request.method() === 'POST' && pathname.endsWith('/api/auth/refresh')) {
                refreshRequests += 1;
            }
            if (request.method() === 'POST' && pathname.endsWith('/api/auth/logout')) {
                logoutRequests += 1;
            }
        });
        page.on('response', (response) => {
            if (
                response.request().method() === 'POST'
                && new URL(response.url()).pathname.endsWith('/api/auth/logout')
            ) {
                logoutResponseOk = response.ok();
            }
        });

        try {
            await test.step('auth-refresh:login-and-converge', async () => {
                await login(page, TEST_USERS.admin);
                expect({ meRequests, refreshRequests }).toEqual({
                    meRequests: 3,
                    refreshRequests: 1,
                });
            });

            let cookieCleared = false;
            await test.step('auth-refresh:bounded-secure-logout', async () => {
                await dismissOnboardingTour(page);
                const logoutButton = page
                    .getByRole('button', { name: /log out|logout|çıkış/i })
                    .first();
                await expect(logoutButton).toBeVisible();
                await expect(logoutButton).toBeEnabled();
                await logoutButton.click({ timeout: 5_000 });
                await expect.poll(() => ({
                    logoutRequests,
                    logoutResponseOk,
                })).toEqual({
                    logoutRequests: 1,
                    logoutResponseOk: true,
                });
                await expect(page).toHaveURL(/\/login(?:\?|$)/);

                await expect.poll(async () => {
                    const cookieNames = (await page.context().cookies())
                        .map((cookie) => cookie.name);
                    cookieCleared = (
                        !cookieNames.includes('access_token')
                        && !cookieNames.includes('refresh_token')
                    );
                    return cookieCleared;
                }).toBe(true);
            });

            console.info(
                `AUTH_PRINCIPAL_BROWSER_REPRO mode=refresh meRequests=${meRequests} refreshRequests=${refreshRequests}`,
            );
            console.info(
                `LOGOUT_BROWSER_REPRO logoutRequests=${logoutRequests} cookieCleared=${cookieCleared}`,
            );
        } finally {
            invalidateCachedSession(TEST_USERS.admin);
        }
    });

    test('cached seed cannot resurrect a session after 401 refresh failure and hard navigation', async ({
        page,
        context,
    }) => {
        await login(page, TEST_USERS.admin);
        const cachedPage = await context.newPage();
        await login(cachedPage, TEST_USERS.admin);
        // Keep this case scoped to cached-page hard navigation. Cross-tab
        // logout propagation has its own session-boundary security coverage;
        // leaving the seed tab alive would add origin-wide refresh-lock and
        // BroadcastChannel races to a fixture one-shot regression.
        await page.close();

        let meRequests = 0;
        let refreshRequests = 0;
        await cachedPage.route('**/api/auth/me', async (route) => {
            meRequests += 1;
            await route.fulfill({
                status: 401,
                contentType: 'application/json',
                body: JSON.stringify({
                    error: { code: 'TOKEN_EXPIRED', message: 'Token expired' },
                }),
            });
        });
        await cachedPage.route('**/api/auth/refresh', async (route) => {
            refreshRequests += 1;
            await route.fulfill({
                status: 401,
                contentType: 'application/json',
                body: JSON.stringify({
                    error: { code: 'REFRESH_INVALID', message: 'Session expired' },
                }),
            });
        });

        try {
            const readTerminalState = () => cachedPage.evaluate((marker) => ({
                pathname: window.location.pathname,
                authStored: window.localStorage.getItem('auth-storage') !== null,
                seedMarker: window.sessionStorage.getItem(marker),
            }), CACHED_AUTH_SEED_MARKER);

            await cachedPage.reload();
            await expect.poll(readTerminalState).toEqual({
                pathname: '/login',
                authStored: false,
                seedMarker: '1',
            });

            await cachedPage.goto('/dashboard');
            await expect.poll(readTerminalState).toEqual({
                pathname: '/login',
                authStored: false,
                seedMarker: '1',
            });
            expect(meRequests).toBe(1);
            expect(refreshRequests).toBe(1);
            console.info(
                'AUTH_RESURRECTION_BROWSER_REPRO user=null isAuthenticated=false storage=null',
            );
        } finally {
            await cachedPage.unrouteAll({ behavior: 'wait' });
            await cachedPage.request.post('/api/auth/logout');
            invalidateCachedSession(TEST_USERS.admin);
            await cachedPage.close();
        }
    });
});
