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

test('interactive panels never advance without user input', async ({ page }) => {
  await page.goto('/tr/');
  const selected = page.locator('[data-showcase-tab][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  const id = await selected.getAttribute('id');
  await page.waitForTimeout(500);
  await expect(page.locator('[data-showcase-tab][aria-selected="true"]')).toHaveAttribute('id', id!);
  await page.goto('/tr/urun/');
  const tour = page.locator('[data-tour-tab][aria-selected="true"]');
  const tourId = await tour.getAttribute('id');
  await page.waitForTimeout(500);
  await expect(page.locator('[data-tour-tab][aria-selected="true"]')).toHaveAttribute('id', tourId!);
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
