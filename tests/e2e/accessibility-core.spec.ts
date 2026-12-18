import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, login, TEST_USERS } from './fixtures';
import { getNavigationItemForPath, isModuleHidden } from '../../frontend/src/config/capabilityRegistry';

type StateContract = {
    name: string;
    markers: readonly string[];
};

type AccessibilityRouteContract = {
    route: string;
    source: string;
    sourceTest: string;
    routeMarker: string;
    guardMarker?: string;
    states: readonly StateContract[];
};

const repoRoot = fs.existsSync(path.join(process.cwd(), 'frontend'))
    ? process.cwd()
    : path.resolve(process.cwd(), '../..');
const source = (relativePath: string): string => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

/**
 * Static contract for the pages that form the core authenticated workflow.
 *
 * This is intentionally source-level evidence: it proves that the route and
 * its state affordances remain wired in the checkout, but it does not claim a
 * rendered browser result. The guarded browser test below owns that claim.
 */
const ACCESSIBILITY_CORE_ROUTES: readonly AccessibilityRouteContract[] = [
    {
        route: '/login',
        source: 'frontend/src/pages/Login.tsx',
        sourceTest: 'frontend/src/pages/Login.test.tsx',
        routeMarker: '<Route path="/login"',
        states: [
            { name: 'heading-and-form-labels', markers: ['<h1', '<form', 'htmlFor="login-identifier"', 'htmlFor="login-password"'] },
            { name: 'submit-loading-disabled', markers: ['isLoading', 'disabled={isLoading}'] },
            { name: 'validation-and-request-error', markers: ['errors.identifier', 'errors.password', 'toast.error'] },
        ],
    },
    {
        route: '/dashboard',
        source: 'frontend/src/pages/Dashboard.tsx',
        sourceTest: 'frontend/src/pages/Dashboard.test.tsx',
        routeMarker: 'path="dashboard"',
        guardMarker: '<DashboardRoute>',
        states: [
            { name: 'loading-skeleton', markers: ['statsLoading', 'if (statsLoading)', 'skeleton'] },
            { name: 'heading', markers: ['<h1', 'pageHeading'] },
        ],
    },
    {
        route: '/work-orders',
        source: 'frontend/src/pages/WorkOrders.tsx',
        sourceTest: 'frontend/src/pages/WorkOrders.test.tsx',
        routeMarker: 'path="work-orders"',
        guardMarker: '<RequireNavigation navigationId="work-orders">',
        states: [
            { name: 'loading-and-empty', markers: ['isLoading', '<EmptyState'] },
            { name: 'semantic-view-and-filter-controls', markers: ['aria-pressed=', 'aria-expanded=', 'aria-label='] },
            { name: 'heading', markers: ['<h1'] },
        ],
    },
    {
        route: '/maintenance',
        source: 'frontend/src/pages/Maintenance.tsx',
        sourceTest: 'frontend/src/pages/Maintenance.test.tsx',
        routeMarker: 'path="maintenance"',
        guardMarker: '<RequireNavigation navigationId="maintenance">',
        states: [
            { name: 'loading-and-error', markers: ['isLoading', 'isError'] },
            { name: 'scope-change-status', markers: ['role="status"', 'accessChangedLevel'] },
            { name: 'mutation-disabled', markers: ['disabled=', 'cascadeSubmissionBlocked'] },
            { name: 'heading-and-filter-labels', markers: ['<h1', 'aria-label='] },
        ],
    },
    {
        route: '/facilities',
        source: 'frontend/src/pages/Facilities.tsx',
        sourceTest: 'frontend/src/pages/Facilities.test.tsx',
        routeMarker: 'path="facilities"',
        guardMarker: '<RequireNavigation navigationId="facilities">',
        states: [
            { name: 'loading-error-empty', markers: ['isLoading', 'isError', 'facilities.length === 0'] },
            { name: 'heading-and-action-labels', markers: ['<h1', 'aria-label=', 'disabled='] },
        ],
    },
    {
        route: '/access-management',
        source: 'frontend/src/pages/AccessManagement.tsx',
        sourceTest: 'frontend/src/pages/AccessManagement.test.tsx',
        routeMarker: 'path="access-management"',
        guardMarker: '<TenantAccessRoute>',
        states: [
            { name: 'loading-and-error', markers: ['usersQuery.isLoading', 'usersQuery.isError', 'role="alert"'] },
            { name: 'live-and-empty-status', markers: ['aria-live="polite"', 'users.length === 0'] },
            { name: 'mutation-disabled-and-associated-errors', markers: ['disabled=', 'aria-describedby=', 'aria-invalid='] },
            { name: 'heading', markers: ['<h1'] },
        ],
    },
    {
        route: '/slas',
        source: 'frontend/src/pages/SLAs.tsx',
        sourceTest: 'frontend/src/pages/SLAs.test.tsx',
        routeMarker: 'path="slas"',
        guardMarker: '<RequireFeature feature="SLA">',
        states: [
            { name: 'feature-disabled', markers: ['data-testid="sla-disabled-state"', 'unavailableTitle'] },
            { name: 'loading-error-empty', markers: ['isLoading', 'isError', 'slas.length === 0'] },
            { name: 'dialog-and-mutation-disabled', markers: ['role="dialog"', 'aria-modal="true"', 'disabled='] },
            { name: 'heading', markers: ['<h1'] },
        ],
    },
    {
        route: '/checklists',
        source: 'frontend/src/pages/Checklists.tsx',
        sourceTest: 'frontend/src/pages/Checklists.test.tsx',
        routeMarker: 'path="checklists"',
        guardMarker: '<RequireNavigation navigationId="checklists">',
        states: [
            { name: 'loading-and-empty', markers: ['isLoading', 'templates.length === 0'] },
            { name: 'dialog-and-field-labels', markers: ['aria-labelledby=', 'aria-label='] },
            { name: 'mutation-disabled', markers: ['disabled='] },
            { name: 'heading', markers: ['<h1'] },
        ],
    },
    {
        route: '/material-requests',
        source: 'frontend/src/pages/MaterialRequests.tsx',
        sourceTest: 'frontend/src/pages/MaterialRequests.test.tsx',
        routeMarker: 'path="material-requests"',
        guardMarker: '<RequireNavigation navigationId="material-requests">',
        states: [
            { name: 'loading-error-empty', markers: ['requestsQuery.isLoading', 'requestsQuery.isError', 'requests.length === 0'] },
            { name: 'offline-status-and-disabled-mutation', markers: ['role="status"', 'onlineRequired', 'disabled='] },
            { name: 'semantic-tabs-and-controls', markers: ['role="tablist"', 'aria-selected=', 'aria-label='] },
            { name: 'heading', markers: ['<h1'] },
        ],
    },
];

