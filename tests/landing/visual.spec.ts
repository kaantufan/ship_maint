import { expect, test } from '@playwright/test';

// The regular pages' structure. The home pages are the 3D opening experience: experience.spec.ts (served skeleton, load) and
// experience-poster.spec.ts (the WebGL-less picture, measured, not compared pixel for pixel: a pixel baseline would differ between a
// GPU, software GL and each operating system's fonts, so it would be red on CI for no real reason).
test('product and solutions preserve photographic frames and authored content', async ({ page }) => {
  await page.goto('/tr/urun/');
  await expect(page.locator('.band-photo img')).toBeVisible();
  await expect(page.locator('[data-product-area]')).toHaveCount(4);
  await expect(page.locator('main [role="tabpanel"]')).toHaveCount(0);
  await page.goto('/tr/cozumler/');
  expect(await page.locator('img[src*="/assets/"][src$=".jpg"]').count()).toBeGreaterThanOrEqual(1);
  await expect(page.locator('h1')).toBeVisible();
});

test('desktop and narrow layouts keep primary copy and controls inside the viewport', async ({ page }) => {
  for (const width of [320, 390, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.goto('/tr/urun/');
    const result = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      h1: document.querySelector('h1')?.getBoundingClientRect().width ?? 0,
    }));
    expect(result.scroll).toBeLessThanOrEqual(result.client + 1);
    expect(result.h1).toBeGreaterThan(0);
  }
});
