import type { Page, Request, Route } from '@playwright/test';
import { expect, markFacilityFlow, test } from './fixtures';

const DEFAULT_FACILITY = 'Audit DEFAULT';
const MARITIME_FACILITY = 'Audit MARITIME';
const MANUFACTURING_FACILITY = 'Audit MANUFACTURING';
const DEFERRED_DEADLINE_MS = 5_000;

const ASSET_TERMINOLOGY = [
    {
        facilityName: MARITIME_FACILITY,
        facility: 'Vessel',
        systems: 'Systems',
        parts: 'Equipment',
    },
    {
        facilityName: MANUFACTURING_FACILITY,
        facility: 'Plant',
        systems: 'Production Lines',
        parts: 'Machines',
    },
    {
        facilityName: DEFAULT_FACILITY,
        facility: 'Facility',
        systems: 'Systems',
        parts: 'Parts',
    },
] as const;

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

async function withFacilityFlowStep<T>(
    page: Page,
    helper: string,
    requestedFacility: string | null,
    operation: () => Promise<T>,
): Promise<T> {
    return test.step(helper, async () => {
        markFacilityFlow(`${helper}-start`, page, requestedFacility);
        try {
            const result = await operation();
            markFacilityFlow(`${helper}-success`, page, requestedFacility);
            return result;
        } catch (error) {
            markFacilityFlow(`${helper}-failure`, page, requestedFacility);
            throw error;
        }
    });
}

async function openTopFacilitySelector(page: Page, requestedFacility: string | null = null) {
    return withFacilityFlowStep(page, 'open-selector', requestedFacility, async () => {
        const selector = page.locator('button[aria-haspopup="listbox"]');
        await expect(selector).toHaveCount(1);
        await expect(selector).toBeVisible();
        for (let attempt = 0; attempt < 3; attempt += 1) {
            if (await selector.getAttribute('aria-expanded') === 'true') break;
            await selector.click();
            try {
                await expect(selector).toHaveAttribute('aria-expanded', 'true', { timeout: 1_000 });
            } catch {
                // Facility hydration can replace the trigger once. Retry only the
                // semantic open action; never bypass the real selector behavior.
            }
        }
        await expect(selector).toHaveAttribute('aria-expanded', 'true');
        const listbox = page.getByRole('listbox');
        try {
            await expect(listbox).toBeVisible();
        } catch (error) {
            const selectorText = ((await selector.first().textContent().catch(() => null)) ?? '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 120);
            const diagnostic = {
                pathname: new URL(page.url()).pathname,
                selectorCount: await selector.count(),
                ariaExpanded: await selector.first().getAttribute('aria-expanded').catch(() => null),
                listboxCount: await listbox.count(),
                optionCount: await page.getByRole('option').count(),
                selectorText,
            };
            console.error('FACILITY_SELECTOR_DIAGNOSTIC', JSON.stringify(diagnostic));
            throw error;
        }
        return { selector, listbox };
    });
}

async function selectFacilityFromTopSelector(page: Page, name: string): Promise<string> {
    return withFacilityFlowStep(page, 'select-facility', name, async () => {
        const { selector, listbox } = await openTopFacilitySelector(page, name);
        const option = listbox.locator('[data-facility-id]').filter({ hasText: name });
        await expect(option).toHaveCount(1);
        const facilityId = await option.getAttribute('data-facility-id');
        expect(facilityId).toBeTruthy();
        await option.click();
        await expect(selector).toContainText(name);
        await expect(listbox).toBeHidden();
        return facilityId!;
    });
}

async function expectOnlyFacilityAssets(page: Page, selectedFacility: string, otherFacility: string): Promise<void> {
    await withFacilityFlowStep(page, 'expect-assets', selectedFacility, async () => {
        await expect(page.getByText(`${selectedFacility} Core System`, { exact: true })).toBeVisible();
        await expect(page.getByText(`${selectedFacility} Audit Asset`, { exact: true })).toBeVisible();
        await expect(page.getByText(`${otherFacility} Core System`, { exact: true })).toHaveCount(0);
        await expect(page.getByText(`${otherFacility} Audit Asset`, { exact: true })).toHaveCount(0);
        // The application shell owns the sole portfolio switcher. The Assets body
        // must not add another selector or leave the shell's option list open.
        await expect(page.locator('button[aria-haspopup="listbox"]')).toHaveCount(1);
        await expect(page.getByRole('listbox')).toHaveCount(0);
    });
}

async function expectAssetTerminology(
    page: Page,
    terminology: (typeof ASSET_TERMINOLOGY)[number],
): Promise<void> {
    await withFacilityFlowStep(page, 'expect-terminology', terminology.facilityName, async () => {
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { level: 1, name: terminology.systems, exact: true })).toBeVisible();
        await expect(main.getByText(
            `${terminology.systems} and their ${terminology.parts} in the selected ${terminology.facility}.`,
            { exact: true },
        )).toBeVisible();
        await expect(main.getByRole('region', { name: terminology.systems, exact: true })).toBeVisible();
        await expect(main.getByRole('list', { name: terminology.parts, exact: true })).toBeVisible();
        await expect(main.getByText(`1 ${terminology.parts}`, { exact: true })).toBeVisible();

        // The shell header remains the sole portfolio-wide selector. The Assets
        // body renders only the selected facility's system card, never a second
        // selector or sibling top-level facility card.
        await expect(page.locator('button[aria-haspopup="listbox"]')).toHaveCount(1);
        await expect(main.locator('button[aria-haspopup="listbox"]')).toHaveCount(0);
        await expect(main.locator('[data-facility-id]')).toHaveCount(0);
        await expect(main.locator('article')).toHaveCount(1);
        for (const candidate of ASSET_TERMINOLOGY) {
            if (candidate.facilityName === terminology.facilityName) continue;
            await expect(main.getByText(`${candidate.facilityName} Core System`, { exact: true })).toHaveCount(0);
            await expect(main.getByText(`${candidate.facilityName} Audit Asset`, { exact: true })).toHaveCount(0);
        }
    });
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