async function dismissAccessibilityOnboardingOverlay(
    page: import('@playwright/test').Page,
): Promise<void> {
    // Joyride mounts after the authenticated shell and intentionally dims the
    // page behind it. Axe must scan the durable product shell, not that
    // transient onboarding layer. Scope every fallback to Joyride's portal so
    // a normal page action can never be clicked by mistake.
    const portal = page.locator('#react-joyride-portal');
    const tour = portal.locator('[role="dialog"], [role="alertdialog"]').first();
    await expect(tour).toBeVisible({ timeout: 4_000 });

    const dismiss = portal.locator('button[data-action="skip"]');
    await expect(dismiss).toBeVisible();

    const onboardingResult = await new AxeBuilder({ page })
        .include('#react-joyride-portal')
        .analyze();
    const onboardingContrastLayers = onboardingResult.incomplete.length === 0
        ? null
        : await page.locator('#neryth-onboarding-content').evaluate((element) => {
            const textNode = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE);
            if (!textNode) return { error: 'text node missing' };
            const range = document.createRange();
            range.selectNodeContents(textNode);
            return Array.from(range.getClientRects()).map((rect) => ({
                rect: {
                    bottom: rect.bottom,
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                },
                stack: document.elementsFromPoint(
                    rect.left + Math.min(2, rect.width / 2),
                    rect.top + rect.height / 2,
                ).slice(0, 8).map((node) => {
                    const style = window.getComputedStyle(node);
                    return {
                        background: style.backgroundColor,
                        className: node.className,
                        id: node.id,
                        nodeName: node.nodeName,
                        position: style.position,
                        zIndex: style.zIndex,
                    };
                }),
            }));
        });
    expect(
        onboardingResult.incomplete,
        `onboarding axe incomplete layers=${JSON.stringify(onboardingContrastLayers)}`,
    ).toEqual([]);
    expect(onboardingResult.violations, 'onboarding axe violations').toEqual([]);

    await dismiss.click();
    await expect(tour).toBeHidden({ timeout: 3_000 });
    await page.reload();
    await expect(page.getByRole('main')).toBeVisible();
    // The auto-run timer is 500 ms. A fresh document after that window proves
    // completion survived principal-scoped storage readback.
    await page.waitForTimeout(800);
    await expect(tour).not.toBeVisible();
}

