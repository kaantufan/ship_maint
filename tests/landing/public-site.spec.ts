import { expect, test } from '@playwright/test';

test('sector atlas exposes all sectors and supports APG arrow navigation', async ({ page }) => {
  await page.goto('/cozumler.html');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(11);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await tabs.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'false');
  const controlled = await tabs.nth(1).getAttribute('aria-controls');
  await expect(controlled).toBeTruthy();
  await expect(page.locator(`#${controlled}`)).toBeVisible();
  await page.keyboard.press('End');
  await expect(tabs.last()).toBeFocused();
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
});

test('all sector panels remain crawlable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/cozumler.html');
  const panels = page.locator('[data-sector-panel]');
  await expect(panels).toHaveCount(11);
  for (let index = 0; index < 11; index += 1) await expect(panels.nth(index)).toBeVisible();
  await context.close();
});

test('product proof keeps the two role journeys synthetic and on the app origin', async ({ page }) => {
  await page.goto('/urun.html');
  await expect(page.locator('[data-product-journey="technician"] [data-product-step]')).toHaveCount(4);
  await expect(page.locator('[data-product-journey="manager"] [data-product-step]')).toHaveCount(4);
  await expect(page.locator('[data-capture-domain="app.neryth.com"]')).toHaveCount(8);
  await expect(page.locator('body')).not.toContainText(/\blive\b/i);
  await expect(page.locator('body')).not.toContainText(/neryth\.app|app\.neryth\.io/i);
});

test('home sector teaser links to the full atlas', async ({ page }) => {
  await page.goto('/landing.html');
  await expect(page.locator('.sector-atlas--compact .sector-feature-card')).toHaveCount(5);
  await expect(page.locator('.sector-atlas--compact a[href="/cozumler.html"]')).toHaveCount(1);
});

