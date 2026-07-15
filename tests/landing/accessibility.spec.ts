import { expect, test } from '@playwright/test';

const PUBLIC_ROUTES = [
  '/tr/', '/tr/urun/', '/tr/cozumler/', '/tr/fiyatlandirma/', '/tr/kaynaklar/', '/tr/hakkimizda/', '/tr/iletisim/',
  '/en/', '/en/product/', '/en/solutions/', '/en/pricing/', '/en/resources/', '/en/about/', '/en/contact/',
] as const;

test('gateways retain named 44px locale controls and visible keyboard focus', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  for (const route of ['/', '/landing.html']) {
    await page.goto(route);
    const links = page.locator('nav a[href]');
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) {
      const box = await link.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    await page.keyboard.press('Tab');
    await expect(links.first()).toBeFocused();
    await expect(links.first()).toHaveCSS('outline-style', 'solid');
  }
  await context.close();
});

test('visible buttons and tabs have names and valid aria-controls relationships', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    const audit = await page.evaluate(() => {
      const visible = (node: Element) => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const controls = [...document.querySelectorAll('button, [role="tab"]')].filter(visible);
      return {
        unnamed: controls.filter((node) => !(node.getAttribute('aria-label') || node.textContent?.trim())).map((node) => node.outerHTML.slice(0, 140)),
        broken: [...document.querySelectorAll('[aria-controls]')].filter((node) => !document.getElementById(node.getAttribute('aria-controls') ?? '')).map((node) => node.outerHTML.slice(0, 140)),
      };
    });
    expect(audit.unnamed, route).toEqual([]);
    expect(audit.broken, route).toEqual([]);
  }
});

test('documents expose one H1, a focusable main target, and no data-entry forms', async ({ page }) => {
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('main#main-content')).toHaveAttribute('tabindex', '-1');
    await expect(page.locator('form, input, select, textarea, iframe')).toHaveCount(0);
    await expect(page.locator('.skip-link')).toHaveAttribute('href', '#main-content');
  }
});

test('inactive authored panels are hidden from focus after enhancement', async ({ page }) => {
  for (const route of ['/tr/', '/tr/urun/']) {
    await page.goto(route);
    const result = await page.evaluate(() => [...document.querySelectorAll('[hidden]')].map((panel) => ({
      hidden: (panel as HTMLElement).hidden,
      focusable: panel.querySelectorAll('a[href], button:not([disabled]), [tabindex="0"]').length,
    })));
    expect(result.every(({ hidden }) => hidden)).toBe(true);
    expect(result.every(({ focusable }) => focusable === 0)).toBe(true);
  }
});

test('locale controls point directly to the canonical counterpart without storage state', async ({ page }) => {
  await page.goto('/tr/urun/');
  await expect(page.locator('footer .lang-switch a[href="/en/product/"]')).toBeVisible();
  const storage = await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length }));
  expect(storage).toEqual({ local: 0, session: 0 });
});
