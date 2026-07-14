import { expect, test } from '@playwright/test';

test('reduced motion keeps every story state visible and starts no animation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/landing.html');
  await expect(page.locator('#work-order-story li')).toHaveCount(5);
  const running = await page.evaluate(() => document.getAnimations().filter((item) => item.playState === 'running').length);
  expect(running).toBe(0);
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce');
  const sticky = await page.locator('.home-story__record').evaluate((node) => ['sticky', 'fixed'].includes(getComputedStyle(node).position));
  expect(sticky).toBe(false);
  await expect(page.locator('#work-order-story [data-story-step]')).toHaveCount(5);
});
