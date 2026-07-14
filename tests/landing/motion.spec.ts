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

test('scroll story preserves one work-order identity across five states', async ({ page }) => {
  await page.goto('/landing.html');
  const story = page.locator('#work-order-story');
  await story.scrollIntoViewIfNeeded();
  await expect(story.getByText('WO-DEMO-2041', { exact: true })).toBeVisible();

  for (const state of ['opened', 'assigned', 'field', 'synced', 'reported']) {
    await page.evaluate((stateName) => {
      const step = document.querySelector(`[data-story-step="${stateName}"]`);
      if (!step) throw new Error(`Missing story state: ${stateName}`);
      step.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    }, state);
    await expect(story).toHaveAttribute('data-active-state', state);
    await expect(story.getByText('WO-DEMO-2041', { exact: true })).toHaveCount(1);
  }
});

test('mobile story keeps every maintenance state visible without pinning', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, 'desktop uses the scroll sequence contract');
  await page.goto('/landing.html');
  const steps = page.locator('#work-order-story [data-story-step]');
  await expect(steps).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) await expect(steps.nth(index)).toBeVisible();
  await expect(page.locator('.home-story__record')).not.toHaveCSS('position', 'sticky');
});
