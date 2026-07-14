import { expect, test } from '@playwright/test';

test('home art direction loads the correct hero master without copy overlap', async ({ page }) => {
  await page.goto('/landing.html', { waitUntil: 'domcontentloaded' });
  const image = page.locator('[data-hero-image]');
  await expect.poll(async () => image.evaluate((node) => node.complete && node.naturalWidth > 0)).toBe(true);
  await expect(page.locator('[data-hero-media]')).toBeVisible();

  const geometry = await page.evaluate(() => {
    const copy = document.querySelector('.home-hero__copy')?.getBoundingClientRect();
    const media = document.querySelector('.home-hero__media')?.getBoundingClientRect();
    const title = document.querySelector('.home-hero h1');
    const titleStyle = title ? getComputedStyle(title) : null;
    const picture = document.querySelector('.home-hero__picture');
    return {
      copy,
      media,
      titleFontSize: titleStyle?.fontSize,
      titleLineHeight: titleStyle?.lineHeight,
      imageSource: document.querySelector('[data-hero-image]')?.currentSrc,
      fallbackHidden: document.querySelector('[data-hero-fallback]')?.getAttribute('aria-hidden') === 'true',
      pictureDisplay: picture ? getComputedStyle(picture).display : 'missing',
    };
  });

  expect(geometry.media?.width).toBeGreaterThan(0);
  expect(geometry.media?.height).toBeGreaterThan(0);
  expect(geometry.titleFontSize).toBeTruthy();
  expect(geometry.titleLineHeight).toBeTruthy();
  expect(geometry.imageSource).toMatch(/\/assets\/hero-field-(?:mobile-768|960|1500)\.[a-f0-9]+\.(?:avif|webp)$/);
  expect(geometry.pictureDisplay).toBe('block');
  expect(geometry.fallbackHidden).toBe(true);

  const copy = geometry.copy;
  const media = geometry.media;
  const overlaps = copy && media && copy.left < media.right && copy.right > media.left && copy.top < media.bottom && copy.bottom > media.top;
  expect(overlaps, 'hero copy and media boxes overlap').toBe(false);
});

test('sector atlas keeps the active proof readable at every art direction', async ({ page }) => {
  await page.goto('/cozumler.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-sector-panel="default"]')).toBeVisible();
  const metrics = await page.evaluate(() => {
    const panel = document.querySelector('[data-sector-panel="default"]')?.getBoundingClientRect();
    const featured = document.querySelector('.sector-atlas__featured')?.getBoundingClientRect();
    return {
      panelWidth: panel?.width ?? 0,
      panelHeight: panel?.height ?? 0,
      featuredWidth: featured?.width ?? 0,
      hasPlaceholderImage: Boolean(document.querySelector('img[src*="placeholder"], img[alt*="placeholder" i]')),
    };
  });
  expect(metrics.panelWidth).toBeGreaterThan(0);
  expect(metrics.panelHeight).toBeGreaterThan(0);
  expect(metrics.featuredWidth).toBeGreaterThan(0);
  expect(metrics.hasPlaceholderImage).toBe(false);
});