async function awaitBounded<T>(page: Page, promise: Promise<T>, phase: string): Promise<T> {
    return test.step(`bounded wait: ${phase}`, async () => {
        markFacilityFlow(`wait-${phase}-start`, page);
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = await Promise.race([
                promise,
                new Promise<never>((_, reject) => {
                    timeout = setTimeout(
                        () => reject(new Error(`Focused facility flow did not reach ${phase} within its bounded deadline.`)),
                        DEFERRED_DEADLINE_MS,
                    );
                }),
            ]);
            markFacilityFlow(`wait-${phase}-success`, page);
            return result;
        } catch (error) {
            markFacilityFlow(`wait-${phase}-failure`, page);
            throw error;
        } finally {
            if (timeout) clearTimeout(timeout);
        }
    });
}

test.describe('Selected-facility Assets acceptance (A -> B)', () => {
    test.use({ serviceWorkers: 'block' });

    test('uses selected-facility terminology without duplicating the portfolio selector or facility cards', async ({ guardedLoggedInAdmin: loggedInAdmin }) => {
        await loggedInAdmin.goto('/assets');

        for (const terminology of ASSET_TERMINOLOGY) {
            await selectFacilityFromTopSelector(loggedInAdmin, terminology.facilityName);
            await expect(loggedInAdmin.getByText(`${terminology.facilityName} Core System`, { exact: true })).toBeVisible();
            await expect(loggedInAdmin.getByText(`${terminology.facilityName} Audit Asset`, { exact: true })).toBeVisible();
            await expectAssetTerminology(loggedInAdmin, terminology);
        }
    });

    test('uses the top selector and only the selected facility detail across normal and cache-bypass reloads', async ({ guardedLoggedInAdmin: loggedInAdmin }) => {
        // Hydration intentionally selects the first assigned facility when no
        // persisted selection exists. Select Default in the shell first so
        // the request observation below starts with a known facility context.
        await loggedInAdmin.goto('/dashboard');
        const { listbox } = await openTopFacilitySelector(loggedInAdmin, DEFAULT_FACILITY);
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

        const { selector: assetsSelector, listbox: assetsListbox } = await openTopFacilitySelector(loggedInAdmin, DEFAULT_FACILITY);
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

    test('keeps A cleared while B fails once, retries, and recovers before late A resolves', async ({ guardedLoggedInAdmin: loggedInAdmin }) => {
        await loggedInAdmin.goto('/assets');
        const defaultFacilityId = await selectFacilityFromTopSelector(loggedInAdmin, DEFAULT_FACILITY);
        await expectOnlyFacilityAssets(loggedInAdmin, DEFAULT_FACILITY, MARITIME_FACILITY);

        const { selector, listbox } = await openTopFacilitySelector(loggedInAdmin, MARITIME_FACILITY);
        const maritimeOption = listbox.locator('[data-facility-id]').filter({ hasText: MARITIME_FACILITY });
        const maritimeFacilityId = await maritimeOption.getAttribute('data-facility-id');
        expect(maritimeFacilityId).toBeTruthy();
        await selector.click();
        await expect(listbox).toBeHidden();

        const lateAStarted = deferred();
        const releaseLateA = deferred();
        const firstBFailed = deferred();
        const bRetryStarted = deferred();
        const aDetailPattern = facilityDetailUrlPattern(defaultFacilityId);
        const bDetailPattern = facilityDetailUrlPattern(maritimeFacilityId!);
        let bAttemptCount = 0;
        const holdLateA = async (route: Route): Promise<void> => {
            lateAStarted.resolve();
            await awaitBounded(loggedInAdmin, releaseLateA.promise, 'release-late-a');
            await route.continue();
        };
        const failFirstB = async (route: Route): Promise<void> => {
            bAttemptCount += 1;
            if (bAttemptCount === 1) {
                await route.fulfill({
                    status: 503,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        error: {
                            code: 'E2E_TRANSIENT_FACILITY_FAILURE',
                            message: 'Transient selected-facility failure',
                        },
                    }),
                });
                firstBFailed.resolve();
                return;
            }
            bRetryStarted.resolve();
            await route.continue();
        };
        expect(await loggedInAdmin.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
        await loggedInAdmin.route(aDetailPattern, holdLateA);
        await loggedInAdmin.route(bDetailPattern, failFirstB);

        try {
            // A reload deterministically starts a new A detail request without
            // inventing API data or relying on React Query's stale-time. Hold
            // that real response while switching the portfolio selector to B.
            const reloadPromise = loggedInAdmin.reload();
            void reloadPromise.catch(() => undefined);
            await awaitBounded(loggedInAdmin, lateAStarted.promise, 'late-a-started');
            await expect(loggedInAdmin.locator('button[aria-haspopup="listbox"]')).toBeVisible();
            expect(await loggedInAdmin.getByText(`${DEFAULT_FACILITY} Core System`, { exact: true }).count()).toBe(0);
            expect(await loggedInAdmin.getByText(`${DEFAULT_FACILITY} Audit Asset`, { exact: true }).count()).toBe(0);

            const recoveredBResponse = loggedInAdmin.waitForResponse((response) => (
                response.ok() && isFacilityDetailRequest(response.request(), maritimeFacilityId!)
            ));
            await selectFacilityFromTopSelector(loggedInAdmin, MARITIME_FACILITY);
            await awaitBounded(loggedInAdmin, firstBFailed.promise, 'first-b-failed');
            await expect(loggedInAdmin.getByText(`${DEFAULT_FACILITY} Core System`, { exact: true })).toHaveCount(0);
            await expect(loggedInAdmin.getByText(`${DEFAULT_FACILITY} Audit Asset`, { exact: true })).toHaveCount(0);
            await expect(loggedInAdmin.getByText(`${MARITIME_FACILITY} Core System`, { exact: true })).toHaveCount(0);

            await awaitBounded(loggedInAdmin, bRetryStarted.promise, 'b-retry-started');
            await expect(loggedInAdmin.getByText(`${DEFAULT_FACILITY} Core System`, { exact: true })).toHaveCount(0);
            await expect(loggedInAdmin.getByText(`${DEFAULT_FACILITY} Audit Asset`, { exact: true })).toHaveCount(0);
            expect((await recoveredBResponse).ok()).toBe(true);
            await expectOnlyFacilityAssets(loggedInAdmin, MARITIME_FACILITY, DEFAULT_FACILITY);

            const lateAResponse = loggedInAdmin.waitForResponse((response) => (
                isFacilityDetailRequest(response.request(), defaultFacilityId)
            ));
            releaseLateA.resolve();
            expect((await awaitBounded(loggedInAdmin, lateAResponse, 'late-a-response')).ok()).toBe(true);
            await awaitBounded(loggedInAdmin, reloadPromise, 'reload-complete');
            await expectOnlyFacilityAssets(loggedInAdmin, MARITIME_FACILITY, DEFAULT_FACILITY);
            expect(bAttemptCount).toBe(2);
        } finally {
            releaseLateA.resolve();
            await loggedInAdmin.unroute(aDetailPattern, holdLateA);
            await loggedInAdmin.unroute(bDetailPattern, failFirstB);
        }
    });
});
