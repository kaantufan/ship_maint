import type { Page, Request, Route } from '@playwright/test';
import { expect, test } from './fixtures';

const DEFAULT_FACILITY = 'Audit DEFAULT';
const MARITIME_FACILITY = 'Audit MARITIME';

function facilityDetailPath(facilityId: string): string {
    return `/api/facilities/${facilityId}`;
}

function isFacilityDetailPath(pathname: string, facilityId: string): boolean {
    return pathname === facilityDetailPath(facilityId)
        || pathname === `/api/v1/facilities/${facilityId}`;
}

function isFacilityDetailRequest(request: Request, facilityId: string): boolean {
    const pathname = new URL(request.url()).pathname;
    return request.method() === 'GET' && isFacilityDetailPath(pathname, facilityId);
}

function isFleetPortfolioRequest(request: Request): boolean {
    const pathname = new URL(request.url()).pathname;
    return request.method() === 'GET' && /^\/api(?:\/v1)?\/fleet(?:\/|$)/.test(pathname);
}

function facilityDetailUrlPattern(facilityId: string): RegExp {
    const escapedId = facilityId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`/api(?:/v1)?/facilities/${escapedId}(?:\\?.*)?$`);
}

async function openTopFacilitySelector(page: Page) {
    const selector = page.locator('button[aria-haspopup="listbox"]');
    await expect(selector).toHaveCount(1);
    await expect(selector).toBeVisible();
    if (await selector.getAttribute('aria-expanded') !== 'true') {
        await selector.click();
    }
    await expect(selector).toHaveAttribute('aria-expanded', 'true');
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    return { selector, listbox };
}

async function selectFacilityFromTopSelector(page: Page, name: string): Promise<string> {
    const { selector, listbox } = await openTopFacilitySelector(page);
    const option = listbox.locator('[data-facility-id]').filter({ hasText: name });
    await expect(option).toHaveCount(1);
    const facilityId = await option.getAttribute('data-facility-id');
    expect(facilityId).toBeTruthy();
    await option.click();
    await expect(selector).toContainText(name);
    await expect(listbox).toBeHidden();
    return facilityId!;
}

