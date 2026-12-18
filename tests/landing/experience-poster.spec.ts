import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { worstContrast } from './contrast';

// WebGL is switched off, so the world never draws: the page keeps its flat dark ground and its words (no photograph). Deterministic on any machine,
// with no GPU and no first-frame wait. The words must stay readable there, the page must be usable by keyboard, and axe must find nothing.
test.use({ launchOptions: { args: ['--disable-3d-apis'] } });

const PAGES = [
  ['/tr/', 'tr', '.kgf'], ['/en/', 'en', '.kgf'],
  ['/tr/sektorler/uretim/', 'tr', '.kgf.ksk'], ['/tr/sektorler/su/', 'tr', '.kgf.ksk'], ['/tr/sektorler/enerji/', 'tr', '.kgf.ksk'],
  ['/en/sectors/manufacturing/', 'en', '.kgf.ksk'], ['/en/sectors/water/', 'en', '.kgf.ksk'], ['/en/sectors/energy/', 'en', '.kgf.ksk'],
] as const;
const mounted = async (page: import('@playwright/test').Page, route: string, mount: string) => {
  await page.goto(route, { waitUntil: 'load' });
  await page.locator(mount).waitFor({ state: 'attached', timeout: 20_000 });
  await page.waitForTimeout(3_500);   // the cover lifts, the words are typed, the hull lines are drawn
};

test('the first words keep 4.5:1 over the flat ground without WebGL', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [route, , mount] of PAGES.slice(0, 2)) {
    await mounted(page, route, mount);
    await page.evaluate(() => document.querySelectorAll('.kgf__imlec').forEach((cursor) => (cursor as HTMLElement).style.setProperty('display', 'none')));
    expect(await worstContrast(page, '.kgf__h1'), `${route} h1`).toBeGreaterThanOrEqual(4.5);
    expect(await worstContrast(page, '.kgf__alt'), `${route} lead`).toBeGreaterThanOrEqual(4.5);
  }
});

test('a sector page without WebGL keeps its card under the first words, readable', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [route, , mount] of PAGES.slice(2)) {
    await mounted(page, route, mount);
    const boxes = await page.evaluate(() => {
      const rect = (selector: string) => { const box = document.querySelector(selector)!.getBoundingClientRect(); return { top: box.top, bottom: box.bottom }; };
      return { words: rect('.kgf__alt'), card: rect('.ksk__kart') };
    });
    expect(boxes.card.top, `${route} card sits under the words`).toBeGreaterThanOrEqual(boxes.words.bottom);
    expect(await worstContrast(page, '.kgf__h1'), `${route} h1`).toBeGreaterThanOrEqual(4.5);
  }
});

test('the three sector pages are linked from the footer, and from the compact menu where it exists', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [route, locale, mount] of PAGES.slice(0, 2)) {
    await mounted(page, route, mount);
    const wanted = locale === 'tr' ? ['/tr/sektorler/uretim/', '/tr/sektorler/su/', '/tr/sektorler/enerji/'] : ['/en/sectors/manufacturing/', '/en/sectors/water/', '/en/sectors/energy/'];
    for (const href of wanted) await expect(page.locator(`footer a[href="${href}"]`), `${route} footer`).toHaveCount(1);
    const menu = page.locator('.kgh__menu button');
    if (await menu.isVisible()) {
      await menu.click();
      for (const href of wanted) await expect(page.locator(`.kgh__panel a[href="${href}"]`), `${route} menu`).toHaveCount(1);
    }
  }
});

