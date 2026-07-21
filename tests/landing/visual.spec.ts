import { expect, test } from '@playwright/test';

test('home retains the approved warm-editorial composition and exact hero master', async ({ page }) => {
  await page.goto('/tr/', { waitUntil: 'networkidle' });
  const hero = page.locator('.band-photo img[src*="hero."]');
  await expect(hero).toBeVisible();
  await expect.poll(async () => hero.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth === 1500 && node.naturalHeight === 837)).toBe(true);
  await expect(page.locator('.hero h1')).toBeVisible();
  await expect(page.locator('[data-product-area]')).toHaveCount(3);
  const palette = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return { bg: style.getPropertyValue('--bg').trim(), ink: style.getPropertyValue('--ink').trim(), accent: style.getPropertyValue('--accent').trim() };
  });
  expect(palette).toEqual({ bg: '#FBF8F1', ink: '#1C1914', accent: '#B26B12' });
});

test('hero blobs stay decorative instead of expanding the document flow', async ({ page }) => {
  await page.goto('/tr/');

  const blobs = await page.locator('.hero-blobs svg').evaluateAll((nodes) => nodes.map((node) => {
    const bounds = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      width: bounds.width,
      height: bounds.height,
      position: style.position,
    };
  }));

  expect(blobs).toHaveLength(2);
  for (const blob of blobs) {
    expect(blob.position).toBe('absolute');
    expect(blob.width).toBeLessThanOrEqual(620);
    expect(blob.height).toBeLessThanOrEqual(620);
  }
  await expect(page.locator('.hero h1')).toBeInViewport();
});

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
    await page.goto('/tr/');
    const result = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      h1: document.querySelector('h1')?.getBoundingClientRect().width ?? 0,
    }));
    expect(result.scroll).toBeLessThanOrEqual(result.client + 1);
    expect(result.h1).toBeGreaterThan(0);
  }
});