async function expectOnlyFacilityAssets(page: Page, selectedFacility: string, otherFacility: string): Promise<void> {
    await expect(page.getByText(`${selectedFacility} Core System`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${selectedFacility} Audit Asset`, { exact: true })).toBeVisible();
    await expect(page.getByText(`${otherFacility} Core System`, { exact: true })).toHaveCount(0);
    await expect(page.getByText(`${otherFacility} Audit Asset`, { exact: true })).toHaveCount(0);
    // The application shell owns the sole portfolio switcher. The Assets body
    // must not add another selector or leave the shell's option list open.
    await expect(page.locator('button[aria-haspopup="listbox"]')).toHaveCount(1);
    await expect(page.getByRole('listbox')).toHaveCount(0);
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

test.describe('Selected-facility Assets acceptance (A -> B)', () => {
    test('uses the top selector and only the selected facility detail across normal and cache-bypass reloads', async ({ loggedInAdmin }) => {
        // Hydration intentionally selects the first assigned facility when no
        // persisted selection exists. Select Default in the shell first so
        // the request observation below starts with a known facility context.
        await loggedInAdmin.goto('/dashboard');
        const { listbox } = await openTopFacilitySelector(loggedInAdmin);
        await expect(listbox.locator('[data-facility-id]').filter({ hasText: DEFAULT_FACILITY })).toHaveCount(1);
        await expect(listbox.locator('[data-facility-id]').filter({ hasText: MARITIME_FACILITY })).toHaveCount(1);

        const defaultOption = listbox.locator('[data-facility-id]').filter({ hasText: DEFAULT_FACILITY });
        const defaultFacilityId = await defaultOption.getAttribute('data-facility-id');
        expect(defaultFacilityId).toBeTruthy();
        await defaultOption.click();

        const detailRequests: string[] = [];
        const fleetRequests: string[] = [];
        loggedInAdmin.on('request', (request) => {
            if (isFleetPortfolioRequest(request)) fleetRequests.push(request.url());
            if (request.method() === 'GET' && /\/api(?:\/v1)?\/facilities\/[^/]+$/.test(new URL(request.url()).pathname)) {
                detailRequests.push(new URL(request.url()).pathname);
            }
        });

        const defaultDetailResponse = loggedInAdmin.waitForResponse((response) => isFacilityDetailRequest(response.request(), defaultFacilityId!));
        await loggedInAdmin.goto('/assets');
        expect((await defaultDetailResponse).ok()).toBe(true);

        const { selector: assetsSelector, listbox: assetsListbox } = await openTopFacilitySelector(loggedInAdmin);
        await expect(assetsListbox.locator('[data-facility-id]').filter({ hasText: DEFAULT_FACILITY })).toHaveCount(1);
        await expect(assetsListbox.locator('[data-facility-id]').filter({ hasText: MARITIME_FACILITY })).toHaveCount(1);
        await assetsSelector.click();
        await expect(assetsListbox).toBeHidden();

        await expectOnlyFacilityAssets(loggedInAdmin, DEFAULT_FACILITY, MARITIME_FACILITY);
        expect(fleetRequests).toEqual([]);
        expect(detailRequests.length).toBeGreaterThan(0);
        expect(detailRequests.every((pathname) => isFacilityDetailPath(pathname, defaultFacilityId!))).toBe(true);

        const normalReloadDetail = loggedInAdmin.waitForResponse((response) => isFacilityDetailRequest(response.request(), defaultFacilityId!));
        await loggedInAdmin.reload();
        expect((await normalReloadDetail).ok()).toBe(true);
        await expectOnlyFacilityAssets(loggedInAdmin, DEFAULT_FACILITY, MARITIME_FACILITY);

        const cdp = await loggedInAdmin.context().newCDPSession(loggedInAdmin);
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        try {
            const cacheBypassReloadDetail = loggedInAdmin.waitForResponse((response) => isFacilityDetailRequest(response.request(), defaultFacilityId!));
            await loggedInAdmin.reload();
            expect((await cacheBypassReloadDetail).ok()).toBe(true);
            await expectOnlyFacilityAssets(loggedInAdmin, DEFAULT_FACILITY, MARITIME_FACILITY);
        } finally {
            await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
            await cdp.detach();
        }

        expect(fleetRequests).toEqual([]);
        expect(detailRequests.every((pathname) => isFacilityDetailPath(pathname, defaultFacilityId!))).toBe(true);
    });

    test('clears A immediately on an A -> B switch and ignores a late A detail response', async ({ loggedInAdmin }) => {
        await loggedInAdmin.goto('/assets');
        const defaultFacilityId = await selectFacilityFromTopSelector(loggedInAdmin, DEFAULT_FACILITY);
        await expectOnlyFacilityAssets(loggedInAdmin, DEFAULT_FACILITY, MARITIME_FACILITY);

        const lateAStarted = deferred();
        const releaseLateA = deferred();
        const aDetailPattern = facilityDetailUrlPattern(defaultFacilityId);
        const holdLateA = async (route: Route): Promise<void> => {
            lateAStarted.resolve();
            await releaseLateA.promise;
            await route.continue();
        };
        await loggedInAdmin.route(aDetailPattern, holdLateA);

        try {
            // A reload deterministically starts a new A detail request without
            // inventing API data or relying on React Query's stale-time. Hold
            // that real response while switching the portfolio selector to B.
            await loggedInAdmin.reload();
            await lateAStarted.promise;
            expect(await loggedInAdmin.getByText(`${DEFAULT_FACILITY} Core System`, { exact: true }).count()).toBe(0);
            expect(await loggedInAdmin.getByText(`${DEFAULT_FACILITY} Audit Asset`, { exact: true }).count()).toBe(0);

            await selectFacilityFromTopSelector(loggedInAdmin, MARITIME_FACILITY);
            expect(await loggedInAdmin.getByText(`${DEFAULT_FACILITY} Core System`, { exact: true }).count()).toBe(0);
            expect(await loggedInAdmin.getByText(`${DEFAULT_FACILITY} Audit Asset`, { exact: true }).count()).toBe(0);

            const lateAResponse = loggedInAdmin.waitForResponse((response) => (
                isFacilityDetailRequest(response.request(), defaultFacilityId)
            ));
            releaseLateA.resolve();
            expect((await lateAResponse).ok()).toBe(true);
            await expectOnlyFacilityAssets(loggedInAdmin, MARITIME_FACILITY, DEFAULT_FACILITY);
        } finally {
            releaseLateA.resolve();
            await loggedInAdmin.unroute(aDetailPattern, holdLateA);
        }
    });
});