test('the skip link is the first stop and lands on main; Tab never stops on an element the visitor cannot see', async ({ page }) => {
  test.setTimeout(120_000);
  for (const [route, , mount] of PAGES.slice(0, 3)) {
    await mounted(page, route, mount);
    await page.reload({ waitUntil: 'load' });
    await page.locator(mount).waitFor({ state: 'attached' });
    await page.keyboard.press('Tab');
    await expect(page.locator('.kg-atla'), route).toBeFocused();
    await expect(page.locator('.kg-atla'), route).toBeInViewport();
    await page.keyboard.press('Enter');
    expect(new URL(page.url()).hash, route).toBe('#main-content');
    for (let step = 0; step < 24; step += 1) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return null;
        let opacity = 1;
        for (let node: HTMLElement | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
        const box = element.getBoundingClientRect();
        return { name: (element.getAttribute('aria-label') ?? element.textContent ?? element.tagName).trim().slice(0, 30), inert: !!element.closest('[inert]'), opacity, size: box.width * box.height };
      });
      if (!stop) continue;
      expect(stop.inert, `${route} step ${step} ${stop.name} is inert`).toBe(false);
      expect(stop.opacity, `${route} step ${step} ${stop.name} is transparent`).toBeGreaterThan(0.2);
      expect(stop.size, `${route} step ${step} ${stop.name} has no size`).toBeGreaterThan(0);
    }
  }
});

test('every page has exactly one h1, no horizontal overflow, and axe finds no WCAG 2 A/AA violation', async ({ page }) => {
  test.setTimeout(240_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [route, , mount] of PAGES) {
    await mounted(page, route, mount);
    expect(await page.locator('h1').count(), `${route} h1`).toBe(1);
    const widths = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(widths.scroll, `${route} overflow`).toBeLessThanOrEqual(widths.client + 1);
    // .kf__word is the footer's aria-hidden watermark: decoration with no information, exempt from 1.4.3 (as accessibility.spec.ts exempts .no-bg).
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).exclude('.kf__word').analyze();
    expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).slice(0, 3).join(', ')}`), route).toEqual([]);
  }
});

test('with reduced motion the words are all there and nothing long-running starts', async ({ page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [route, , mount] of PAGES) {
    await mounted(page, route, mount);
    const running = await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running' && Number(animation.effect?.getComputedTiming().duration ?? 0) > 50 && Number(animation.effect?.getComputedTiming().iterations ?? 1) !== Infinity).length);
    expect(running, `${route} starts long motion`).toBe(0);
    await expect(page.locator('h1'), route).toBeVisible();
  }
});

test('no opening page asks for or shows the old site\'s photograph, at any width: the ground is the flat dark colour', async ({ page }) => {
  test.setTimeout(300_000);
  const asked: string[] = [];
  page.on('request', (request) => { if (/\/assets\/hero\./.test(request.url())) asked.push(request.url()); });
  const homes = ['/tr/', '/en/'];
  const sectors = ['/tr/sektorler/uretim/', '/tr/sektorler/su/', '/tr/sektorler/enerji/', '/en/sectors/manufacturing/', '/en/sectors/water/', '/en/sectors/energy/'];
  for (const [width, routes] of [[320, homes], [390, [...homes, ...sectors]], [768, homes], [1440, [...homes, ...sectors]], [1920, homes]] as const) {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    for (const route of routes) {
      await mounted(page, route, route.length <= 4 ? '.kgf' : '.kgf.ksk');
      const state = await page.evaluate(() => ({
        photographs: [...document.images].filter((image) => /hero\./.test(image.currentSrc || image.src)).length,
        poster: document.querySelectorAll('.kg-poster').length,
        pictured: [...document.querySelectorAll('*')].filter((element) => /url\(/.test(getComputedStyle(element).backgroundImage)).length,
        pin: getComputedStyle(document.querySelector('.kgf__pin')!).backgroundColor,
        pinImage: getComputedStyle(document.querySelector('.kgf__pin')!).backgroundImage,
        client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
        h1: document.querySelector('h1')!.getBoundingClientRect().toJSON(),
      }));
      expect(state.photographs, `${width} ${route} images`).toBe(0);
      expect(state.poster, `${width} ${route} poster`).toBe(0);
      expect(state.pictured, `${width} ${route} CSS pictures`).toBe(0);
      expect(state.pinImage, `${width} ${route}`).toBe('none');
      expect(state.pin, `${width} ${route} ground`).toBe('rgb(30, 37, 50)');
      expect(state.scroll, `${width} ${route}`).toBeLessThanOrEqual(state.client + 1);
      expect(state.h1.width, `${width} ${route}`).toBeGreaterThan(0);
      expect(state.h1.right, `${width} ${route}`).toBeLessThanOrEqual(state.client);
    }
  }
  expect(asked).toEqual([]);
});
