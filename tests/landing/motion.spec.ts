import { expect, test } from '@playwright/test';

const PUBLIC_ROUTES = [
  '/tr/', '/tr/urun/', '/tr/cozumler/', '/tr/fiyatlandirma/', '/tr/kaynaklar/', '/tr/hakkimizda/', '/tr/iletisim/',
  '/en/', '/en/product/', '/en/solutions/', '/en/pricing/', '/en/resources/', '/en/about/', '/en/contact/',
] as const;

test('reduced motion reveals content and disables long-running transforms across all routes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route);
    const audit = await page.evaluate(() => {
      const hidden = [...document.querySelectorAll('[data-rv]')].filter((node) => {
        if (node.closest('[hidden]')) return false;
        const style = getComputedStyle(node);
        return style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity || '1') < 0.99;
      }).length;
      const running = document.getAnimations().filter((animation) => {
        const duration = Number(animation.effect?.getComputedTiming().duration ?? 0);
        return animation.playState === 'running' && duration > 50;
      }).length;
      return { hidden, running };
    });
    expect(audit.hidden, `${route} hides reveal copy`).toBe(0);
    expect(audit.running, `${route} starts long motion`).toBe(0);
  }
});

test('home showcase runs its V6.1 scenario and auto-advances while visible', async ({ page }) => {
  await page.goto('/tr/');
  const showcase = page.locator('[data-showcase]');
  await showcase.scrollIntoViewIfNeeded();
  const selected = page.locator('[data-showcase-tab][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect.poll(
    () => page.locator('[data-showcase-panel]:not([hidden])').getAttribute('data-scenario-phase'),
    { timeout: 6_000 },
  ).toBe('complete');
  await expect.poll(
    () => page.locator('[data-showcase-tab][aria-selected="true"]').getAttribute('id'),
    { timeout: 10_000 },
  ).toBe('sc-tab-1');
});

test('all seven product widgets execute their authored V6.1 state sequence', async ({ page }) => {
  await page.goto('/tr/urun/');
  const tour = page.locator('[data-product-tour]');
  await tour.scrollIntoViewIfNeeded();
  const tabs = tour.locator('[data-tour-tab]');
  const panels = tour.locator('[data-tour-panel]');

  for (let index = 0; index < 7; index += 1) {
    await tabs.nth(index).click();
    await expect(panels.nth(index)).toBeVisible();
    await expect.poll(
      () => panels.nth(index).getAttribute('data-scenario-phase'),
      { timeout: 7_000 },
    ).toBe('complete');
  }
});

test('English assistant scenario types and restores the localized product copy', async ({ page }) => {
  await page.goto('/en/product/');
  const tour = page.locator('[data-product-tour]');
  await tour.scrollIntoViewIfNeeded();
  await tour.locator('[data-tour-tab]').nth(1).click();
  const panel = tour.locator('[data-tour-panel]').nth(1);
  await expect.poll(
    () => panel.getAttribute('data-scenario-phase'),
    { timeout: 7_000 },
  ).toBe('complete');
  await expect(panel.locator('.b.bot > .L-en')).toContainText('important points together');
  await expect(panel.locator('.src')).toBeVisible();
});

test('dashboard scenario restores all four V6 scenes and advances when visible', async ({ page }) => {
  await page.goto('/tr/urun/');
  const dashboard = page.locator('[data-dashboard-scenes]');
  await dashboard.scrollIntoViewIfNeeded();
  const tabs = dashboard.locator('[data-dashboard-tab]');
  const panels = dashboard.locator('[data-dashboard-panel]');
  const narratives = dashboard.locator('[data-dashboard-narrative]');

  await expect(dashboard).toHaveAttribute('data-enhanced', 'true');
  await expect(tabs).toHaveCount(4);
  await expect(panels).toHaveCount(4);
  await expect(narratives).toHaveCount(4);
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => tabs.nth(1).getAttribute('aria-selected'), { timeout: 5_000 }).toBe('true');

  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(panels.nth(2)).toBeVisible();
  await expect(narratives.nth(2)).toBeVisible();
});
