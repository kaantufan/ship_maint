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

test('hero decoration is photographic depth only and never expands the document flow', async ({ page }) => {
  await page.goto('/tr/');

  // The tinted blob layer was removed by owner decision; the hero decoration is
  // now the photographic depth flow, which must stay absolutely positioned.
  await expect(page.locator('.hero-blobs, .aurora')).toHaveCount(0);

  const planes = await page.locator('.sd-depth .sd-plane').evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    return { position: style.position, pointerEvents: getComputedStyle(node.parentElement!).pointerEvents };
  }));

  expect(planes.length).toBeGreaterThanOrEqual(4);
  for (const plane of planes) {
    expect(plane.position).toBe('absolute');
    expect(plane.pointerEvents).toBe('none');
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