function requireLoopbackBrowser(requiresCredentials = true): void {
    if (process.env.E2E_ENABLE_ACCESSIBILITY_CORE !== '1') {
        throw new Error('Accessibility browser evidence requires the guarded release runner.');
    }

    const rawBaseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
    let url: URL | null = null;
    try {
        url = new URL(rawBaseUrl);
    } catch {
        url = null;
    }
    const safeBaseUrl = Boolean(
        url
        && ['http:', 'https:'].includes(url.protocol)
        && !url.username
        && !url.password
        && ['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase()),
    );
    if (!safeBaseUrl) {
        throw new Error('Accessibility browser evidence refuses a non-loopback E2E_BASE_URL.');
    }
    if (requiresCredentials && (!TEST_USERS.admin.email || !TEST_USERS.admin.password)) {
        throw new Error('Accessibility browser evidence requires explicit disposable admin credentials.');
    }
}

test.describe('Accessibility core state contract', () => {
    test('critical routes retain guarded state and semantic source contracts', () => {
        const appSource = source('frontend/src/App.tsx');

        for (const contract of ACCESSIBILITY_CORE_ROUTES) {
            const pageSource = source(contract.source);
            expect(fs.existsSync(path.join(repoRoot, contract.sourceTest)), `${contract.route} page test is missing`).toBe(true);
            expect(appSource, `${contract.route} route is not registered`).toContain(contract.routeMarker);
            if (contract.guardMarker) {
                expect(appSource, `${contract.route} guard is missing`).toContain(contract.guardMarker);
            }
            for (const state of contract.states) {
                for (const marker of state.markers) {
                    expect(pageSource, `${contract.route} missing ${state.name} marker: ${marker}`).toContain(marker);
                }
            }
        }
    });

    test('guarded browser axe scan covers the core route matrix when explicitly enabled', async ({ page }) => {
        requireLoopbackBrowser();
        await page.emulateMedia({ reducedMotion: 'reduce' });
        let authenticated = false;

        // A hidden module's route answers 404, so only its static contract above applies.
        const reachable = ACCESSIBILITY_CORE_ROUTES.filter((contract) => {
            const item = getNavigationItemForPath(contract.route);
            return !item || !isModuleHidden(item.id);
        });
        for (const contract of reachable) {
            if (contract.route !== '/login' && !authenticated) {
                await login(page, TEST_USERS.admin);
                await dismissAccessibilityOnboardingOverlay(page);
                const greeting = page.locator('[role="dialog"][aria-labelledby="personal-assistant-title"]');
                // login() deliberately marks the session-scoped greeting as
                // shown. After onboarding completes, prove it stays suppressed
                // rather than allowing a late modal to hide the application.
                await expect(greeting).toBeHidden();
                await expect(page.locator('#root')).not.toHaveAttribute('aria-hidden', 'true');
                await expect(page.locator('#root')).not.toHaveAttribute('inert', '');
                authenticated = true;
            }
            await page.goto(contract.route);
            await expect(page).toHaveURL(new RegExp(`${contract.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`));
            await expect(page.locator('body')).toBeVisible();
            if (contract.route !== '/login') {
                const facilitySelector = page.locator('button[aria-haspopup="listbox"]').first();
                await expect(facilitySelector).toBeEnabled();
                await expect(facilitySelector).not.toHaveAttribute('aria-busy', 'true');
            }
            // `body` exists before React finishes the guarded route transition.
            // Bind axe to the rendered page state, not the transient empty shell.
            await expect(page.getByRole('main')).toBeVisible();
            // A screen-reader-only h1 can be a legitimate loading label, but
            // scanning while that shell is being replaced makes axe observe a
            // moving heading tree. Wait for the route's durable page heading.
            await expect(page.locator('h1:not(.sr-only)').first()).toBeVisible();
            await expect(page.locator('#root')).not.toHaveAttribute('aria-hidden', 'true');
            await expect(page.locator('#root')).not.toHaveAttribute('inert', '');
            await expect(page.locator('#react-joyride-portal [role="dialog"], #personal-assistant-portal-root [role="dialog"]')).toHaveCount(0);
            if (contract.route === '/access-management') {
                const actionButtons = page.locator('table tbody td:last-child button:visible');
                await expect(actionButtons.first()).toBeVisible();
                const actionButtonCount = await actionButtons.count();
                expect(actionButtonCount, 'access management must expose at least one row action').toBeGreaterThan(0);
                for (let index = 0; index < actionButtonCount; index += 1) {
                    await actionButtons.nth(index).scrollIntoViewIfNeeded();
                    const geometry = await actionButtons.nth(index).evaluate((button) => {
                        const rect = button.getBoundingClientRect();
                        // Rounded controls do not own the extreme corners of
                        // their rectangular box. Probe each interior edge and
                        // the center so clipping/overlays are detected without
                        // treating the border-radius cutout as an obstruction.
                        const edgeInset = Math.min(8, rect.width / 4, rect.height / 4);
                        const points = [
                            [rect.left + edgeInset, rect.top + rect.height / 2],
                            [rect.right - edgeInset, rect.top + rect.height / 2],
                            [rect.left + rect.width / 2, rect.top + edgeInset],
                            [rect.left + rect.width / 2, rect.bottom - edgeInset],
                            [rect.left + rect.width / 2, rect.top + rect.height / 2],
                        ] as const;
                        const ownsPoint = ([x, y]: readonly [number, number]) => {
                            const hit = document.elementFromPoint(x, y);
                            return Boolean(hit && (hit === button || button.contains(hit)));
                        };
                        const card = button.closest('.card');
                        const cardStyle = card ? window.getComputedStyle(card) : null;
                        return {
                            cardOverflowX: cardStyle?.overflowX ?? null,
                            height: rect.height,
                            ownsAllPoints: points.every(ownsPoint),
                            viewportContained: rect.left >= 0
                                && rect.top >= 0
                                && rect.right <= window.innerWidth
                                && rect.bottom <= window.innerHeight,
                            width: rect.width,
                        };
                    });
                    expect(geometry.cardOverflowX, `row action ${index} has a clipping ancestor`).toBe('visible');
                    expect(geometry.width, `row action ${index} has no rendered width`).toBeGreaterThan(0);
                    expect(geometry.height, `row action ${index} has no rendered height`).toBeGreaterThan(0);
                    expect(geometry.viewportContained, `row action ${index} leaves the viewport`).toBe(true);
                    expect(geometry.ownsAllPoints, `row action ${index} is partially obscured`).toBe(true);
                }
            }
            const result = await new AxeBuilder({ page }).analyze();
            await expect(page).toHaveURL(new RegExp(`${contract.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`));
            await expect(page.getByRole('main')).toBeVisible();
            await expect(page.locator('h1:not(.sr-only)').first()).toBeVisible();
            expect(result.incomplete, `${contract.route} axe incomplete`).toEqual([]);
            expect(result.violations, `${contract.route} axe violations`).toEqual([]);

            // A 640 CSS-pixel viewport is the 200% reflow equivalent of the
            // 1280-pixel desktop acceptance width. Scrollable data regions may
            // overflow internally, but the document itself must not.
            await page.setViewportSize({ width: 640, height: 720 });
            const documentOverflow = await page.evaluate(() => (
                document.documentElement.scrollWidth - document.documentElement.clientWidth
            ));
            expect(documentOverflow, `${contract.route} creates page-level overflow at 200% reflow`).toBeLessThanOrEqual(1);

            await page.keyboard.press('Tab');
            const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
            expect(activeTag, `${contract.route} keyboard focus remained on the document body`).not.toBe('BODY');
            await page.setViewportSize({ width: 1280, height: 720 });
        }
    });

    test('Arabic selection drives a keyboard-safe RTL login layout in a real browser', async ({ page }) => {
        requireLoopbackBrowser(false);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.setViewportSize({ width: 640, height: 720 });
        await page.goto('/login');

        const languageTrigger = page.locator('button[aria-haspopup="menu"]').first();
        await languageTrigger.focus();
        await expect(languageTrigger).toBeFocused();
        await languageTrigger.click();
        await page.getByRole('menuitemradio', { name: /العربية/ }).click();

        await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        await expect(languageTrigger).toBeFocused();

        const documentOverflow = await page.evaluate(() => (
            document.documentElement.scrollWidth - document.documentElement.clientWidth
        ));
        expect(documentOverflow, 'Arabic login creates page-level overflow at 200% reflow').toBeLessThanOrEqual(1);

        const result = await new AxeBuilder({ page }).analyze();
        expect(result.incomplete, 'Arabic login axe incomplete').toEqual([]);
        expect(result.violations, 'Arabic login axe violations').toEqual([]);
    });
});
