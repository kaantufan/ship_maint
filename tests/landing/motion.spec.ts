import { expect, test } from '@playwright/test';

const PUBLIC_ROUTES = [
  '/tr/', '/tr/urun/', '/tr/cozumler/', '/tr/fiyatlandirma/', '/tr/kaynaklar/', '/tr/hakkimizda/', '/tr/iletisim/',
  '/en/', '/en/product/', '/en/solutions/', '/en/pricing/', '/en/resources/', '/en/about/', '/en/contact/',
] as const;

test('reduced motion keeps every story state visible and starts no animation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/tr/');
  await expect(page.locator('#work-order-story li')).toHaveCount(5);
  const running = await page.evaluate(() => document.getAnimations().filter((item) => item.playState === 'running').length);
  expect(running).toBe(0);
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce');
  const sticky = await page.locator('.home-story__record').evaluate((node) => ['sticky', 'fixed'].includes(getComputedStyle(node).position));
  expect(sticky).toBe(false);
  await expect(page.locator('#work-order-story [data-story-step]')).toHaveCount(5);
});

test('scroll story preserves one work-order identity across five states', async ({ page }) => {
  await page.goto('/tr/');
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
  await page.goto('/tr/');
  const steps = page.locator('#work-order-story [data-story-step]');
  await expect(steps).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) await expect(steps.nth(index)).toBeVisible();
  await expect(page.locator('.home-story__record')).not.toHaveCSS('position', 'sticky');
});

test('reduced motion exposes every reveal and removes reveal, parallax, and morph transforms on all routes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const route of PUBLIC_ROUTES) {
    await page.goto(route);
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce');
    const audit = await page.evaluate(() => {
      const hiddenReveals = [...document.querySelectorAll('[data-reveal]')].filter((node) => {
        if (node.closest('[hidden], [aria-hidden="true"]')) return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity) < 0.99 || rect.width === 0 || rect.height === 0;
      }).map((node) => node.outerHTML.slice(0, 120));
      const transformed = [...document.querySelectorAll('[data-reveal], [data-parallax], [data-parallax] picture, .home-hero__ambient span, [data-product-proof-panel][data-proof-active="true"]')]
        .filter((node) => getComputedStyle(node).transform !== 'none')
        .map((node) => ({ node: node.outerHTML.slice(0, 120), transform: getComputedStyle(node).transform }));
      const running = document.getAnimations().filter((animation) => {
        const duration = Number(animation.effect?.getComputedTiming().duration ?? 0);
        return animation.playState === 'running' && duration > 20;
      }).length;
      return { hiddenReveals, transformed, running };
    });
    expect(audit.hiddenReveals, `${route} hides reduced-motion reveal content`).toEqual([]);
    expect(audit.transformed, `${route} keeps a reduced-motion transform`).toEqual([]);
    expect(audit.running, `${route} starts a reduced-motion animation`).toBe(0);
  }
});
