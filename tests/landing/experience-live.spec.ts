import { expect, test } from '@playwright/test';

// The 3D opening pages with live WebGL. A CI runner draws the world with software GL: about half a minute a page at phone size and
// minutes at desktop size. So this file has its own phone-size project in playwright.config.ts and runs once, not once per width.
// What it adds over experience-poster.spec.ts (every width, WebGL off) is what the browser reports while the world runs.
const PAGES = [
  ['/tr/', 'tr'], ['/en/', 'en'],
  ['/tr/sektorler/uretim/', 'tr'], ['/tr/sektorler/su/', 'tr'], ['/tr/sektorler/enerji/', 'tr'],
  ['/en/sectors/manufacturing/', 'en'], ['/en/sectors/water/', 'en'], ['/en/sectors/energy/', 'en'],
] as const;

for (const [route, locale] of PAGES) {
  test(`${route} loads without CSP violations, console errors, external requests or horizontal overflow, and its footer links are reachable`, async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    const failures: string[] = [];
    const external: string[] = [];
    page.on('console', (message) => { if (message.type() === 'error' || /blocked|refused|CSP|Framing/i.test(message.text())) failures.push(message.text()); });
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('request', (request) => { if (new URL(request.url()).origin !== new URL(baseURL!).origin) external.push(request.url()); if (/\/assets\/hero\./.test(request.url())) external.push(`old photograph: ${request.url()}`); });
    const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
    const served = /<title>([^<]*)<\/title>/.exec(await response!.text())![1];
    await page.waitForTimeout(6_000);
    // the running page keeps the served title: a script that rewrites it would make the search title useless (Google renders the page)
    expect(await page.title(), `${route} title after the page settled`).toBe(served);
    const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(widths.scroll, `${route} has horizontal overflow`).toBeLessThanOrEqual(widths.client + 1);
    await expect(page.locator(`a[href="${locale === 'tr' ? '/tr/fiyatlandirma/' : '/en/pricing/'}"]`).first(), route).toBeAttached();
    await expect(page.locator(`a[href="${locale === 'tr' ? '/tr/iletisim/' : '/en/contact/'}"]`).first(), route).toBeAttached();
    await expect(page.locator(`a[href="${locale === 'tr' ? '/tr/gizlilik/' : '/en/privacy/'}"]`).first(), route).toBeAttached();
    expect(await page.locator('h1').count(), `${route} has one h1 once mounted`).toBe(1);
    expect(failures).toEqual([]);
    expect(external).toEqual([]);
  });
}
