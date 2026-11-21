import { expect, test } from '@playwright/test';

const PUBLIC_ROUTES = [
  '/tr/', '/tr/urun/', '/tr/cozumler/', '/tr/fiyatlandirma/', '/tr/kaynaklar/', '/tr/hakkimizda/', '/tr/iletisim/', '/tr/mobil/',
  '/en/', '/en/product/', '/en/solutions/', '/en/pricing/', '/en/resources/', '/en/about/', '/en/contact/', '/en/mobile/',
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

test('static product areas stay visible without scenario playback', async ({ page }) => {
  await page.goto('/tr/');
  await expect(page.locator('[data-product-area]')).toHaveCount(3);
  await expect(page.locator('[data-scenario-phase], [data-auto-advance]')).toHaveCount(0);
  await page.goto('/tr/urun/');
  await expect(page.locator('[data-product-area]')).toHaveCount(4);
  await expect(page.locator('[data-scenario-phase], [data-auto-advance]')).toHaveCount(0);
});
