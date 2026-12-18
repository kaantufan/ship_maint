import { expect, test } from '@playwright/test';

// The regular pages' structure. The home pages are the 3D opening experience: experience.spec.ts (served skeleton, load) and
// experience-poster.spec.ts (the WebGL-less picture, measured, not compared pixel for pixel: a pixel baseline would differ between a
// GPU, software GL and each operating system's fonts, so it would be red on CI for no real reason).
test('product and solutions show no old-site photograph and keep authored content', async ({ page }) => {
  const photographs: string[] = [];
  page.on('request', (request) => {
    if (/\.(?:jpe?g|png|webp|avif)(?:\?|$)/i.test(request.url()) && !/favicon/i.test(request.url())) photographs.push(request.url());
  });
  await page.goto('/tr/urun/');
  await expect(page.locator('[data-product-area]')).toHaveCount(4);
  await expect(page.locator('main [role="tabpanel"]')).toHaveCount(0);
  await expect(page.locator('main img')).toHaveCount(0);
  await page.goto('/tr/cozumler/');
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('main img')).toHaveCount(0);
  const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(ground).toBe('rgb(30, 37, 50)');
  expect(photographs).toEqual([]);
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
