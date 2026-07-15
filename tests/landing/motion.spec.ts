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
